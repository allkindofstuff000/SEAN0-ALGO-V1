"""SEAN SCHOOL quiz bot (the little SEAN bot on the dashboard) - v2: 100-lesson path + SQLite storage.

The SEAN SCHOOL teacher (a Claude session on the PC, folder Desktop/SEAN-SCHOOL) writes:
  * the COURSE: 100 lessons (10 stages, easy -> expert), each with teaching text, a real-chart example and a lesson
    check of 10-14 questions. A lesson unlocks when the one before it is passed (80%+ of its check answered right).
  * extra question PACKS: lesson packs from the chat lessons, and video packs made from YouTube transcripts.
The dashboard page /school serves it as a game (XP, levels, combo, day streak, stars per lesson) and the floating
bot button shows how many questions are waiting. Answers given in the lesson chat count too (source "chat").

Writes (lessons, questions, photos, unlock) and reading the full answer log / backup need the school key
(env SCHOOL_KEY, header X-School-Key). Playing is public like the rest of the dashboard.
Storage: school.db (SQLite, WAL) + school_photos/. A legacy state_school.json is imported once.
"""
from __future__ import annotations

import base64
import datetime as dt
import hmac
import json
import math
import os
import random
import re
import sqlite3
import threading
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel

ROOT = Path(__file__).resolve().parent.parent
DB_FILE = ROOT / "school.db"
LEGACY_FILE = ROOT / "state_school.json"
PHOTO_DIR = ROOT / "school_photos"
VOICE_DIR = ROOT / "school_voice"           # narrator MP3s (f/) + per-lesson manifests (lessons/)
MAX_QUESTIONS = 200_000
PHOTO_QUOTA = 5 * 1024 ** 3                 # 5 GB of quiz photos
REVIEW_AFTER = dt.timedelta(minutes=10)     # a wrong answer comes back after this long (practice modes)
PASS_PCT = 0.8                              # lesson check pass mark
BD = dt.timezone(dt.timedelta(hours=6))     # the player's day is a Dhaka day

router = APIRouter(prefix="/api/school", tags=["school"])
_LOCK = threading.RLock()

XP_BASE = {"easy": 10, "medium": 20, "hard": 35, "expert": 50}
# 30 titles spread over the whole 100-lesson course (about one level every 3 lessons), then "SEAN Legend".
TITLES = ["Candle Rookie", "Wick Watcher", "Session Scout", "Risk Rookie", "Swing Spotter", "Level Marker",
          "Trend Tracker", "Structure Scout", "BOS Breaker", "CHoCH Champ", "Liquidity Hunter", "Pool Mapper",
          "Sweep Sniper", "Grab Catcher", "Inducement Dodger", "Gap Filler", "Block Builder", "Breaker Boss",
          "OTE Ninja", "Bias Builder", "Killzone Captain", "Model Master", "Tape Reader", "Delta Detective",
          "Absorption Ace", "Footprint Pro", "Profile Pilot", "Heatmap Hawk", "Iceberg Spotter", "Smart Money Sensei"]
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_PACK_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
_PHOTO_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}\.png$")
_URL_RE = re.compile(r"^https://[^\s\"'<>]{4,300}$")
_KEY_RE = re.compile(r"^[a-z0-9_]{1,24}$")
HW_WHERE = ("tradingview", "bookmap", "journal", "calculator")
_VIDEO_URL_RE = re.compile(r"^https://(www\.youtube\.com/watch\?v=|youtu\.be/|www\.youtube\.com/shorts/)[A-Za-z0-9_-]{6,20}")


# ---------------------------------------------------------------- time helpers
def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _iso(d: dt.datetime) -> str:
    return d.isoformat(timespec="seconds")


def _parse(s: str) -> dt.datetime:
    try:
        d = dt.datetime.fromisoformat(str(s).replace("Z", "+00:00"))
        return d if d.tzinfo else d.replace(tzinfo=dt.timezone.utc)
    except Exception:  # noqa: BLE001
        return dt.datetime(1970, 1, 1, tzinfo=dt.timezone.utc)


def _need_key(request: Request) -> None:
    key = os.getenv("SCHOOL_KEY", "").strip()
    given = (request.headers.get("x-school-key") or "").strip()
    if not key or not hmac.compare_digest(given.encode(), key.encode()):
        raise HTTPException(status_code=403, detail="bad school key")


# ---------------------------------------------------------------- storage (SQLite + in-memory caches)
class _Store:
    def __init__(self) -> None:
        self.db: sqlite3.Connection | None = None
        self.q: dict[str, dict[str, Any]] = {}           # question id -> question
        self.lessons: dict[int, dict[str, Any]] = {}      # lesson n -> lesson content
        self.hw: dict[int, dict[str, Any]] = {}           # lesson n -> homework (tasks with answers)
        self.draw: dict[int, dict[str, Any]] = {}         # drawing level n -> level (tasks with answer keys)
        self.agg: dict[str, dict[str, Any]] = {}          # question id -> {n, last_correct, last_at, first_correct}
        self.kv: dict[str, Any] = {}
        self.xp = self.answered = self.correct = self.combo = self.best = 0
        self.days: dict[str, int] = {}
        self.bonus_xp = 0
        self.seq = 0


S = _Store()


def _db() -> sqlite3.Connection:
    if S.db is None:
        db = sqlite3.connect(str(DB_FILE), check_same_thread=False, isolation_level=None)
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA synchronous=NORMAL")
        db.executescript("""
            CREATE TABLE IF NOT EXISTS questions(id TEXT PRIMARY KEY, seq INTEGER NOT NULL, lesson INTEGER, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS answers(n INTEGER PRIMARY KEY AUTOINCREMENT, qid TEXT NOT NULL, choice INTEGER,
                correct INTEGER, xp INTEGER, rep INTEGER, at TEXT, day TEXT, source TEXT, ms INTEGER, lesson INTEGER,
                topic TEXT, level TEXT);
            CREATE INDEX IF NOT EXISTS answers_qid ON answers(qid);
            CREATE INDEX IF NOT EXISTS answers_at ON answers(at);
            CREATE TABLE IF NOT EXISTS lessons(n INTEGER PRIMARY KEY, data TEXT NOT NULL, updated TEXT);
            CREATE TABLE IF NOT EXISTS bonuses(n INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, lesson INTEGER, xp INTEGER,
                at TEXT, day TEXT);
            CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);
            CREATE TABLE IF NOT EXISTS homework(n INTEGER PRIMARY KEY, data TEXT NOT NULL, updated TEXT);
            CREATE TABLE IF NOT EXISTS hw_subs(id INTEGER PRIMARY KEY AUTOINCREMENT, lesson INTEGER NOT NULL, at TEXT,
                answers TEXT, results TEXT, checks TEXT, score REAL, stars INTEGER, done INTEGER DEFAULT 0,
                xp INTEGER DEFAULT 0, done_at TEXT, review TEXT, reviewed_at TEXT);
            CREATE INDEX IF NOT EXISTS hw_subs_lesson ON hw_subs(lesson);
            CREATE TABLE IF NOT EXISTS draw_levels(n INTEGER PRIMARY KEY, data TEXT NOT NULL, updated TEXT);
            CREATE TABLE IF NOT EXISTS draw_subs(id INTEGER PRIMARY KEY AUTOINCREMENT, level INTEGER NOT NULL,
                task TEXT NOT NULL, at TEXT, day TEXT, score REAL, first INTEGER, xp INTEGER, items TEXT, result TEXT);
            CREATE INDEX IF NOT EXISTS draw_subs_task ON draw_subs(task);
        """)
        S.db = db
        _migrate_legacy(db)
        _reload()
    return S.db


def _migrate_legacy(db: sqlite3.Connection) -> None:
    """Import the v1 JSON state once (questions + answers), then rename it."""
    if not LEGACY_FILE.exists():
        return
    if db.execute("SELECT COUNT(*) FROM questions").fetchone()[0] or db.execute("SELECT COUNT(*) FROM answers").fetchone()[0]:
        return
    try:
        st = json.loads(LEGACY_FILE.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return
    db.execute("BEGIN")
    for q in (st.get("questions") or {}).values():
        db.execute("INSERT OR REPLACE INTO questions(id, seq, lesson, data) VALUES(?,?,?,?)",
                   (q["id"], int(q.get("seq") or 0), int(q.get("lesson") or 0), json.dumps(q, ensure_ascii=False)))
    for a in st.get("answers") or []:
        db.execute("INSERT INTO answers(qid, choice, correct, xp, rep, at, day, source, ms, lesson, topic, level) "
                   "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                   (a["id"], a.get("choice"), int(bool(a.get("correct"))), int(a.get("xp") or 0), int(bool(a.get("repeat"))),
                    a.get("at"), a.get("day"), a.get("source"), a.get("ms"), a.get("lesson"), a.get("topic"), a.get("level")))
    db.execute("COMMIT")
    LEGACY_FILE.rename(LEGACY_FILE.with_suffix(".json.migrated"))


def _reload() -> None:
    """(Re)build every cache from the database."""
    db = S.db
    S.q = {r[0]: json.loads(r[1]) for r in db.execute("SELECT id, data FROM questions")}
    S.seq = max([q.get("seq", 0) for q in S.q.values()] or [0])
    S.lessons = {r[0]: json.loads(r[1]) for r in db.execute("SELECT n, data FROM lessons")}
    S.hw = {r[0]: json.loads(r[1]) for r in db.execute("SELECT n, data FROM homework")}
    S.draw = {r[0]: json.loads(r[1]) for r in db.execute("SELECT n, data FROM draw_levels")}
    S.kv = {r[0]: json.loads(r[1]) for r in db.execute("SELECT k, v FROM kv")}
    S.agg, S.days = {}, {}
    S.xp = S.answered = S.correct = S.combo = S.best = 0
    for qid, correct, xp, at, day in db.execute("SELECT qid, correct, xp, at, day FROM answers ORDER BY n"):
        _agg_add(qid, bool(correct), int(xp or 0), at, day)
    S.bonus_xp = int(db.execute("SELECT COALESCE(SUM(xp), 0) FROM bonuses").fetchone()[0])
    for (day,) in db.execute("SELECT day FROM draw_subs"):   # drawing tasks keep the day streak alive too
        if day:
            S.days[day] = S.days.get(day, 0) + 1


def _agg_add(qid: str, correct: bool, xp: int, at: str, day: str) -> None:
    g = S.agg.get(qid)
    if g is None:
        S.agg[qid] = g = {"n": 0, "first_correct": correct}
    g["n"] += 1
    g["last_correct"], g["last_at"] = correct, at
    S.xp += xp
    S.answered += 1
    S.correct += int(correct)
    S.combo = S.combo + 1 if correct else 0
    S.best = max(S.best, S.combo)
    S.days[day] = S.days.get(day, 0) + 1


def _kv_set(k: str, v: Any) -> None:
    S.kv[k] = v
    _db().execute("INSERT OR REPLACE INTO kv(k, v) VALUES(?, ?)", (k, json.dumps(v)))


# ---------------------------------------------------------------- game maths
def _level(xp: int) -> dict[str, Any]:
    """level L -> L+1 costs 150 + 120*(L-1) XP (the whole course is worth about 55k XP = level 30)."""
    lvl, need, start = 1, 150, 0
    while xp >= start + need:
        start += need
        lvl += 1
        need = 150 + 120 * (lvl - 1)
    title = TITLES[lvl - 1] if lvl <= len(TITLES) else "SEAN Legend"
    nxt = TITLES[lvl] if lvl < len(TITLES) else "SEAN Legend"
    return {"level": lvl, "title": title, "next_title": nxt, "level_xp": xp - start, "level_need": need}


def _player() -> dict[str, Any]:
    today = _now().astimezone(BD).date()
    d = today if today.isoformat() in S.days else today - dt.timedelta(days=1)
    streak = 0
    while d.isoformat() in S.days:
        streak += 1
        d -= dt.timedelta(days=1)
    xp = S.xp + S.bonus_xp
    p = {"xp": xp, "combo": S.combo, "best_combo": S.best, "day_streak": streak, "answered": S.answered,
         "correct": S.correct, "accuracy": round(S.correct / S.answered, 3) if S.answered else None,
         "today": S.days.get(today.isoformat(), 0), "lessons_passed": len(_passed()),
         "stars": sum(int(x.get("stars", 0)) for x in _passed().values())}
    hw = _hw_done()
    p["homework_done"], p["homework_stars"] = len(hw), sum(int(x["stars"] or 0) for x in hw.values())
    p.update(_level(xp))
    p["game"] = _game_level()
    return p


def _game_level() -> dict[str, Any]:
    """The course as a 1-100 level game: the level you are on = the first open lesson you have not passed yet."""
    total = len(S.lessons)
    if not total:
        return {"level": 1, "total": 0, "done": False}
    passed, upto = _passed(), _unlocked_upto()
    cur = next((n for n in sorted(S.lessons) if n <= upto and str(n) not in passed), None)
    done = cur is None and all(str(n) in passed for n in S.lessons)
    return {"level": cur or max(S.lessons), "total": total, "done": done}


def _passed() -> dict[str, dict[str, Any]]:
    return S.kv.setdefault("passed", {})


def _unlocked_upto() -> int:
    # a level opened out of order for testing (open_extra) does not open the levels before it when passed
    extra = _open_extra()
    passed = [int(k) for k in _passed() if int(k) not in extra]
    return max(int(S.kv.get("unlock_upto", 1) or 1), (max(passed) + 1) if passed else 1)


def _open_extra() -> set[int]:
    """Levels the teacher opened out of order (kv open_extra, POST /settings), e.g. to test new levels."""
    return {int(n) for n in (S.kv.get("open_extra") or [])}


def _is_open(n: int, upto: int) -> bool:
    return n <= upto or n in _open_extra()


def _lesson_check_ids(n: int) -> list[str]:
    L = S.lessons.get(n)
    ids = [i for i in (L or {}).get("check_ids", []) if i in S.q and not S.q[i].get("retired")]
    if not ids:
        ids = [q["id"] for q in sorted(S.q.values(), key=lambda x: x["seq"])
               if q.get("lesson") == n and q.get("check") and not q.get("retired")]
    return ids


def _lesson_progress(n: int) -> dict[str, Any]:
    ids = _lesson_check_ids(n)
    answered = sum(1 for i in ids if i in S.agg)
    right = sum(1 for i in ids if S.agg.get(i, {}).get("last_correct"))
    first = sum(1 for i in ids if S.agg.get(i, {}).get("first_correct"))
    p = _passed().get(str(n))
    return {"lesson": n, "total": len(ids), "answered": answered, "correct": right,
            "pct": round(right / len(ids), 3) if ids else 0, "first_try_pct": round(first / len(ids), 3) if ids else 0,
            "passed": bool(p), "stars": int(p["stars"]) if p else 0, "passed_at": p.get("at") if p else None}


def _maybe_pass(n: int) -> dict[str, Any] | None:
    """Mark lesson n passed when its whole check is answered and 80%+ is right now. Returns the award or None."""
    if not n or str(n) in _passed():
        return None
    pr = _lesson_progress(n)
    if not pr["total"] or pr["answered"] < pr["total"] or pr["pct"] < PASS_PCT:
        return None
    stars = 3 if pr["first_try_pct"] >= 0.95 else 2 if pr["first_try_pct"] >= PASS_PCT else 1
    diff = int((S.lessons.get(n) or {}).get("difficulty") or 1)
    bonus = 30 + 10 * diff + 10 * (stars - 1)
    now = _now()
    passed = dict(_passed())
    passed[str(n)] = {"at": _iso(now), "stars": stars, "first_try_pct": pr["first_try_pct"], "bonus": bonus}
    _kv_set("passed", passed)
    _db().execute("INSERT INTO bonuses(kind, lesson, xp, at, day) VALUES('lesson', ?, ?, ?, ?)",
                  (n, bonus, _iso(now), now.astimezone(BD).date().isoformat()))
    S.bonus_xp += bonus
    return {"lesson": n, "stars": stars, "bonus_xp": bonus, "unlocked_upto": _unlocked_upto(),
            "next_lesson": n + 1 if (n + 1) in S.lessons else None}


def _allowed(q: dict[str, Any], upto: int, gate: int | None = None) -> bool:
    """Practice only draws from unlocked lessons; video packs and general questions are always open.
    gate = the first level whose homework is still not handed in: questions of a level after it that is not
    passed yet stay closed (homework first)."""
    if q.get("retired"):
        return False
    if str(q.get("pack") or "").startswith("video"):
        return True
    if not q.get("lesson"):
        return True
    n = int(q["lesson"])
    if not _is_open(n, upto):
        return False
    return not (gate is not None and n > gate and str(n) not in _passed() and n not in _hw_free())


def _counts(lesson: int = 0) -> dict[str, int]:
    upto, gate = _unlocked_upto(), _hw_gate()
    qs = [q for q in S.q.values() if _allowed(q, upto, gate) and not _is_drill(q) and (not lesson or q.get("lesson") == lesson)]
    return {"total": len(qs), "new": sum(1 for q in qs if q["id"] not in S.agg),
            "review": sum(1 for q in qs if q["id"] in S.agg and not S.agg[q["id"]]["last_correct"]),
            "all_questions": sum(1 for q in S.q.values() if not q.get("retired"))}


def _public(q: dict[str, Any]) -> dict[str, Any]:
    out = {k: q.get(k) for k in ("id", "lesson", "topic", "level", "question", "options", "hint", "photo", "tags",
                                 "table", "pack", "pack_title", "source_url", "check")}
    if q.get("chart"):
        out["chart"] = {k: v for k, v in q["chart"].items() if k != "reveal"}
    g = S.agg.get(q["id"])
    out["seen"] = g is not None
    out["was_wrong"] = bool(g and not g["last_correct"])
    return out


# ---------------------------------------------------------------- validation
def _num(v: Any) -> float:
    x = float(v)
    if not math.isfinite(x):
        raise ValueError("number is not finite")
    return x


def _clean_drawings(d: Any) -> dict[str, list]:
    d = d if isinstance(d, dict) else {}
    marks = [{"t": int(m["t"]), "text": str(m.get("text") or "")[:24], "pos": "below" if m.get("pos") == "below" else "above"}
             for m in (d.get("marks") or [])[:40]]
    levels = []
    for lv in (d.get("levels") or [])[:40]:
        row = {"price": _num(lv["price"]), "text": str(lv.get("text") or "")[:24]}
        for k in ("t1", "t2"):
            if lv.get(k) is not None:
                row[k] = int(lv[k])
        levels.append(row)
    zones = [{"t1": int(z["t1"]) if z.get("t1") is not None else None, "t2": int(z["t2"]) if z.get("t2") is not None else None,
              "top": _num(z["top"]), "bottom": _num(z["bottom"]), "text": str(z.get("text") or "")[:24]}
             for z in (d.get("zones") or [])[:20]]
    return {"marks": marks, "levels": levels, "zones": zones}


def _clean_chart(c: Any) -> dict[str, Any] | None:
    if not c:
        return None
    if not isinstance(c, dict):
        raise ValueError("chart must be an object")
    bars = c.get("bars") or []
    if not 2 <= len(bars) <= 400:
        raise ValueError("chart needs 2-400 bars")
    clean_bars = []
    for b in bars:
        if not isinstance(b, (list, tuple)) or len(b) < 5:
            raise ValueError("chart bars are [t, o, h, l, c]")
        clean_bars.append([int(b[0])] + [_num(x) for x in b[1:5]])
    out = {"symbol": str(c.get("symbol") or "")[:30], "tf": str(c.get("tf") or "")[:8],
           "caption": str(c.get("caption") or "")[:200], "bars": clean_bars}
    out.update(_clean_drawings(c))
    if c.get("reveal"):
        out["reveal"] = _clean_drawings(c["reveal"])
        # "what happened next": candles after the chart's last bar, sent only with the answer (levels 101+)
        nxt = (c["reveal"] or {}).get("bars") or [] if isinstance(c["reveal"], dict) else []
        if nxt:
            if len(nxt) > 200:
                raise ValueError("reveal has at most 200 next bars")
            clean_next = []
            for b in nxt:
                if not isinstance(b, (list, tuple)) or len(b) < 5:
                    raise ValueError("reveal bars are [t, o, h, l, c]")
                clean_next.append([int(b[0])] + [_num(x) for x in b[1:5]])
            if clean_next[0][0] <= clean_bars[-1][0] or any(a[0] >= b[0] for a, b in zip(clean_next, clean_next[1:])):
                raise ValueError("reveal bars must come after the chart bars, in time order")
            out["reveal"]["bars"] = clean_next
        rv = c["reveal"] if isinstance(c["reveal"], dict) else {}
        # "Buy or Sell?" drills: the answer told in steps (text + drawings) and the trade replayed on the next bars
        if rv.get("story"):
            out["reveal"]["story"] = [{"say": str(st.get("say") or "")[:240], **_clean_drawings(st)}
                                      for st in rv["story"][:8] if isinstance(st, dict)]
        tr = rv.get("trade")
        if isinstance(tr, dict):
            if tr.get("side") not in ("buy", "sell") or tr.get("order") not in ("market", "limit"):
                raise ValueError("trade needs side buy|sell and order market|limit")
            opt_t = lambda v: int(v) if v is not None else None  # noqa: E731
            out["reveal"]["trade"] = {
                "side": tr["side"], "order": tr["order"], "entry": _num(tr["entry"]), "stop": _num(tr["stop"]),
                "target": _num(tr["target"]), "rr": _num(tr.get("rr") or 0), "fill_t": opt_t(tr.get("fill_t")),
                "exit_t": opt_t(tr.get("exit_t")),
                "result": tr.get("result") if tr.get("result") in ("target", "stop", "open", "cancelled", "missed") else "open",
                "r": _num(tr["r"]) if tr.get("r") is not None else None, "label": str(tr.get("label") or "")[:20]}
    return out


def _is_drill(q: dict[str, Any]) -> bool:
    """'Buy or Sell?' drills (packs bos-*) are played in their own shorts-style tab, not in Practice."""
    return str(q.get("pack") or "").startswith("bos-")


def _pack_ok(q: dict[str, Any], pack: str) -> bool:
    p = str(q.get("pack") or "")
    if not pack:
        return not p.startswith("bos-")
    return p.startswith(pack[:-1]) if pack.endswith("*") else p == pack


def _clean_table(t: Any) -> dict[str, Any] | None:
    if not t:
        return None
    if not isinstance(t, dict):
        raise ValueError("table must be an object")
    cols = [str(x)[:40] for x in (t.get("cols") or [])][:8]
    rows = [[str(x)[:40] for x in r][: len(cols)] for r in (t.get("rows") or [])[:30] if isinstance(r, list)]
    if len(cols) < 2 or not rows:
        raise ValueError("table needs 2+ cols and 1+ rows")
    return {"title": str(t.get("title") or "")[:120], "cols": cols, "rows": rows}


def _clean(q: dict[str, Any], seq: int) -> dict[str, Any]:
    qid = str(q.get("id") or "")
    if not _ID_RE.match(qid):
        raise ValueError(f"bad id {qid!r} (letters, digits, - and _ only, max 64)")
    text = str(q.get("question") or "").strip()
    if not text:
        raise ValueError(f"{qid}: empty question")
    opts = [str(o).strip()[:300] for o in (q.get("options") or [])]
    if not 2 <= len(opts) <= 4 or not all(opts):
        raise ValueError(f"{qid}: needs 2-4 non-empty options")
    ans = q.get("answer")
    if isinstance(ans, str) and len(ans.strip()) == 1 and ans.strip().upper() in "ABCD":
        ans = "ABCD".index(ans.strip().upper())
    if not isinstance(ans, int) or isinstance(ans, bool) or not 0 <= ans < len(opts):
        raise ValueError(f"{qid}: answer must be the option index 0-{len(opts) - 1} or a letter A-D")
    photos = {}
    for k in ("photo", "answer_photo"):
        v = q.get(k) or None
        if v and not _PHOTO_RE.match(str(v)):
            raise ValueError(f"{qid}: {k} must be a file name like L04_Q2.png (upload it with /api/school/photo)")
        photos[k] = v
    level = str(q.get("level") or "medium").lower()
    pack = str(q.get("pack") or "")
    if pack and not _PACK_RE.match(pack):
        raise ValueError(f"{qid}: pack must be letters, digits, - and _ (max 40)")
    url = str(q.get("source_url") or "")
    if url and not _VIDEO_URL_RE.match(url):
        raise ValueError(f"{qid}: source_url must be a YouTube video link")
    try:
        chart, table = _clean_chart(q.get("chart")), _clean_table(q.get("table"))
    except (ValueError, KeyError, TypeError) as exc:
        raise ValueError(f"{qid}: {exc}") from None
    return {
        "id": qid, "seq": seq, "lesson": int(q.get("lesson") or 0), "topic": str(q.get("topic") or "")[:60],
        "level": level if level in XP_BASE else "medium", "question": text[:1500], "options": opts, "answer": ans,
        "explain": str(q.get("explain") or "")[:2500], "hint": str(q.get("hint") or "")[:300] or None,
        "photo": photos["photo"], "answer_photo": photos["answer_photo"], "chart": chart, "table": table,
        "tags": [str(t)[:30] for t in (q.get("tags") or [])][:8], "check": bool(q.get("check", False)),
        "pack": pack or None, "pack_title": str(q.get("pack_title") or "")[:120] or None, "source_url": url or None,
        "created_utc": str(q.get("created_utc") or _iso(_now())), "retired": bool(q.get("retired", False)),
    }


def _clean_lesson(L: dict[str, Any]) -> dict[str, Any]:
    n = int(L.get("lesson") or 0)
    if not 1 <= n <= 1000:
        raise ValueError(f"lesson number {n} must be 1-1000")
    if not str(L.get("title") or "").strip():
        raise ValueError(f"lesson {n}: no title")
    s = lambda v, k: str(v or "")[:k]  # noqa: E731
    ex = L.get("example") or {}
    try:
        ex_chart, ex_table = _clean_chart(ex.get("chart")), _clean_table(ex.get("table"))
    except (ValueError, KeyError, TypeError) as exc:
        raise ValueError(f"lesson {n} example: {exc}") from None
    return {
        "lesson": n, "stage": int(L.get("stage") or 0), "stage_title": s(L.get("stage_title"), 80),
        "stage_about": s(L.get("stage_about"), 300), "title": s(L.get("title"), 120),
        "difficulty": max(1, min(10, int(L.get("difficulty") or 1))), "minutes": max(1, min(60, int(L.get("minutes") or 8))),
        "goal": s(L.get("goal"), 400), "intro": s(L.get("intro"), 1200),
        "sections": [{"title": s(x.get("title"), 120), "text": s(x.get("text"), 4000)} for x in (L.get("sections") or [])[:10]],
        "example": {"title": s(ex.get("title"), 160), "text": s(ex.get("text"), 1200),
                    "steps": [s(x, 600) for x in (ex.get("steps") or [])[:12]], "chart": ex_chart, "table": ex_table},
        "rules": [s(x, 300) for x in (L.get("rules") or [])[:12]],
        "mistakes": [s(x, 400) for x in (L.get("mistakes") or [])[:8]],
        "one_line": s(L.get("one_line"), 400),
        "words": [{"word": s(w.get("word"), 40), "means": s(w.get("means"), 300)} for w in (L.get("words") or [])[:12]],
        "check_ids": [str(i) for i in (L.get("check_ids") or []) if _ID_RE.match(str(i))][:30],
        "sources": _clean_sources(L.get("sources")),
        **({"teach": t} if (t := _clean_teach(L.get("teach"), n)) else {}),
    }


TEACH_STYLES = {"story": "Story mode", "case": "Case mode"}


def _clean_teach(T: Any, n: int) -> dict[str, Any] | None:
    """Teaching-style A/B test (levels 15-25, 2026-12-15): Listen mode plays these scenes instead of the textbook.
    Guesses are not scored, so their answers may travel with the lesson."""
    if not T:
        return None
    if not isinstance(T, dict) or T.get("style") not in TEACH_STYLES:
        raise ValueError(f"lesson {n}: teach needs style story or case")
    s = lambda v, k: str(v or "").strip()[:k]  # noqa: E731
    scenes = []
    for i, sc in enumerate((T.get("scenes") or [])[:10], 1):
        if not isinstance(sc, dict) or not s(sc.get("title"), 120) or not s(sc.get("text"), 2000):
            raise ValueError(f"lesson {n}: teach scene {i} needs a title and text")
        try:
            chart = _clean_chart(sc.get("chart"))
        except (ValueError, KeyError, TypeError) as exc:
            raise ValueError(f"lesson {n} teach scene {i}: {exc}") from None
        row: dict[str, Any] = {"label": s(sc.get("label"), 24) or f"Part {i}", "title": s(sc.get("title"), 120),
                               "text": s(sc.get("text"), 2000), "chart": chart}
        a = sc.get("aside")
        if isinstance(a, dict) and s(a.get("text"), 800):
            row["aside"] = {"title": s(a.get("title"), 60) or "Did you know?", "text": s(a.get("text"), 800)}
        g = sc.get("guess")
        if isinstance(g, dict):
            opts = [s(o, 80) for o in (g.get("options") or [])[:4] if s(o, 80)]
            ans = g.get("answer")
            if len(opts) < 2 or not s(g.get("ask"), 240):
                raise ValueError(f"lesson {n}: teach scene {i} guess needs an ask and 2-4 options")
            if ans is not None and (not isinstance(ans, int) or isinstance(ans, bool) or not 0 <= ans < len(opts)):
                raise ValueError(f"lesson {n}: teach scene {i} guess answer must be an option index or null")
            row["guess"] = {"ask": s(g.get("ask"), 240), "options": opts, "answer": ans, "after": s(g.get("after"), 1000)}
        scenes.append(row)
    if not scenes:
        raise ValueError(f"lesson {n}: teach has no scenes")
    return {"style": T["style"], "name": TEACH_STYLES[T["style"]], "scenes": scenes, "brief": s(T.get("brief"), 1000)}


def _clean_sources(src: Any) -> list[dict[str, str]]:
    out = []
    for x in (src or [])[:12] if isinstance(src, list) else []:
        if isinstance(x, dict) and _URL_RE.match(str(x.get("url") or "")) and str(x.get("title") or "").strip():
            out.append({"title": str(x["title"]).strip()[:120], "url": str(x["url"])[:300]})
    return out


# ---------------------------------------------------------------- API models
class Questions(BaseModel):
    questions: list[dict[str, Any]]


class Lessons(BaseModel):
    lessons: list[dict[str, Any]]


class Photo(BaseModel):
    name: str
    png_b64: str


class Unlock(BaseModel):
    upto: int


class Settings(BaseModel):
    hw_first: bool | None = None
    hw_free: list[int] | None = None   # levels whose questions open without the earlier homework
    open_extra: list[int] | None = None   # levels opened out of order (testing); [] closes them again


class TeachVote(BaseModel):
    score: int   # 1 = boring, 2 = OK, 3 = loved it


class Reset(BaseModel):
    confirm: str
    lesson: int | None = None  # None = the whole game; questions and lessons are always kept


class Answer(BaseModel):
    id: str
    choice: int
    source: str = "dashboard"
    ms: int | None = None


# ---------------------------------------------------------------- endpoints: teacher (keyed)
@router.post("/questions")
def push_questions(req: Questions, request: Request) -> dict[str, Any]:
    """Add or update questions (same id = update; answers already given stay)."""
    _need_key(request)
    stored, errors = 0, []
    with _LOCK:
        db = _db()
        db.execute("BEGIN")
        for q in req.questions[:300]:
            try:
                old = S.q.get(str(q.get("id") or ""))
                seq = old["seq"] if old else S.seq + 1
                clean = _clean(q, seq)
            except ValueError as exc:
                errors.append(str(exc))
                continue
            if not old:
                if len(S.q) >= MAX_QUESTIONS:
                    errors.append(f"{clean['id']}: question store is full ({MAX_QUESTIONS})")
                    continue
                S.seq = seq
            db.execute("INSERT OR REPLACE INTO questions(id, seq, lesson, data) VALUES(?,?,?,?)",
                       (clean["id"], clean["seq"], clean["lesson"], json.dumps(clean, ensure_ascii=False)))
            S.q[clean["id"]] = clean
            stored += 1
        db.execute("COMMIT")
        return {"ok": not errors, "stored": stored, "errors": errors[:20], "counts": _counts()}


@router.post("/lessons")
def push_lessons(req: Lessons, request: Request) -> dict[str, Any]:
    """Add or update course lessons (content only; their check questions go through /questions)."""
    _need_key(request)
    stored, errors = 0, []
    with _LOCK:
        db = _db()
        db.execute("BEGIN")
        for L in req.lessons[:50]:
            try:
                clean = _clean_lesson(L)
            except (ValueError, TypeError) as exc:
                errors.append(str(exc))
                continue
            db.execute("INSERT OR REPLACE INTO lessons(n, data, updated) VALUES(?,?,?)",
                       (clean["lesson"], json.dumps(clean, ensure_ascii=False), _iso(_now())))
            S.lessons[clean["lesson"]] = clean
            stored += 1
        db.execute("COMMIT")
        return {"ok": not errors, "stored": stored, "errors": errors[:20], "lessons": len(S.lessons)}


@router.post("/unlock")
def unlock(req: Unlock, request: Request) -> dict[str, Any]:
    """Teacher override: open lessons 1..upto (for a student who already knows the basics)."""
    _need_key(request)
    with _LOCK:
        _db()
        _kv_set("unlock_upto", max(1, min(1000, int(req.upto))))
        return {"ok": True, "unlocked_upto": _unlocked_upto()}


@router.post("/settings")
def settings(req: Settings, request: Request) -> dict[str, Any]:
    """Teacher switches. hw_first: a level's questions wait for the earlier homework (default on; the owner turned
    it off 2026-12-10 to do the lesson quizzes first)."""
    _need_key(request)
    with _LOCK:
        _db()
        if req.hw_first is not None:
            _kv_set("hw_first", bool(req.hw_first))
        if req.hw_free is not None:
            _kv_set("hw_free", sorted({int(n) for n in req.hw_free if int(n) > 0}))
        if req.open_extra is not None:
            _kv_set("open_extra", sorted({int(n) for n in req.open_extra if 0 < int(n) <= 1000}))
        return {"ok": True, "hw_first": _hw_first_on(), "hw_free": sorted(_hw_free()), "open_extra": sorted(_open_extra()),
                "hw_missing": _hw_missing(10 ** 9)}


@router.post("/photo")
def push_photo(req: Photo, request: Request) -> dict[str, Any]:
    _need_key(request)
    if not _PHOTO_RE.match(req.name):
        raise HTTPException(status_code=400, detail="name must look like L04_Q2.png")
    try:
        data = base64.b64decode(req.png_b64, validate=True)
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=400, detail="bad base64")
    if not data.startswith(b"\x89PNG\r\n\x1a\n") or len(data) > 6_000_000:
        raise HTTPException(status_code=400, detail="not a PNG or bigger than 6 MB")
    PHOTO_DIR.mkdir(exist_ok=True)
    used = sum(f.stat().st_size for f in PHOTO_DIR.glob("*.png"))
    if used + len(data) > PHOTO_QUOTA:
        raise HTTPException(status_code=507, detail="photo storage is full")
    tmp = PHOTO_DIR / (req.name + ".tmp")
    tmp.write_bytes(data)
    tmp.replace(PHOTO_DIR / req.name)
    return {"ok": True, "url": f"/api/school/photo/{req.name}", "bytes": len(data)}


@router.post("/questions/{qid}/retire")
def retire_question(qid: str, request: Request) -> dict[str, Any]:
    _need_key(request)
    with _LOCK:
        db = _db()
        q = S.q.get(qid)
        if not q:
            raise HTTPException(status_code=404, detail="no such question")
        q["retired"] = True
        db.execute("UPDATE questions SET data=? WHERE id=?", (json.dumps(q, ensure_ascii=False), qid))
    return {"ok": True}


@router.post("/questions/{qid}/purge")
def purge_question(qid: str, request: Request) -> dict[str, Any]:
    """Delete a question AND its answers (and their XP) for good: for test questions or a broken question."""
    _need_key(request)
    with _LOCK:
        db = _db()
        existed = db.execute("DELETE FROM questions WHERE id=?", (qid,)).rowcount > 0
        removed = db.execute("DELETE FROM answers WHERE qid=?", (qid,)).rowcount
        _reload()
    return {"ok": True, "question_removed": existed, "answers_removed": removed}


@router.post("/reset")
def reset_progress(req: Reset, request: Request) -> dict[str, Any]:
    """Wipe progress (the whole game, or one lesson's check) but keep every question and lesson.
    For test clean-up or a fresh start. Needs confirm='RESET'."""
    _need_key(request)
    if req.confirm != "RESET":
        raise HTTPException(status_code=400, detail="send confirm='RESET'")
    with _LOCK:
        db = _db()
        db.execute("BEGIN")
        try:
            if req.lesson:
                n = int(req.lesson)
                removed = sum(db.execute("DELETE FROM answers WHERE qid=?", (i,)).rowcount for i in _lesson_check_ids(n))
                db.execute("DELETE FROM bonuses WHERE lesson=?", (n,))
                db.execute("DELETE FROM hw_subs WHERE lesson=?", (n,))
                passed = {k: v for k, v in _passed().items() if k != str(n)}
            else:
                removed = db.execute("DELETE FROM answers").rowcount
                db.execute("DELETE FROM bonuses")
                db.execute("DELETE FROM hw_subs")
                db.execute("DELETE FROM draw_subs")
                db.execute("INSERT OR REPLACE INTO kv(k, v) VALUES('draw_passed', '{}')")
                passed = {}
            db.execute("INSERT OR REPLACE INTO kv(k, v) VALUES('passed', ?)", (json.dumps(passed),))
            db.execute("COMMIT")
        except Exception:
            db.execute("ROLLBACK")
            raise
        _reload()
        return {"ok": True, "answers_removed": removed, "player": _player(), "unlocked_upto": _unlocked_upto()}


@router.get("/answers")
def answer_log(request: Request, since: str | None = None, limit: int = 500) -> dict[str, Any]:
    """Answer log with the question, for the teacher to update weak spots."""
    _need_key(request)
    with _LOCK:
        db = _db()
        lim = max(1, min(limit, 20000))
        if since:
            rows = db.execute("SELECT qid, choice, correct, xp, rep, at, day, source, ms, lesson, topic, level FROM answers "
                              "WHERE at > ? ORDER BY n LIMIT ?", (_iso(_parse(since)), lim)).fetchall()
        else:
            rows = db.execute("SELECT * FROM (SELECT n, qid, choice, correct, xp, rep, at, day, source, ms, lesson, topic, level "
                              "FROM answers ORDER BY n DESC LIMIT ?) ORDER BY n", (lim,)).fetchall()
            rows = [r[1:] for r in rows]
        out = []
        for qid, choice, correct, xp, rep, at, day, source, ms, lesson, topic, level in rows:
            q = S.q.get(qid) or {}
            out.append({"id": qid, "choice": choice, "correct": bool(correct), "xp": xp, "repeat": bool(rep), "at": at,
                        "day": day, "source": source, "ms": ms, "lesson": lesson, "topic": topic, "level": level,
                        "question": q.get("question"), "options": q.get("options"), "answer": q.get("answer"),
                        "explain": q.get("explain"), "photo": q.get("photo"), "pack": q.get("pack")})
        return {"answers": out, "player": _player(), "counts": _counts(),
                "path": {"unlocked_upto": _unlocked_upto(), "passed": _passed()}}


@router.get("/backup")
def backup(request: Request):
    """Consistent copy of the whole quiz database (lessons, questions, answers, progress)."""
    _need_key(request)
    with _LOCK:
        db = _db()
        out = ROOT / "school_backup.db"
        if out.exists():
            out.unlink()
        dst = sqlite3.connect(str(out))
        db.backup(dst)
        dst.close()
    return FileResponse(str(out), media_type="application/octet-stream", filename="school.db")


# ---------------------------------------------------------------- endpoints: player (public)
@router.get("/state")
def school_state() -> dict[str, Any]:
    with _LOCK:
        db = _db()
        upto, gate = _unlocked_upto(), _hw_gate()
        lessons: dict[int, dict[str, Any]] = {}
        for q in S.q.values():
            if not _allowed(q, upto, gate) or str(q.get("pack") or "").startswith("video") or _is_drill(q):
                continue
            n = int(q.get("lesson") or 0)
            title = (S.lessons.get(n) or {}).get("title") or q.get("topic") or ""
            row = lessons.setdefault(n, {"lesson": n, "topic": title, "total": 0, "answered": 0, "correct": 0})
            row["total"] += 1
            g = S.agg.get(q["id"])
            if g:
                row["answered"] += 1
                row["correct"] += 1 if g["last_correct"] else 0
        recent = []
        for qid, at, correct, choice, xp, source in db.execute(
                "SELECT qid, at, correct, choice, xp, source FROM answers ORDER BY n DESC LIMIT 15"):
            q = S.q.get(qid) or {}
            recent.append({"id": qid, "at": at, "correct": bool(correct), "choice": choice, "xp": xp, "source": source,
                           "question": q.get("question"), "lesson": q.get("lesson"), "topic": q.get("topic"),
                           "options": q.get("options"), "answer": q.get("answer")})
        current = next((n for n in sorted(S.lessons) if n <= upto and str(n) not in _passed()), None)
        return {"player": _player(), "counts": _counts(), "lessons": sorted(lessons.values(), key=lambda r: r["lesson"]),
                "recent": recent, "server_time": _iso(_now()),
                "path": {"total": len(S.lessons), "passed": len(_passed()), "unlocked_upto": upto, "current": current,
                         "current_title": (S.lessons.get(current) or {}).get("title") if current else None,
                         "hw_needed": _hw_missing(current) if current else []}}


@router.get("/path")
def path() -> dict[str, Any]:
    """The lesson map: stages -> lessons with locked / open / passed, stars and check progress."""
    with _LOCK:
        _db()
        upto = _unlocked_upto()
        stages: dict[int, dict[str, Any]] = {}
        current = None
        hw_done, hw_open = _hw_done(), _hw_pending()
        missing = _hw_missing(10 ** 9)
        for n in sorted(S.lessons):
            L = S.lessons[n]
            st = stages.setdefault(L["stage"], {"stage": L["stage"], "title": L["stage_title"], "about": L["stage_about"],
                                                "lessons": [], "passed": 0})
            pr = _lesson_progress(n)
            status = "passed" if pr["passed"] else "open" if _is_open(n, upto) else "locked"
            if status == "open" and current is None and n <= upto:
                current = n
            st["passed"] += pr["passed"]
            st["lessons"].append({"lesson": n, "title": L["title"], "difficulty": L["difficulty"], "minutes": L["minutes"],
                                  "goal": L["goal"], "status": status, "stars": pr["stars"], "total": pr["total"],
                                  "answered": pr["answered"], "correct": pr["correct"], "pct": pr["pct"],
                                  "hw": _hw_status(n, hw_done, hw_open), "hw_stars": int((hw_done.get(n) or {}).get("stars") or 0),
                                  "hw_needed": [m for m in missing if m < n]
                                  if status == "open" and n not in _hw_free() else []})
        return {"stages": [stages[k] for k in sorted(stages)], "unlocked_upto": upto, "current": current,
                "hw_missing": missing,
                "passed": len(_passed()), "total": len(S.lessons), "pass_pct": PASS_PCT, "player": _player()}


@router.get("/lesson/{n}")
def lesson(n: int) -> dict[str, Any]:
    with _LOCK:
        _db()
        L = S.lessons.get(n)
        if not L:
            raise HTTPException(status_code=404, detail="no such lesson")
        upto = _unlocked_upto()
        pr = _lesson_progress(n)
        status = "passed" if pr["passed"] else "open" if _is_open(n, upto) else "locked"
        head = {k: L[k] for k in ("lesson", "stage", "stage_title", "title", "difficulty", "minutes", "goal")}
        if status == "locked":
            return {**head, "status": status, "progress": pr, "unlocked_upto": upto,
                    "message": f"Pass lesson {upto} first. Every lesson opens the next one."}
        return {**L, "status": status, "progress": pr, "unlocked_upto": upto,
                "hw_needed": _hw_missing(n) if status == "open" else [],
                "prev": max([m for m in S.lessons if m < n] or [0]) or None,
                "next": min([m for m in S.lessons if m > n] or [0]) or None}


@router.get("/packs")
def packs() -> dict[str, Any]:
    """Extra question packs (video packs, chat lesson packs) with progress."""
    with _LOCK:
        _db()
        out: dict[str, dict[str, Any]] = {}
        for q in S.q.values():
            p = q.get("pack")
            if not p or p == "course" or q.get("retired"):
                continue
            row = out.setdefault(p, {"pack": p, "title": q.get("pack_title") or p, "url": q.get("source_url"),
                                     "kind": "video" if p.startswith("video") else "bos" if p.startswith("bos-") else "lesson",
                                     "lesson": q.get("lesson"),
                                     "total": 0, "answered": 0, "correct": 0, "levels": {}})
            row["total"] += 1
            row["levels"][q["level"]] = row["levels"].get(q["level"], 0) + 1
            g = S.agg.get(q["id"])
            if g:
                row["answered"] += 1
                row["correct"] += int(g["last_correct"])
        return {"packs": sorted(out.values(), key=lambda r: (r["kind"] != "video", r["pack"]))}


@router.get("/next")
def next_questions(mode: str = "smart", lesson: int = 0, n: int = 1, exclude: str = "", check: int = 0,
                   pack: str = "", level: str = "") -> dict[str, Any]:
    """mode: smart (due mistakes mixed into new ones), new, review (last try was wrong), random.
    check=1 + lesson=N: that lesson's check questions in order (unanswered first, then the wrong ones)."""
    with _LOCK:
        _db()
        skip = {x for x in exclude.split(",") if x}
        n = max(1, min(n, 20))
        upto, gate = _unlocked_upto(), _hw_gate()
        if check and lesson:
            if not _is_open(lesson, upto):
                raise HTTPException(status_code=423, detail="lesson is locked")
            need = _hw_missing(lesson) if str(lesson) not in _passed() else []
            if need:
                raise HTTPException(status_code=423, detail=f"homework first: hand in homework {_and_list(need)} to open "
                                                            f"the level {lesson} challenge")
            ids = [i for i in _lesson_check_ids(lesson) if i not in skip]
            todo = [i for i in ids if i not in S.agg] + [i for i in ids if i in S.agg and not S.agg[i]["last_correct"]]
            return {"questions": [_public(S.q[i]) for i in todo[:n]], "counts": _counts(lesson), "mode": "check",
                    "practice": False, "progress": _lesson_progress(lesson)}
        now = _now()
        qs = [q for q in S.q.values() if _allowed(q, upto, gate) and q["id"] not in skip
              and (not lesson or q.get("lesson") == lesson) and _pack_ok(q, pack)
              and (not level or q.get("level") == level)]
        new = sorted((q for q in qs if q["id"] not in S.agg), key=lambda q: (int(q.get("lesson") or 0), q["seq"]))
        wrong = sorted((q for q in qs if q["id"] in S.agg and not S.agg[q["id"]]["last_correct"]),
                       key=lambda q: S.agg[q["id"]]["last_at"])
        due = [q for q in wrong if now - _parse(S.agg[q["id"]]["last_at"]) >= REVIEW_AFTER]
        if mode == "new":
            pool = new
        elif mode == "review":
            pool = wrong
        elif mode == "random":
            pool = random.sample(qs, len(qs))
        else:
            pool = []
            di = ni = 0
            while len(pool) < n and (di < len(due) or ni < len(new)):
                if di < len(due) and (ni >= len(new) or len(pool) % 3 == 2):
                    pool.append(due[di])
                    di += 1
                else:
                    pool.append(new[ni])
                    ni += 1
        practice = False
        if not pool and mode == "smart" and qs:      # nothing new or due: practise (mistakes first, then old ones)
            practice = True
            rest = [q for q in qs if q not in wrong]
            pool = wrong + random.sample(rest, len(rest))
        return {"questions": [_public(q) for q in pool[:n]], "counts": _counts(lesson), "mode": mode, "practice": practice}


def _teach_compare() -> list[dict[str, Any]]:
    """The teaching-style test: per style the levels, the owner's votes and the first-try score of their checks."""
    votes = S.kv.get("teach_votes") or {}
    out = []
    for style, name in TEACH_STYLES.items():
        levels = sorted(n for n, L in S.lessons.items() if (L.get("teach") or {}).get("style") == style)
        vs = [int(votes[str(n)]["score"]) for n in levels if str(n) in votes]
        ids = [i for n in levels for i in _lesson_check_ids(n)]
        seen = [i for i in ids if i in S.agg]
        first = sum(1 for i in seen if S.agg[i].get("first_correct"))
        out.append({"style": style, "name": name, "levels": levels, "votes": len(vs),
                    "avg_vote": round(sum(vs) / len(vs), 2) if vs else None,
                    "answered": len(seen), "first_try_pct": round(first / len(seen), 3) if seen else None})
    return out


@router.get("/teach")
def teach_test() -> dict[str, Any]:
    with _LOCK:
        _db()
        return {"styles": _teach_compare(), "votes": S.kv.get("teach_votes") or {}}


@router.post("/teach/{n}/vote")
def teach_vote(n: int, req: TeachVote) -> dict[str, Any]:
    """'How was this way of teaching?' after a Story / Case mode lesson (1 boring, 2 OK, 3 loved it; last vote counts)."""
    if req.score not in (1, 2, 3):
        raise HTTPException(status_code=400, detail="score must be 1, 2 or 3")
    with _LOCK:
        _db()
        L = S.lessons.get(n)
        style = (L or {}).get("teach", {}).get("style") if L else None
        if not style:
            raise HTTPException(status_code=404, detail="this level has no teaching-style test")
        if not _lesson_progress(n)["passed"] and not _is_open(n, _unlocked_upto()):
            raise HTTPException(status_code=423, detail="lesson locked")
        votes = dict(S.kv.get("teach_votes") or {})
        votes[str(n)] = {"style": style, "score": req.score, "at": _iso(_now())}
        _kv_set("teach_votes", votes)
        return {"ok": True, "styles": _teach_compare()}


@router.post("/answer")
def answer(req: Answer) -> dict[str, Any]:
    with _LOCK:
        db = _db()
        q = S.q.get(req.id)
        if not q or q.get("retired"):
            raise HTTPException(status_code=404, detail="no such question")
        if not _allowed(q, _unlocked_upto(), _hw_gate()):
            need = _hw_missing(int(q.get("lesson") or 0))
            raise HTTPException(status_code=423, detail=(f"homework first: hand in homework {_and_list(need)}" if need
                                                         else "this level is locked"))
        if not 0 <= req.choice < len(q["options"]):
            raise HTTPException(status_code=400, detail="choice out of range")
        now = _now()
        g = S.agg.get(req.id)
        lvl_before = _player()["level"]
        if g and now - _parse(g["last_at"]) < dt.timedelta(seconds=3):
            row = db.execute("SELECT correct, xp, rep FROM answers WHERE qid=? ORDER BY n DESC LIMIT 1", (req.id,)).fetchone()
            correct, xp, repeat = bool(row[0]), int(row[1]), bool(row[2])   # double click: same result, no extra XP
            award = None
        else:
            correct = req.choice == q["answer"]
            repeat = g is not None
            xp = 1
            if correct:
                xp = XP_BASE.get(q["level"], 20) + (5 if q.get("photo") or q.get("chart") else 0) + min(20, 2 * S.combo)
                if repeat:
                    xp = max(3, xp // 2)
            day = now.astimezone(BD).date().isoformat()
            db.execute("INSERT INTO answers(qid, choice, correct, xp, rep, at, day, source, ms, lesson, topic, level) "
                       "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                       (req.id, req.choice, int(correct), xp, int(repeat), _iso(now), day,
                        "chat" if req.source == "chat" else "dashboard",
                        req.ms if isinstance(req.ms, int) and 0 <= req.ms < 3_600_000 else None,
                        q.get("lesson"), q.get("topic"), q.get("level")))
            _agg_add(req.id, correct, xp, _iso(now), day)
            award = _maybe_pass(int(q.get("lesson") or 0)) if q.get("check") else None
        player = _player()
        out = {"correct": correct, "answer": q["answer"], "explain": q.get("explain") or "",
               "answer_photo": q.get("answer_photo"), "reveal": (q.get("chart") or {}).get("reveal"), "xp": xp,
               "repeat": repeat, "leveled_up": player["level"] > lvl_before, "player": player, "counts": _counts(),
               "lesson_passed": award}
        if q.get("check") and q.get("lesson"):
            out["progress"] = _lesson_progress(int(q["lesson"]))
        return out


_KIND_RANK = {"answer": 0, "pass": 1}


def _chat_key(item: dict[str, Any]) -> tuple[str, int, int]:
    return item["at"], _KIND_RANK[item["kind"]], item["n"]


@router.get("/chat")
def chat_history(before: str = "", limit: int = 40) -> dict[str, Any]:
    """The bot chat log, oldest first: every answer (question, your pick, right or wrong, XP) and every level passed.
    Page backwards with `before` = the `cursor` of the oldest item you have."""
    with _LOCK:
        db = _db()
        lim = max(1, min(int(limit), 200))
        cut: tuple[str, int, int] | None = None
        if before:
            try:
                at_c, k_c, n_c = before.rsplit("|", 2)
                cut = (_iso(_parse(at_c)), int(k_c), int(n_c))
            except Exception:  # noqa: BLE001
                raise HTTPException(status_code=400, detail="bad cursor")
        at_max = cut[0] if cut else "9999"
        items: list[dict[str, Any]] = []
        for n, qid, choice, correct, xp, rep, at, source in db.execute(
                "SELECT n, qid, choice, correct, xp, rep, at, source FROM answers WHERE at <= ? ORDER BY at DESC, n DESC "
                "LIMIT ?", (at_max, lim + 30)):
            q = S.q.get(qid) or {}
            video = str(q.get("pack") or "").startswith("video")
            items.append({"kind": "answer", "n": n, "at": at, "qid": qid, "question": q.get("question") or "(question removed)",
                          "options": q.get("options") or [], "choice": choice, "answer": q.get("answer"),
                          "correct": bool(correct), "xp": xp, "repeat": bool(rep), "source": source,
                          "explain": q.get("explain") or "", "lesson": q.get("lesson"), "level": q.get("level"),
                          "check": bool(q.get("check")), "chart": bool(q.get("chart")),
                          "pack_title": q.get("pack_title") if video else None})
        passed = _passed()
        for n, lesson_n, xp, at in db.execute(
                "SELECT n, lesson, xp, at FROM bonuses WHERE kind='lesson' AND at <= ? ORDER BY at DESC, n DESC LIMIT ?",
                (at_max, lim + 30)):
            L = S.lessons.get(lesson_n) or {}
            items.append({"kind": "pass", "n": n, "at": at, "lesson": lesson_n, "title": L.get("title"),
                          "stage": L.get("stage"), "stage_title": L.get("stage_title"),
                          "stars": int((passed.get(str(lesson_n)) or {}).get("stars", 0)), "xp": xp,
                          "next_lesson": lesson_n + 1 if (lesson_n + 1) in S.lessons else None})
        if cut:
            items = [i for i in items if _chat_key(i) < cut]
        items.sort(key=_chat_key)
        items = items[-lim:]
        more = False
        if items:
            o = items[0]
            more = bool(db.execute("SELECT 1 FROM answers WHERE at < ? LIMIT 1", (o["at"],)).fetchone()
                        or db.execute("SELECT 1 FROM bonuses WHERE kind='lesson' AND at < ? LIMIT 1", (o["at"],)).fetchone())
            # same-second rows older than the oldest item (rare) also count as "more"
            if not more:
                same = db.execute("SELECT COUNT(*) FROM answers WHERE at = ?", (o["at"],)).fetchone()[0] + \
                    db.execute("SELECT COUNT(*) FROM bonuses WHERE kind='lesson' AND at = ?", (o["at"],)).fetchone()[0]
                more = same > sum(1 for i in items if i["at"] == o["at"])
        for i in items:
            i["cursor"] = f"{i['at']}|{_KIND_RANK[i['kind']]}|{i['n']}"
        return {"items": items, "more": more, "player": _player()}

# ---------------------------------------------------------------- homework (1 per level, opens when the level is passed)
HW_PASS_STARS = ((0.9, 3), (0.7, 2))          # score >= 90% = 3 stars, >= 70% = 2, else 1


def _hw_done() -> dict[int, dict[str, Any]]:
    """lesson -> the FIRST finished homework submission (its score and stars count; later ones are practice)."""
    out: dict[int, dict[str, Any]] = {}
    for lesson_n, sid, score, stars, done_at in _db().execute(
            "SELECT lesson, id, score, stars, done_at FROM hw_subs WHERE done=1 ORDER BY id"):
        out.setdefault(lesson_n, {"id": sid, "score": score, "stars": stars, "at": done_at})
    return out


def _hw_pending() -> set[int]:
    return {r[0] for r in _db().execute("SELECT DISTINCT lesson FROM hw_subs WHERE done=0")}


def _hw_status(n: int, done: dict[int, Any], pending: set[int]) -> str:
    if n not in S.hw:
        return "none"
    if n in done:
        return "done"
    if str(n) not in _passed():
        return "locked"
    return "submitted" if n in pending else "open"


def _hw_first_on() -> bool:
    """Is the "homework first" rule on? (kv hw_first, default on; switched with POST /settings)."""
    return bool(S.kv.get("hw_first", True))


def _hw_free() -> set[int]:
    """Levels the teacher let through without the earlier homework (kv hw_free; 2026-12-10: level 4 only)."""
    return {int(n) for n in (S.kv.get("hw_free") or [])}


def _hw_missing(before: int) -> list[int]:
    """Homework to hand in before the questions of level `before` open: every earlier, passed level whose homework
    exists but was never handed in (a hand-in still waiting for its self-check counts as handed in).
    Empty when the homework-first rule is switched off."""
    if not S.hw or not _hw_first_on() or before in _hw_free():
        return []
    passed, done, pending = _passed(), _hw_done(), _hw_pending()
    return [m for m in sorted(S.hw) if m < before and str(m) in passed and m not in done and m not in pending]


def _hw_gate() -> int | None:
    """The first passed level whose homework is not handed in yet (levels after it stay closed), or None."""
    missing = _hw_missing(10 ** 9)
    return missing[0] if missing else None


def _and_list(xs: list[int]) -> str:
    xs = [str(x) for x in xs]
    return xs[0] if len(xs) == 1 else ", ".join(xs[:-1]) + " and " + xs[-1]


def _clean_homework(H: dict[str, Any]) -> dict[str, Any]:
    n = int(H.get("lesson") or 0)
    if not 1 <= n <= 1000:
        raise ValueError(f"homework lesson {n} must be 1-1000")
    s = lambda v, k: str(v or "").strip()[:k]  # noqa: E731
    if not s(H.get("title"), 160):
        raise ValueError(f"homework {n}: no title")
    tasks, ids = [], set()
    for t in (H.get("tasks") or [])[:10]:
        tid = str(t.get("id") or "")
        if not _ID_RE.match(tid) or tid in ids:
            raise ValueError(f"homework {n}: bad or duplicate task id {tid!r}")
        ids.add(tid)
        typ = t.get("type")
        if typ not in ("choice", "number", "practice"):
            raise ValueError(f"{tid}: type must be choice / number / practice")
        q = s(t.get("question"), 2000)
        if not q:
            raise ValueError(f"{tid}: empty question")
        level = str(t.get("level") or "medium").lower()
        try:
            chart, table = _clean_chart(t.get("chart")), _clean_table(t.get("table"))
        except (ValueError, KeyError, TypeError) as exc:
            raise ValueError(f"{tid}: {exc}") from None
        row: dict[str, Any] = {"id": tid, "type": typ, "level": level if level in XP_BASE else "medium", "question": q,
                               "hint": s(t.get("hint"), 400) or None, "chart": chart, "table": table}
        if typ == "choice":
            opts = [s(o, 300) for o in (t.get("options") or [])]
            if not 2 <= len(opts) <= 4 or not all(opts):
                raise ValueError(f"{tid}: needs 2-4 non-empty options")
            ans = t.get("answer")
            if isinstance(ans, str) and len(ans.strip()) == 1 and ans.strip().upper() in "ABCD":
                ans = "ABCD".index(ans.strip().upper())
            if not isinstance(ans, int) or isinstance(ans, bool) or not 0 <= ans < len(opts):
                raise ValueError(f"{tid}: answer must be a letter inside the options")
            row.update(options=opts, answer=ans, explain=s(t.get("explain"), 2500))
        elif typ == "number":
            row.update(answer=_num(t.get("answer")), tolerance=abs(_num(t.get("tolerance") or 0)),
                       unit=s(t.get("unit"), 20), explain=s(t.get("explain"), 2500))
        else:
            fields = []
            for f in (t.get("fields") or [])[:6]:
                key = str(f.get("key") or "")
                if not _KEY_RE.match(key) or any(x["key"] == key for x in fields):
                    raise ValueError(f"{tid}: bad or duplicate field key {key!r}")
                kind = f.get("kind") if f.get("kind") in ("number", "text", "long") else "text"
                fields.append({"key": key, "label": s(f.get("label"), 200) or key, "kind": kind})
            if not fields:
                raise ValueError(f"{tid}: practice needs 1+ fields")
            checklist = [s(x, 300) for x in (t.get("checklist") or [])[:6] if s(x, 300)]
            if len(checklist) < 2:
                raise ValueError(f"{tid}: practice needs 2+ checklist items")
            row.update(fields=fields, checklist=checklist, model=s(t.get("model"), 3000),
                       where=t.get("where") if t.get("where") in HW_WHERE else "journal")
        tasks.append(row)
    if len(tasks) < 2:
        raise ValueError(f"homework {n}: needs 2+ tasks")
    return {"lesson": n, "title": s(H.get("title"), 160), "minutes": max(1, min(90, int(H.get("minutes") or 15))),
            "intro": s(H.get("intro"), 1500), "tasks": tasks, "sources": _clean_sources(H.get("sources"))}


def _hw_number(raw: str, unit: str) -> float | None:
    """A typed answer as a number: accepts 1,064.60 / $461.10 / 40% / 0.87R / +1.5 / 19:30 (= 19.5 hours)."""
    x = raw.replace(",", "").replace("$", "").replace("%", "").replace("−", "-").strip()
    if unit and x.lower().endswith(unit.lower()):
        x = x[: -len(unit)].strip()
    x = re.sub(r"\s*(r|usd|lots?|points?|pips?|hours?|h|candles?|oz)$", "", x, flags=re.I).strip()
    m = re.fullmatch(r"(\d{1,2}):(\d{2})", x)
    try:
        return int(m.group(1)) + int(m.group(2)) / 60 if m else _num(x)
    except (ValueError, TypeError):
        return None


def _hw_public_task(t: dict[str, Any]) -> dict[str, Any]:
    out = {k: t.get(k) for k in ("id", "type", "level", "question", "hint", "table", "options", "unit", "fields", "where")}
    if t.get("chart"):
        out["chart"] = {k: v for k, v in t["chart"].items() if k != "reveal"}
    return out


def _hw_solution(t: dict[str, Any]) -> dict[str, Any]:
    out = {"id": t["id"], "type": t["type"], "explain": t.get("explain"), "model": t.get("model"),
           "checklist": t.get("checklist"), "reveal": (t.get("chart") or {}).get("reveal")}
    if t["type"] in ("choice", "number"):
        out["answer"] = t["answer"]
    if t["type"] == "number":
        out["tolerance"] = t["tolerance"]
    return out


def _hw_sub_row(r: tuple) -> dict[str, Any]:
    sid, lesson_n, at, answers, results, checks, score, stars, done, xp, done_at, review, reviewed_at = r
    return {"id": sid, "lesson": lesson_n, "at": at, "answers": json.loads(answers or "{}"),
            "results": json.loads(results or "{}"), "checks": json.loads(checks or "{}"), "score": score,
            "stars": stars, "done": bool(done), "xp": xp, "done_at": done_at, "review": review, "reviewed_at": reviewed_at}


_SUB_COLS = "id, lesson, at, answers, results, checks, score, stars, done, xp, done_at, review, reviewed_at"


def _hw_open_or_423(n: int) -> dict[str, Any]:
    H = S.hw.get(n)
    if not H:
        raise HTTPException(status_code=404, detail="no homework for this level yet")
    if str(n) not in _passed():
        raise HTTPException(status_code=423, detail=f"beat level {n} first: its homework opens after the level check")
    return H


class HomeworkPush(BaseModel):
    homework: list[dict[str, Any]]


class HwSubmit(BaseModel):
    answers: dict[str, Any]


class HwSelfCheck(BaseModel):
    sub_id: int
    checks: dict[str, list[bool]]


class HwReview(BaseModel):
    sub_id: int
    text: str


@router.post("/homework")
def push_homework(req: HomeworkPush, request: Request) -> dict[str, Any]:
    """Add or update homework (one per level; same level = update; submissions stay)."""
    _need_key(request)
    stored, errors = 0, []
    with _LOCK:
        db = _db()
        db.execute("BEGIN")
        for H in req.homework[:50]:
            try:
                clean = _clean_homework(H)
            except (ValueError, TypeError, KeyError) as exc:
                errors.append(str(exc))
                continue
            db.execute("INSERT OR REPLACE INTO homework(n, data, updated) VALUES(?,?,?)",
                       (clean["lesson"], json.dumps(clean, ensure_ascii=False), _iso(_now())))
            S.hw[clean["lesson"]] = clean
            stored += 1
        db.execute("COMMIT")
        return {"ok": not errors, "stored": stored, "errors": errors[:20], "homework": len(S.hw)}


@router.get("/homework")
def homework_list() -> dict[str, Any]:
    """Every homework level with its status: locked (level not beaten), open, submitted (waiting for your self-check),
    done (stars from the first finished try)."""
    with _LOCK:
        _db()
        done, pending = _hw_done(), _hw_pending()
        reviewed = {r[0] for r in S.db.execute("SELECT DISTINCT lesson FROM hw_subs WHERE review IS NOT NULL AND review != ''")}
        items = []
        for n in sorted(S.hw):
            H, d = S.hw[n], done.get(n) or {}
            items.append({"lesson": n, "title": H["title"], "minutes": H["minutes"], "tasks": len(H["tasks"]),
                          "status": _hw_status(n, done, pending), "stars": int(d.get("stars") or 0),
                          "score": d.get("score"), "reviewed": n in reviewed,
                          "lesson_title": (S.lessons.get(n) or {}).get("title")})
        return {"items": items, "done": len(done), "total": len(S.hw), "player": _player()}


@router.get("/homework/{n}")
def homework_get(n: int) -> dict[str, Any]:
    with _LOCK:
        db = _db()
        H = S.hw.get(n)
        if not H:
            raise HTTPException(status_code=404, detail="no homework for this level yet")
        done, pending = _hw_done(), _hw_pending()
        status = _hw_status(n, done, pending)
        head = {"lesson": n, "title": H["title"], "minutes": H["minutes"], "status": status, "tasks_count": len(H["tasks"]),
                "lesson_title": (S.lessons.get(n) or {}).get("title")}
        if status == "locked":
            return {**head, "message": f"Beat level {n} first. Its homework opens when you pass the level check."}
        subs = [_hw_sub_row(r) for r in db.execute(f"SELECT {_SUB_COLS} FROM hw_subs WHERE lesson=? ORDER BY id", (n,))]
        out = {**head, "intro": H["intro"], "sources": H.get("sources") or [],
               "tasks": [_hw_public_task(t) for t in H["tasks"]], "subs": subs[-5:], "first_done": done.get(n),
               "prev": max([m for m in S.hw if m < n] or [0]) or None, "next": min([m for m in S.hw if m > n] or [0]) or None}
        if subs:                                        # answers are shown only after a submission
            out["solutions"] = [_hw_solution(t) for t in H["tasks"]]
        return out


@router.post("/homework/{n}/submit")
def homework_submit(n: int, req: HwSubmit) -> dict[str, Any]:
    """Hand in the homework: choice / number tasks are marked now; practice tasks come back with the model answer and
    a checklist for the self-check."""
    if len(json.dumps(req.answers)) > 60_000:
        raise HTTPException(status_code=413, detail="answers are too long")
    with _LOCK:
        db = _db()
        H = _hw_open_or_423(n)
        answers, results = {}, {}
        for t in H["tasks"]:
            a = req.answers.get(t["id"])
            a = a if isinstance(a, dict) else {}
            if t["type"] == "choice":
                c = a.get("choice")
                c = c if isinstance(c, int) and not isinstance(c, bool) and 0 <= c < len(t["options"]) else None
                answers[t["id"]] = {"choice": c}
                results[t["id"]] = {"correct": c == t["answer"]}
            elif t["type"] == "number":
                raw = str(a.get("value") if a.get("value") is not None else "").strip()[:40]
                v = _hw_number(raw, t.get("unit") or "")
                answers[t["id"]] = {"value": raw}
                results[t["id"]] = {"correct": v is not None and abs(v - t["answer"]) <= t["tolerance"] + 1e-9}
            else:
                fields = a.get("fields") if isinstance(a.get("fields"), dict) else {}
                answers[t["id"]] = {"fields": {f["key"]: str(fields.get(f["key"]) or "")[:4000] for f in t["fields"]}}
        if not any((x.get("choice") is not None) or x.get("value") or any((x.get("fields") or {}).values())
                   for x in answers.values()):
            raise HTTPException(status_code=400, detail="the homework is empty: answer at least one task")
        now = _now()
        cur = db.execute("INSERT INTO hw_subs(lesson, at, answers, results) VALUES(?,?,?,?)",
                         (n, _iso(now), json.dumps(answers, ensure_ascii=False), json.dumps(results)))
        auto = [r["correct"] for r in results.values()]
        return {"sub_id": cur.lastrowid, "results": results, "auto_right": sum(auto), "auto_total": len(auto),
                "solutions": [_hw_solution(t) for t in H["tasks"]],
                "needs_selfcheck": any(t["type"] == "practice" for t in H["tasks"])}


@router.post("/homework/{n}/selfcheck")
def homework_selfcheck(n: int, req: HwSelfCheck) -> dict[str, Any]:
    """Finish a submission with the honest self-check of the practice tasks. Score = every task worth 1 (auto tasks
    right/wrong, practice tasks = ticked share of the checklist). The first finished try gives stars and XP."""
    with _LOCK:
        db = _db()
        H = _hw_open_or_423(n)
        r = db.execute(f"SELECT {_SUB_COLS} FROM hw_subs WHERE id=? AND lesson=?", (req.sub_id, n)).fetchone()
        if not r:
            raise HTTPException(status_code=404, detail="no such submission")
        sub = _hw_sub_row(r)
        if sub["done"]:
            return {"score": sub["score"], "stars": sub["stars"], "xp": sub["xp"], "first": False, "player": _player(),
                    "already": True}
        checks, total = {}, 0.0
        for t in H["tasks"]:
            if t["type"] == "practice":
                ticks = [bool(x) for x in (req.checks.get(t["id"]) or [])][: len(t["checklist"])]
                ticks += [False] * (len(t["checklist"]) - len(ticks))
                filled = any((sub["answers"].get(t["id"], {}).get("fields") or {}).values())
                if not filled:
                    ticks = [False] * len(ticks)            # an empty practice task cannot be ticked
                checks[t["id"]] = ticks
                total += sum(ticks) / len(ticks)
            else:
                total += 1.0 if sub["results"].get(t["id"], {}).get("correct") else 0.0
        score = round(total / len(H["tasks"]), 3)
        stars = next((st for cut, st in HW_PASS_STARS if score >= cut), 1)
        first = n not in _hw_done()
        xp = 0
        now = _now()
        if first:
            diff = int((S.lessons.get(n) or {}).get("difficulty") or 1)
            xp = 25 + 5 * diff + 10 * (stars - 1)
            db.execute("INSERT INTO bonuses(kind, lesson, xp, at, day) VALUES('homework', ?, ?, ?, ?)",
                       (n, xp, _iso(now), now.astimezone(BD).date().isoformat()))
            S.bonus_xp += xp
        db.execute("UPDATE hw_subs SET checks=?, score=?, stars=?, done=1, xp=?, done_at=? WHERE id=?",
                   (json.dumps(checks), score, stars, xp, _iso(now), req.sub_id))
        return {"score": score, "stars": stars, "xp": xp, "first": first, "player": _player(),
                "next": min([m for m in S.hw if m > n] or [0]) or None}


@router.get("/homework_subs")
def homework_subs(request: Request, since: str | None = None, lesson: int = 0, limit: int = 200) -> dict[str, Any]:
    """Teacher: every homework submission with the answers, to read and write feedback."""
    _need_key(request)
    with _LOCK:
        db = _db()
        sql, args = f"SELECT {_SUB_COLS} FROM hw_subs WHERE 1=1", []
        if since:
            sql += " AND at > ?"
            args.append(_iso(_parse(since)))
        if lesson:
            sql += " AND lesson = ?"
            args.append(int(lesson))
        sql += " ORDER BY id DESC LIMIT ?"
        args.append(max(1, min(int(limit), 2000)))
        subs = [_hw_sub_row(r) for r in db.execute(sql, args)]
        for x in subs:
            H = S.hw.get(x["lesson"]) or {}
            x["title"] = H.get("title")
            x["tasks"] = [{"id": t["id"], "type": t["type"], "question": t["question"],
                           "fields": t.get("fields"), "checklist": t.get("checklist")} for t in H.get("tasks", [])]
        return {"subs": subs[::-1]}


@router.post("/homework/{n}/subs/{sid}/purge")
def homework_purge_sub(n: int, sid: int, request: Request) -> dict[str, Any]:
    """Teacher: delete one submission for good (and its XP if it was the first finished try): test clean-up."""
    _need_key(request)
    with _LOCK:
        db = _db()
        r = db.execute("SELECT xp, done_at FROM hw_subs WHERE id=? AND lesson=?", (sid, n)).fetchone()
        if not r:
            raise HTTPException(status_code=404, detail="no such submission")
        if r[0]:
            db.execute("DELETE FROM bonuses WHERE kind='homework' AND lesson=? AND xp=? AND at=?", (n, r[0], r[1]))
        db.execute("DELETE FROM hw_subs WHERE id=?", (sid,))
        _reload()
        return {"ok": True, "player": _player()}


@router.post("/homework/{n}/delete")
def homework_delete(n: int, request: Request) -> dict[str, Any]:
    """Teacher: remove a homework with all its submissions and homework XP."""
    _need_key(request)
    with _LOCK:
        db = _db()
        db.execute("DELETE FROM homework WHERE n=?", (n,))
        subs = db.execute("DELETE FROM hw_subs WHERE lesson=?", (n,)).rowcount
        db.execute("DELETE FROM bonuses WHERE kind='homework' AND lesson=?", (n,))
        _reload()
        return {"ok": True, "subs_removed": subs, "homework": len(S.hw)}


@router.post("/homework/{n}/review")
def homework_review(n: int, req: HwReview, request: Request) -> dict[str, Any]:
    """Teacher feedback on one submission (shown on the homework page)."""
    _need_key(request)
    with _LOCK:
        db = _db()
        ok = db.execute("UPDATE hw_subs SET review=?, reviewed_at=? WHERE id=? AND lesson=?",
                        (req.text.strip()[:6000] or None, _iso(_now()), req.sub_id, n)).rowcount
        if not ok:
            raise HTTPException(status_code=404, detail="no such submission")
        return {"ok": True}


@router.get("/photo/{name}")
def photo(name: str):
    if not _PHOTO_RE.match(name):
        raise HTTPException(status_code=400, detail="bad name")
    f = PHOTO_DIR / name
    if not f.exists():
        raise HTTPException(status_code=404, detail="no such photo")
    return FileResponse(str(f), media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


# ── narrator voice (Listen mode): one MP3 per spoken line, recorded on the PC by SEAN-SCHOOL/tools/voice_build.py ──
_VOICE_FILE_RE = re.compile(r"^[0-9a-f]{20}\.mp3$")


@router.get("/voice/lesson/{n}")
def voice_lesson(n: int):
    """The narrator manifest of a lesson: {lines: {spoken text: [clip key, ms, [[char, ms], ...]]}}. Locked lessons
    give nothing, like /lesson/{n} (the manifest holds the lesson text)."""
    with _LOCK:
        _db()
        if n not in S.lessons:
            raise HTTPException(status_code=404, detail="no such lesson")
        if not _lesson_progress(n)["passed"] and not _is_open(n, _unlocked_upto()):
            raise HTTPException(status_code=423, detail="lesson locked")
    f = VOICE_DIR / "lessons" / f"L{n:03d}.json"
    if not f.exists():
        raise HTTPException(status_code=404, detail="no narrator voice for this lesson yet")
    return FileResponse(str(f), media_type="application/json", headers={"Cache-Control": "no-cache"})


@router.get("/voice/f/{name}")
def voice_file(name: str):
    if not _VOICE_FILE_RE.match(name):
        raise HTTPException(status_code=400, detail="bad name")
    f = VOICE_DIR / "f" / name
    if not f.exists():
        raise HTTPException(status_code=404, detail="no such clip")
    # the name is a hash of the text, so a clip never changes
    return FileResponse(str(f), media_type="audio/mpeg", headers={"Cache-Control": "public, max-age=31536000, immutable"})


# ---------------------------------------------------------------- "Do the task now": drawing levels (2026-12-17)
# The student draws on a real gold chart (Swing High / Low, HH / HL / LH / LL, Buyside / Sellside Liquidity, EQL HIGH /
# LOW, Asian High / Low) and the drawing is scored against an answer key built on the PC (SEAN-SCHOOL
# tools/draw_build.py, the course's own rules). Keys are never sent before a submit. Level 1 is open; a level opens when
# the one before it is passed (average of the best task scores >= 70%). XP from the first try of each task.
DRAW_PASS = 0.7
DRAW_TYPES = ("swing_high", "swing_low", "hh", "hl", "lh", "ll", "bsl", "ssl", "eqh", "eql", "asia_high", "asia_low")
_DRAW_GROUP = {"swing_high": "hp", "hh": "hp", "lh": "hp", "swing_low": "lp", "hl": "lp", "ll": "lp", "bsl": "bsl",
               "ssl": "ssl", "eqh": "eqh", "eql": "eql", "asia_high": "ah", "asia_low": "al"}
_DRAW_HIGH = {"swing_high", "hh", "lh", "bsl", "eqh", "asia_high"}
_DRAW_NAME = {"swing_high": "Swing High", "swing_low": "Swing Low", "hh": "HH", "hl": "HL", "lh": "LH", "ll": "LL",
              "bsl": "Buyside Liquidity", "ssl": "Sellside Liquidity", "eqh": "EQL HIGH", "eql": "EQL LOW",
              "asia_high": "Asian High", "asia_low": "Asian Low"}
_DRAW_BONUS = 9000          # bonuses.lesson for drawing levels: never clashes with a course level
_DRAW_ID_RE = re.compile(r"^D\d{2}-\d{2}$")


def _draw_passed() -> dict[str, dict[str, Any]]:
    return S.kv.setdefault("draw_passed", {})


def _clean_draw_task(t: dict[str, Any], n: int, example: bool = False) -> dict[str, Any]:
    tid = str(t.get("id") or "")
    if not example and (not _DRAW_ID_RE.match(tid) or not tid.startswith(f"D{n:02d}-")):
        raise ValueError(f"task id {tid!r} must look like D{n:02d}-01")
    chart = _clean_chart(t.get("chart"))
    if not chart:
        raise ValueError(f"{tid or 'example'}: chart missing")
    times = {b[0] for b in chart["bars"]}
    tools = [x for x in (t.get("tools") or []) if x in DRAW_TYPES]
    if not tools:
        raise ValueError(f"{tid or 'example'}: no tools")
    key = []
    for k in (t.get("key") or [])[:60]:
        typ = k.get("type")
        if typ not in DRAW_TYPES or int(k.get("t", -1)) not in times:
            raise ValueError(f"{tid or 'example'}: key item {k!r} is not on the chart")
        row = {"type": typ, "t": int(k["t"]), "price": _num(k["price"]),
               "alts": [int(x) for x in (k.get("alts") or [])[:12] if int(x) in times],
               "ok": [x for x in (k.get("ok") or []) if x in DRAW_TYPES], "why": str(k.get("why") or "")[:240]}
        if typ in ("eqh", "eql"):
            if int(k.get("t2", -1)) not in times:
                raise ValueError(f"{tid or 'example'}: equal pair needs t2 on the chart")
            row["t2"] = int(k["t2"])
            row["alts2"] = [int(x) for x in (k.get("alts2") or [])[:12] if int(x) in times]
        key.append(row)
    if not key:
        raise ValueError(f"{tid or 'example'}: empty key")
    prefill = []
    for p in (t.get("prefill") or [])[:60]:
        typ = p.get("type")
        if typ == "session":
            prefill.append({"type": "session", "t": int(p["t"]), "t2": int(p["t2"]), "text": str(p.get("text") or "")[:30]})
        elif typ in DRAW_TYPES and int(p.get("t", -1)) in times:
            prefill.append({"type": typ, "t": int(p["t"]), "price": _num(p.get("price") or 0)})
    out = {"id": tid, "title": str(t.get("title") or "")[:80], "ask": str(t.get("ask") or "")[:400],
           "tip": str(t.get("tip") or "")[:300], "level": t.get("level") if t.get("level") in XP_BASE else "medium",
           "tools": tools, "chart": chart, "key": key, "prefill": prefill, "atr": _num(t.get("atr") or 0),
           "k": int(t.get("k") or 3), "eq_atr": _num(t.get("eq_atr") or 0.1)}
    if example:
        out["text"] = str(t.get("text") or "")[:300]
    return out


def _clean_draw_level(L: dict[str, Any]) -> dict[str, Any]:
    n = int(L.get("level") or 0)
    if not 1 <= n <= 50:
        raise ValueError("level must be 1-50")
    strs = lambda xs, m: [str(x)[:m] for x in (xs or [])[:10] if str(x).strip()]  # noqa: E731
    out = {"level": n, "title": str(L.get("title") or "")[:80], "goal": str(L.get("goal") or "")[:300],
           "intro": str(L.get("intro") or "")[:800], "rules": strs(L.get("rules"), 300), "steps": strs(L.get("steps"), 300),
           "mistakes": strs(L.get("mistakes"), 300), "tasks": [], "example": None}
    if not out["title"] or not out["rules"]:
        raise ValueError(f"level {n}: title and rules are needed")
    if L.get("example"):
        ex = dict(L["example"])
        out["example"] = {"title": str(ex.get("title") or "Example")[:80], **_clean_draw_task(ex, n, example=True)}
    seen = set()
    for t in (L.get("tasks") or [])[:10]:
        ct = _clean_draw_task(t, n)
        if ct["id"] in seen:
            raise ValueError(f"duplicate task {ct['id']}")
        seen.add(ct["id"])
        out["tasks"].append(ct)
    if not out["tasks"]:
        raise ValueError(f"level {n}: no tasks")
    return out


def _draw_stats() -> dict[str, dict[str, Any]]:
    """Per task: tries, first score, best score."""
    out: dict[str, dict[str, Any]] = {}
    for task, score, first in _db().execute("SELECT task, score, first FROM draw_subs ORDER BY id"):
        r = out.setdefault(task, {"tries": 0, "best": 0.0, "first": None})
        r["tries"] += 1
        r["best"] = max(r["best"], float(score or 0))
        if first:
            r["first"] = float(score or 0)
    return out


def _draw_open(n: int) -> bool:
    passed = _draw_passed()
    return all(str(m) in passed for m in S.draw if m < n)


def _draw_summary(n: int, stats: dict[str, dict[str, Any]]) -> dict[str, Any]:
    L = S.draw[n]
    bests = [stats.get(t["id"], {}).get("best") for t in L["tasks"]]
    done = sum(1 for t in L["tasks"] if t["id"] in stats)
    p = _draw_passed().get(str(n))
    status = "passed" if p else "open" if _draw_open(n) else "locked"
    return {"level": n, "title": L["title"], "goal": L["goal"], "tasks": len(L["tasks"]), "done": done,
            "best_avg": round(sum(b or 0 for b in bests) / len(bests), 3) if bests else 0, "status": status,
            "stars": (p or {}).get("stars", 0)}


def _draw_public_task(t: dict[str, Any], stats: dict[str, dict[str, Any]] | None = None) -> dict[str, Any]:
    out = {k: v for k, v in t.items() if k != "key"}
    out["key_n"] = len(t["key"])
    if stats is not None:
        st = stats.get(t["id"], {})
        out["best"], out["tries"], out["first"] = st.get("best"), st.get("tries", 0), st.get("first")
    return out


def _bd_hm(t: int) -> str:
    return dt.datetime.fromtimestamp(t, BD).strftime("%d %b %H:%M")


def _draw_reason(task: dict[str, Any], u: dict[str, Any]) -> tuple[str, str]:
    """Why a mark that matches nothing in the key is wrong: (one short line with the numbers, code). The code lets the
    dashboard say a fixed, pre-recorded sentence in the narrator voice (frontend lib/drawSay.ts WHY_SAY)."""
    bars = task["chart"]["bars"]
    idx = {b[0]: i for i, b in enumerate(bars)}
    k, typ = task.get("k", 3), u["type"]
    hi = typ in _DRAW_HIGH
    price = lambda i: bars[i][2] if hi else bars[i][3]  # noqa: E731
    word = "high" if hi else "low"

    def not_swing(i: int) -> tuple[str, str] | None:
        if i < k:
            return f"The first {k} candles can't be a swing: there are not {k} candles before it to compare.", "first"
        if i > len(bars) - 1 - k:
            return f"Not confirmed yet: a swing needs {k} closed candles after it.", "unconfirmed"
        for j in range(i - k, i):
            if (price(j) >= price(i)) if hi else (price(j) <= price(i)):
                return f"Not a swing {word}: the candle at {_bd_hm(bars[j][0])} before it reaches {price(j):.2f}.", "left"
        for j in range(i + 1, i + k + 1):
            if (price(j) > price(i)) if hi else (price(j) < price(i)):
                return f"Not a swing {word}: the candle at {_bd_hm(bars[j][0])} after it goes to {price(j):.2f}.", "right"
        return None

    i = idx.get(u["t"])
    if i is None:
        return "Not on this chart.", "default"
    if typ in ("asia_high", "asia_low"):
        best = next((x for x in task["key"] if x["type"] == typ), None)
        return ((f"The {_DRAW_NAME[typ]} is the {'highest' if hi else 'lowest'} wick from 05:00 to 13:00 BD: "
                 f"{best['price']:.2f} at {_bd_hm(best['t'])}.") if best else "No Asian session on this chart."), "asia"
    if typ in ("eqh", "eql"):
        j = idx.get(u.get("t2") or -1)
        if j is None:
            return "An equal pair needs two swing points.", "eq_need"
        for x in (i, j):
            r = not_swing(x)
            if r:
                return r
        gap = abs(price(i) - price(j))
        lim = task.get("eq_atr", 0.1) * (task.get("atr") or 0)
        if gap > lim:
            return f"The two wicks are ${gap:.2f} apart; equal means within 0.1 ATR (${lim:.2f} here).", "eq_gap"
        return "Not an untaken pair of swings in a row with nothing beyond in between.", "eq_other"
    r = not_swing(i)
    if r:
        return r
    if typ in ("bsl", "ssl"):
        for j in range(i + 1, len(bars)):
            if (bars[j][2] > price(i)) if hi else (bars[j][3] < price(i)):
                return (f"Already taken: the candle at {_bd_hm(bars[j][0])} traded {'above' if hi else 'below'} "
                        f"{price(i):.2f}."), "taken"
    if typ not in task["tools"]:
        return f"This task does not ask for {_DRAW_NAME[typ]}.", "not_asked"
    return "Not in the answer key for this task.", "default"


def _draw_score(task: dict[str, Any], raw: list[dict[str, Any]]) -> dict[str, Any]:
    times = {b[0] for b in task["chart"]["bars"]}
    bars = {b[0]: b for b in task["chart"]["bars"]}
    user, seen = [], set()
    for u in raw[:80]:
        if not isinstance(u, dict) or u.get("type") not in task["tools"]:
            continue
        try:
            t = int(u.get("t"))
            t2 = int(u["t2"]) if u.get("t2") is not None else None
        except (TypeError, ValueError):
            continue
        if t not in times or (u["type"] in ("eqh", "eql") and (t2 not in times or t2 == t)):
            continue
        if u["type"] in ("eqh", "eql") and t2 < t:
            t, t2 = t2, t
        sig = (u["type"], t, t2 if u["type"] in ("eqh", "eql") else None)
        if sig in seen:
            continue
        seen.add(sig)
        row = {"type": u["type"], "t": t, "price": bars[t][2] if u["type"] in _DRAW_HIGH else bars[t][3]}
        if u["type"] in ("eqh", "eql"):
            row["t2"] = t2
        user.append(row)
    used: set[int] = set()
    items, earned = [], 0.0
    for k in task["key"]:
        g = _DRAW_GROUP[k["type"]]
        ok1 = {k["t"], *k.get("alts", [])}
        best: tuple[int, float] | None = None
        for ui, u in enumerate(user):
            if ui in used or _DRAW_GROUP[u["type"]] != g:
                continue
            if g in ("eqh", "eql"):
                ok2 = {k["t2"], *k.get("alts2", [])}
                a, b = u["t"], u["t2"]
                c = 1.0 if (a in ok1 and b in ok2) or (a in ok2 and b in ok1) else \
                    0.5 if {a, b} & (ok1 | ok2) else 0.0
            else:
                if u["t"] not in ok1:
                    continue
                c = 1.0 if u["type"] == k["type"] or u["type"] in k.get("ok", []) else 0.5
            if c and (best is None or c > best[1]):
                best = (ui, c)
        row = {k2: v for k2, v in k.items() if k2 not in ("alts", "alts2")}
        if best:
            used.add(best[0])
            earned += best[1]
            row["status"] = "hit" if best[1] == 1.0 else "half"
            row["you"] = user[best[0]]["type"]
            if best[1] < 1.0 and g in ("eqh", "eql"):
                row["note"] = "One swing of your pair is right, the other is not."
            elif best[1] < 1.0:
                row["note"] = f"Right place, but you used {_DRAW_NAME[user[best[0]]['type']]}."
        else:
            row["status"] = "missed"
        items.append(row)
    wrong = []
    for ui, u in enumerate(user):
        if ui not in used:
            why, code = _draw_reason(task, u)
            wrong.append({**u, "status": "wrong", "why": why, "code": code})
    total = len(task["key"])
    score = max(0.0, earned - 0.5 * len(wrong)) / total if total else 0.0
    return {"score": round(min(1.0, score), 3), "earned": earned, "total": total, "items": items, "wrong": wrong,
            "drawn": user}


class DrawPush(BaseModel):
    levels: list[dict[str, Any]]


class DrawSubmit(BaseModel):
    items: list[dict[str, Any]]


@router.post("/draw")
def push_draw(req: DrawPush, request: Request) -> dict[str, Any]:
    _need_key(request)
    stored, errors = 0, []
    with _LOCK:
        db = _db()
        for L in req.levels[:20]:
            try:
                c = _clean_draw_level(L)
            except (ValueError, KeyError, TypeError) as e:
                errors.append(f"level {L.get('level')}: {e}")
                continue
            db.execute("INSERT OR REPLACE INTO draw_levels(n, data, updated) VALUES(?,?,?)",
                       (c["level"], json.dumps(c, ensure_ascii=False), _iso(_now())))
            S.draw[c["level"]] = c
            stored += 1
    return {"stored": stored, "errors": errors, "levels": sorted(S.draw)}


@router.post("/draw/{n}/delete")
def delete_draw(n: int, request: Request) -> dict[str, Any]:
    _need_key(request)
    with _LOCK:
        _db().execute("DELETE FROM draw_levels WHERE n=?", (n,))
        S.draw.pop(n, None)
    return {"ok": True, "levels": sorted(S.draw)}


@router.get("/draw")
def draw_list() -> dict[str, Any]:
    with _LOCK:
        _db()
        stats = _draw_stats()
        return {"levels": [_draw_summary(n, stats) for n in sorted(S.draw)], "pass_pct": DRAW_PASS, "player": _player()}


@router.get("/draw/{n}")
def draw_level(n: int) -> dict[str, Any]:
    with _LOCK:
        _db()
        L = S.draw.get(n)
        if not L:
            raise HTTPException(status_code=404, detail="no such drawing level")
        if not _draw_open(n):
            raise HTTPException(status_code=423, detail=f"pass drawing level {n - 1} first")
        stats = _draw_stats()
        out = {k: v for k, v in L.items() if k not in ("tasks",)}
        out["tasks"] = [_draw_public_task(t, stats) for t in L["tasks"]]
        out["summary"] = _draw_summary(n, stats)
        out["levels"] = sorted(S.draw)
        out["pass_pct"] = DRAW_PASS
        return out


@router.post("/draw/{n}/{tid}/submit")
def draw_submit(n: int, tid: str, req: DrawSubmit) -> dict[str, Any]:
    if len(json.dumps(req.items)) > 20_000:
        raise HTTPException(status_code=413, detail="too many marks")
    with _LOCK:
        db = _db()
        L = S.draw.get(n)
        if not L:
            raise HTTPException(status_code=404, detail="no such drawing level")
        if not _draw_open(n):
            raise HTTPException(status_code=423, detail=f"pass drawing level {n - 1} first")
        task = next((t for t in L["tasks"] if t["id"] == tid), None)
        if not task:
            raise HTTPException(status_code=404, detail="no such task")
        res = _draw_score(task, req.items)
        if not res["drawn"]:
            raise HTTPException(status_code=400, detail="draw something first")
        stats = _draw_stats()
        first = tid not in stats
        now = _now()
        day = now.astimezone(BD).date().isoformat()
        xp = int(round(5 + 25 * res["score"])) if first else 0
        db.execute("INSERT INTO draw_subs(level, task, at, day, score, first, xp, items, result) VALUES(?,?,?,?,?,?,?,?,?)",
                   (n, tid, _iso(now), day, res["score"], int(first), xp, json.dumps(res["drawn"]),
                    json.dumps({"earned": res["earned"], "total": res["total"], "wrong": len(res["wrong"])})))
        S.days[day] = S.days.get(day, 0) + 1
        if xp:
            db.execute("INSERT INTO bonuses(kind, lesson, xp, at, day) VALUES('draw_task', ?, ?, ?, ?)",
                       (_DRAW_BONUS + n, xp, _iso(now), day))
            S.bonus_xp += xp
        stats = _draw_stats()
        summ = _draw_summary(n, stats)
        award = None
        if summ["done"] == summ["tasks"] and summ["best_avg"] >= DRAW_PASS:
            stars = 3 if summ["best_avg"] >= 0.9 else 2 if summ["best_avg"] >= 0.8 else 1
            passed = dict(_draw_passed())
            old = passed.get(str(n))
            if not old:
                bonus = 40 + 20 * (stars - 1)
                passed[str(n)] = {"at": _iso(now), "stars": stars, "avg": summ["best_avg"], "bonus": bonus}
                db.execute("INSERT INTO bonuses(kind, lesson, xp, at, day) VALUES('draw_level', ?, ?, ?, ?)",
                           (_DRAW_BONUS + n, bonus, _iso(now), day))
                S.bonus_xp += bonus
                award = {"level": n, "stars": stars, "bonus_xp": bonus,
                         "next_level": next((m for m in sorted(S.draw) if m > n), None)}
            elif stars > int(old.get("stars", 0)):
                passed[str(n)] = {**old, "stars": stars, "avg": summ["best_avg"]}
            _kv_set("draw_passed", passed)
            summ = _draw_summary(n, stats)
        st = stats.get(tid, {})
        return {**{k: v for k, v in res.items() if k != "drawn"}, "pct": round(100 * res["score"]), "xp": xp,
                "first_try": first, "best": st.get("best"), "tries": st.get("tries"), "level": summ,
                "passed_now": award, "player": _player()}

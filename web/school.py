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
    S.kv = {r[0]: json.loads(r[1]) for r in db.execute("SELECT k, v FROM kv")}
    S.agg, S.days = {}, {}
    S.xp = S.answered = S.correct = S.combo = S.best = 0
    for qid, correct, xp, at, day in db.execute("SELECT qid, correct, xp, at, day FROM answers ORDER BY n"):
        _agg_add(qid, bool(correct), int(xp or 0), at, day)
    S.bonus_xp = int(db.execute("SELECT COALESCE(SUM(xp), 0) FROM bonuses").fetchone()[0])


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
    passed = [int(k) for k in _passed()]
    return max(int(S.kv.get("unlock_upto", 1) or 1), (max(passed) + 1) if passed else 1)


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


def _allowed(q: dict[str, Any], upto: int) -> bool:
    """Practice only draws from unlocked lessons; video packs and general questions are always open."""
    if q.get("retired"):
        return False
    if str(q.get("pack") or "").startswith("video"):
        return True
    return not q.get("lesson") or int(q["lesson"]) <= upto


def _counts(lesson: int = 0) -> dict[str, int]:
    upto = _unlocked_upto()
    qs = [q for q in S.q.values() if _allowed(q, upto) and (not lesson or q.get("lesson") == lesson)]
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
    return out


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
    }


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
                passed = {k: v for k, v in _passed().items() if k != str(n)}
            else:
                removed = db.execute("DELETE FROM answers").rowcount
                db.execute("DELETE FROM bonuses")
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
        upto = _unlocked_upto()
        lessons: dict[int, dict[str, Any]] = {}
        for q in S.q.values():
            if not _allowed(q, upto) or str(q.get("pack") or "").startswith("video"):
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
                         "current_title": (S.lessons.get(current) or {}).get("title") if current else None}}


@router.get("/path")
def path() -> dict[str, Any]:
    """The lesson map: stages -> lessons with locked / open / passed, stars and check progress."""
    with _LOCK:
        _db()
        upto = _unlocked_upto()
        stages: dict[int, dict[str, Any]] = {}
        current = None
        for n in sorted(S.lessons):
            L = S.lessons[n]
            st = stages.setdefault(L["stage"], {"stage": L["stage"], "title": L["stage_title"], "about": L["stage_about"],
                                                "lessons": [], "passed": 0})
            pr = _lesson_progress(n)
            status = "passed" if pr["passed"] else "open" if n <= upto else "locked"
            if status == "open" and current is None:
                current = n
            st["passed"] += pr["passed"]
            st["lessons"].append({"lesson": n, "title": L["title"], "difficulty": L["difficulty"], "minutes": L["minutes"],
                                  "goal": L["goal"], "status": status, "stars": pr["stars"], "total": pr["total"],
                                  "answered": pr["answered"], "correct": pr["correct"], "pct": pr["pct"]})
        return {"stages": [stages[k] for k in sorted(stages)], "unlocked_upto": upto, "current": current,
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
        status = "passed" if pr["passed"] else "open" if n <= upto else "locked"
        head = {k: L[k] for k in ("lesson", "stage", "stage_title", "title", "difficulty", "minutes", "goal")}
        if status == "locked":
            return {**head, "status": status, "progress": pr, "unlocked_upto": upto,
                    "message": f"Pass lesson {upto} first. Every lesson opens the next one."}
        return {**L, "status": status, "progress": pr, "unlocked_upto": upto,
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
                                     "kind": "video" if p.startswith("video") else "lesson", "lesson": q.get("lesson"),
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
        upto = _unlocked_upto()
        if check and lesson:
            if lesson > upto:
                raise HTTPException(status_code=423, detail="lesson is locked")
            ids = [i for i in _lesson_check_ids(lesson) if i not in skip]
            todo = [i for i in ids if i not in S.agg] + [i for i in ids if i in S.agg and not S.agg[i]["last_correct"]]
            return {"questions": [_public(S.q[i]) for i in todo[:n]], "counts": _counts(lesson), "mode": "check",
                    "practice": False, "progress": _lesson_progress(lesson)}
        now = _now()
        qs = [q for q in S.q.values() if _allowed(q, upto) and q["id"] not in skip
              and (not lesson or q.get("lesson") == lesson) and (not pack or q.get("pack") == pack)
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


@router.post("/answer")
def answer(req: Answer) -> dict[str, Any]:
    with _LOCK:
        db = _db()
        q = S.q.get(req.id)
        if not q or q.get("retired"):
            raise HTTPException(status_code=404, detail="no such question")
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


@router.get("/photo/{name}")
def photo(name: str):
    if not _PHOTO_RE.match(name):
        raise HTTPException(status_code=400, detail="bad name")
    f = PHOTO_DIR / name
    if not f.exists():
        raise HTTPException(status_code=404, detail="no such photo")
    return FileResponse(str(f), media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})

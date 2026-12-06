"""SEAN SCHOOL quiz bot (the little SEAN bot on the dashboard).

The SEAN SCHOOL teacher (a Claude session on the PC, folder Desktop/SEAN-SCHOOL) writes multiple-choice questions,
some with real chart photos, and pushes them here. The dashboard page /school serves them one at a time as a game
(XP, levels, combo and day streaks) and the floating bot button shows how many are waiting. Answers given in the
lesson chat are recorded here too (source "chat"), so both count toward one score. The teacher pulls the answer log
back to find weak spots.

Writes of questions / photos and reading the full answer log need the school key (env SCHOOL_KEY, header
X-School-Key). Playing (next question, answering, state) is public like the rest of the dashboard.
State lives in state_school.json (kept in memory, written atomically) and photos in school_photos/.
"""
from __future__ import annotations

import base64
import datetime as dt
import hmac
import json
import os
import random
import re
import threading
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel

ROOT = Path(__file__).resolve().parent.parent
STATE_FILE = ROOT / "state_school.json"
PHOTO_DIR = ROOT / "school_photos"
MAX_QUESTIONS = 5000
MAX_ANSWERS = 20000
REVIEW_AFTER = dt.timedelta(minutes=10)   # a wrong answer comes back after this long
BD = dt.timezone(dt.timedelta(hours=6))   # the player's day is a Dhaka day

router = APIRouter(prefix="/api/school", tags=["school"])
_LOCK = threading.Lock()
_STATE: dict[str, Any] | None = None

XP_BASE = {"easy": 10, "medium": 20, "hard": 35}
TITLES = ["Candle Rookie", "Wick Watcher", "Swing Spotter", "Trend Tracker", "Structure Scout", "Liquidity Hunter",
          "Sweep Sniper", "Gap Filler", "Block Builder", "Flow Reader", "Heatmap Hawk", "Smart Money Sensei"]
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_PHOTO_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}\.png$")


# ---------------------------------------------------------------- storage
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


def _state() -> dict[str, Any]:
    global _STATE
    if _STATE is None:
        try:
            _STATE = json.loads(STATE_FILE.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            _STATE = {}
        _STATE.setdefault("questions", {})
        _STATE.setdefault("answers", [])
        _STATE.setdefault("seq", 0)
    return _STATE


def _save() -> None:
    tmp = STATE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(_state(), ensure_ascii=False), encoding="utf-8")
    tmp.replace(STATE_FILE)


def _need_key(request: Request) -> None:
    key = os.getenv("SCHOOL_KEY", "").strip()
    given = (request.headers.get("x-school-key") or "").strip()
    if not key or not hmac.compare_digest(given.encode(), key.encode()):
        raise HTTPException(status_code=403, detail="bad school key")


# ---------------------------------------------------------------- game maths
def _level(xp: int) -> dict[str, Any]:
    """level L -> L+1 costs 100 + 50*(L-1) XP."""
    lvl, need, start = 1, 100, 0
    while xp >= start + need:
        start += need
        lvl += 1
        need = 100 + 50 * (lvl - 1)
    title = TITLES[min(lvl, len(TITLES)) - 1] if lvl <= len(TITLES) else "SEAN Legend"
    nxt = TITLES[lvl] if lvl < len(TITLES) else "SEAN Legend"
    return {"level": lvl, "title": title, "next_title": nxt, "level_xp": xp - start, "level_need": need}


def _player(st: dict[str, Any]) -> dict[str, Any]:
    ans = st["answers"]
    xp = int(sum(a.get("xp", 0) for a in ans))
    combo = 0
    for a in reversed(ans):
        if not a.get("correct"):
            break
        combo += 1
    best = run = 0
    for a in ans:
        run = run + 1 if a.get("correct") else 0
        best = max(best, run)
    days = {a.get("day") for a in ans}
    today = _now().astimezone(BD).date()
    d = today if today.isoformat() in days else today - dt.timedelta(days=1)
    streak = 0
    while d.isoformat() in days:
        streak += 1
        d -= dt.timedelta(days=1)
    correct = sum(1 for a in ans if a.get("correct"))
    p = {"xp": xp, "combo": combo, "best_combo": best, "day_streak": streak, "answered": len(ans), "correct": correct,
         "accuracy": round(correct / len(ans), 3) if ans else None,
         "today": sum(1 for a in ans if a.get("day") == today.isoformat())}
    p.update(_level(xp))
    return p


def _last_answers(st: dict[str, Any]) -> dict[str, dict[str, Any]]:
    last: dict[str, dict[str, Any]] = {}
    for a in st["answers"]:
        last[a["id"]] = a
    return last


def _counts(st: dict[str, Any], lesson: int = 0) -> dict[str, int]:
    last = _last_answers(st)
    qs = [q for q in st["questions"].values() if not q.get("retired") and (not lesson or q["lesson"] == lesson)]
    return {"total": len(qs), "new": sum(1 for q in qs if q["id"] not in last),
            "review": sum(1 for q in qs if q["id"] in last and not last[q["id"]].get("correct"))}


def _public(q: dict[str, Any], last: dict[str, dict[str, Any]]) -> dict[str, Any]:
    out = {k: q.get(k) for k in ("id", "lesson", "topic", "level", "question", "options", "hint", "photo", "tags")}
    prev = last.get(q["id"])
    out["seen"] = prev is not None
    out["was_wrong"] = bool(prev and not prev.get("correct"))
    return out


# ---------------------------------------------------------------- API models
class Questions(BaseModel):
    questions: list[dict[str, Any]]


class Photo(BaseModel):
    name: str
    png_b64: str


class Answer(BaseModel):
    id: str
    choice: int
    source: str = "dashboard"
    ms: int | None = None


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
    return {
        "id": qid, "seq": seq, "lesson": int(q.get("lesson") or 0), "topic": str(q.get("topic") or "")[:60],
        "level": level if level in XP_BASE else "medium", "question": text[:1500], "options": opts, "answer": ans,
        "explain": str(q.get("explain") or "")[:2500], "hint": str(q.get("hint") or "")[:300] or None,
        "photo": photos["photo"], "answer_photo": photos["answer_photo"],
        "tags": [str(t)[:30] for t in (q.get("tags") or [])][:8],
        "created_utc": str(q.get("created_utc") or _iso(_now())), "retired": bool(q.get("retired", False)),
    }


# ---------------------------------------------------------------- endpoints: teacher (keyed)
@router.post("/questions")
def push_questions(req: Questions, request: Request) -> dict[str, Any]:
    """Add or update questions (same id = update; answers already given stay)."""
    _need_key(request)
    stored, errors = 0, []
    with _LOCK:
        st = _state()
        for q in req.questions[:300]:
            try:
                old = st["questions"].get(str(q.get("id") or ""))
                seq = old["seq"] if old else st["seq"] + 1
                clean = _clean(q, seq)
            except ValueError as exc:
                errors.append(str(exc))
                continue
            if not old:
                st["seq"] = seq
            st["questions"][clean["id"]] = clean
            stored += 1
        if len(st["questions"]) > MAX_QUESTIONS:
            for qid in sorted(st["questions"], key=lambda k: st["questions"][k]["seq"])[: len(st["questions"]) - MAX_QUESTIONS]:
                st["questions"].pop(qid, None)
        if stored:
            _save()
        return {"ok": not errors, "stored": stored, "errors": errors[:20], "counts": _counts(st)}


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
    tmp = PHOTO_DIR / (req.name + ".tmp")
    tmp.write_bytes(data)
    tmp.replace(PHOTO_DIR / req.name)
    return {"ok": True, "url": f"/api/school/photo/{req.name}", "bytes": len(data)}


@router.post("/questions/{qid}/retire")
def retire_question(qid: str, request: Request) -> dict[str, Any]:
    _need_key(request)
    with _LOCK:
        st = _state()
        q = st["questions"].get(qid)
        if not q:
            raise HTTPException(status_code=404, detail="no such question")
        q["retired"] = True
        _save()
    return {"ok": True}


@router.post("/questions/{qid}/purge")
def purge_question(qid: str, request: Request) -> dict[str, Any]:
    """Delete a question AND its answers (and their XP) for good: for test questions or a broken question."""
    _need_key(request)
    with _LOCK:
        st = _state()
        existed = st["questions"].pop(qid, None) is not None
        before = len(st["answers"])
        st["answers"] = [a for a in st["answers"] if a["id"] != qid]
        removed = before - len(st["answers"])
        if existed or removed:
            _save()
    return {"ok": True, "question_removed": existed, "answers_removed": removed}


@router.get("/answers")
def answer_log(request: Request, since: str | None = None, limit: int = 500) -> dict[str, Any]:
    """Full answer log with the question, for the teacher to update weak spots."""
    _need_key(request)
    st = _state()
    after = _parse(since) if since else None
    rows = []
    for a in st["answers"]:
        if after and _parse(a["at"]) <= after:
            continue
        q = st["questions"].get(a["id"]) or {}
        rows.append({**a, "question": q.get("question"), "options": q.get("options"), "answer": q.get("answer"),
                     "explain": q.get("explain"), "photo": q.get("photo")})
    return {"answers": rows[-max(1, min(limit, 5000)):], "player": _player(st), "counts": _counts(st)}


# ---------------------------------------------------------------- endpoints: player (public)
@router.get("/state")
def school_state() -> dict[str, Any]:
    st = _state()
    last = _last_answers(st)
    lessons: dict[int, dict[str, Any]] = {}
    for q in st["questions"].values():
        if q.get("retired"):
            continue
        row = lessons.setdefault(q["lesson"], {"lesson": q["lesson"], "topic": q["topic"], "total": 0, "answered": 0, "correct": 0})
        row["total"] += 1
        if q["id"] in last:
            row["answered"] += 1
            row["correct"] += 1 if last[q["id"]].get("correct") else 0
    recent = []
    for a in reversed(st["answers"][-15:]):
        q = st["questions"].get(a["id"]) or {}
        recent.append({"id": a["id"], "at": a["at"], "correct": a["correct"], "choice": a["choice"], "xp": a.get("xp", 0),
                       "source": a.get("source"), "question": q.get("question"), "lesson": q.get("lesson"),
                       "topic": q.get("topic"), "options": q.get("options"), "answer": q.get("answer")})
    return {"player": _player(st), "counts": _counts(st), "lessons": sorted(lessons.values(), key=lambda r: r["lesson"]),
            "recent": recent, "server_time": _iso(_now())}


@router.get("/next")
def next_questions(mode: str = "smart", lesson: int = 0, n: int = 1, exclude: str = "") -> dict[str, Any]:
    """mode: smart (due mistakes mixed into new ones), new, review (last try was wrong), random."""
    st = _state()
    last = _last_answers(st)
    skip = {x for x in exclude.split(",") if x}
    now = _now()
    qs = [q for q in st["questions"].values()
          if not q.get("retired") and (not lesson or q["lesson"] == lesson) and q["id"] not in skip]
    new = sorted((q for q in qs if q["id"] not in last), key=lambda q: q["seq"])
    wrong = sorted((q for q in qs if q["id"] in last and not last[q["id"]].get("correct")),
                   key=lambda q: last[q["id"]]["at"])
    due = [q for q in wrong if now - _parse(last[q["id"]]["at"]) >= REVIEW_AFTER]
    n = max(1, min(n, 20))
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
        pool = wrong + random.sample([q for q in qs if q not in wrong], len(qs) - len(wrong))
    return {"questions": [_public(q, last) for q in pool[:n]], "counts": _counts(st, lesson), "mode": mode,
            "practice": practice}


@router.post("/answer")
def answer(req: Answer) -> dict[str, Any]:
    with _LOCK:
        st = _state()
        q = st["questions"].get(req.id)
        if not q or q.get("retired"):
            raise HTTPException(status_code=404, detail="no such question")
        if not 0 <= req.choice < len(q["options"]):
            raise HTTPException(status_code=400, detail="choice out of range")
        now = _now()
        prev = [a for a in st["answers"] if a["id"] == req.id]
        if prev and now - _parse(prev[-1]["at"]) < dt.timedelta(seconds=3):
            a = prev[-1]                                   # double click: same result, no extra XP
        else:
            before = _player(st)
            correct = req.choice == q["answer"]
            repeat = bool(prev)
            xp = 1
            if correct:
                xp = XP_BASE.get(q["level"], 20) + (5 if q.get("photo") else 0) + min(20, 2 * before["combo"])
                if repeat:
                    xp = max(3, xp // 2)
            a = {"id": req.id, "choice": req.choice, "correct": correct, "xp": xp, "repeat": repeat,
                 "at": _iso(now), "day": now.astimezone(BD).date().isoformat(),
                 "source": "chat" if req.source == "chat" else "dashboard",
                 "ms": req.ms if isinstance(req.ms, int) and 0 <= req.ms < 3_600_000 else None,
                 "lesson": q["lesson"], "topic": q["topic"], "level": q["level"]}
            st["answers"].append(a)
            if len(st["answers"]) > MAX_ANSWERS:
                del st["answers"][: len(st["answers"]) - MAX_ANSWERS]
            _save()
            a["_level_before"] = before["level"]
        player = _player(st)
        leveled = player["level"] > a.pop("_level_before", player["level"])
        return {"correct": a["correct"], "answer": q["answer"], "explain": q.get("explain") or "",
                "answer_photo": q.get("answer_photo"), "xp": a["xp"], "repeat": a.get("repeat", False),
                "leveled_up": leveled, "player": player, "counts": _counts(st)}


@router.get("/photo/{name}")
def photo(name: str):
    if not _PHOTO_RE.match(name):
        raise HTTPException(status_code=400, detail="bad name")
    f = PHOTO_DIR / name
    if not f.exists():
        raise HTTPException(status_code=404, detail="no such photo")
    return FileResponse(str(f), media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})

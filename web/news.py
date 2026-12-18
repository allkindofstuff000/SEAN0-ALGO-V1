"""NEWS page backend: economic-calendar countdowns for gold + live gold headlines (page /news).

Three free, public, real-data feeds, each fetched by the SERVER only and cached, so any number of dashboard
viewers costs the sources almost nothing:

* Schedule  - Forex Factory's public weekly feed (nfs.faireconomy.media): every event of the week for the 9 major
              currencies with its time, impact (High / Medium / Low / Holiday), forecast and previous. The feed is
              rate limited, so it is read at most every 15 min and the last good copy is kept on disk.
* Actuals   - Nasdaq's economic calendar (api.nasdaq.com): the released numbers. Its "gmt" column is New York time
              and `date=D` answers with the events of D-1, so the query offset is detected by matching rows to the
              Forex Factory events of that day. Read every 10 min, every 30 s around a release.
              Days after the Forex Factory week (the weekend view of next week) come from Nasdaq alone, impact by
              keyword.
* Headlines - Google News RSS searches (titles + source + link only).

Public, read-only:  GET /api/news/calendar   GET /api/news/headlines?topic=gold|macro
"""
from __future__ import annotations

import datetime as dt
import email.utils
import hashlib
import html
import json
import logging
import re
import shutil
import subprocess
import threading
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable
from urllib.parse import quote_plus
from zoneinfo import ZoneInfo

import requests
from fastapi import APIRouter, HTTPException

LOGGER = logging.getLogger("news")
router = APIRouter(prefix="/api/news", tags=["news"])

BASE_DIR = Path(__file__).resolve().parent.parent
FF_STATE = BASE_DIR / "state_news_ff.json"
NY = ZoneInfo("America/New_York")
UTC = dt.timezone.utc
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"

FF_URLS = {
    "this": "https://nfs.faireconomy.media/ff_calendar_thisweek.json",
    "next": "https://nfs.faireconomy.media/ff_calendar_nextweek.json",
}
NQ_URL = "https://api.nasdaq.com/api/calendar/economicevents?date={d}"
GN_URL = "https://news.google.com/rss/search?q={q}&hl=en-US&gl=US&ceid=US:en"
GN_TOPICS = {
    "gold": '(gold OR XAUUSD OR bullion) (price OR prices OR futures OR rally OR falls) when:2d',
    "macro": '("Federal Reserve" OR Powell OR FOMC OR "US inflation" OR "Treasury yields" OR "US dollar") when:1d',
}

FF_TTL = 15 * 60          # Forex Factory asks for few requests
FF_NEXT_TTL = 60 * 60
NQ_TTL = 10 * 60
NQ_HOT_TTL = 30           # around a release
GN_TTL = 120
EXTEND_DAYS = 8           # show this many days ahead in total (Nasdaq fills the days after the FF week)

COUNTRY = {               # Forex Factory currency -> Nasdaq country names
    "USD": {"United States"}, "EUR": {"Euro Zone", "Germany", "France", "Italy", "Spain"},
    "GBP": {"United Kingdom"}, "JPY": {"Japan"}, "CAD": {"Canada"}, "AUD": {"Australia"},
    "NZD": {"New Zealand"}, "CHF": {"Switzerland"}, "CNY": {"China"},
}

_S = requests.Session()
_S.headers.update({"User-Agent": UA, "Accept-Language": "en-US,en;q=0.9"})


# ── tiny single-flight TTL cache (stale-while-revalidate) ────────────────────────────────────────────────────
_TL = threading.local()       # .bg = True inside a background refresh: nested lookups fetch fresh data there


class _Cache:
    """Viewers never wait on a source once a key has data: an expired entry is served at once and refreshed by ONE
    background thread. Only a cold key (no data yet) blocks, single-flight. Lookups made inside a background refresh
    (e.g. the calendar pulling Nasdaq actuals) block as before, so the refreshed value is built from fresh parts."""

    def __init__(self) -> None:
        self.data: dict[str, tuple[float, Any]] = {}       # key -> (fetched_at, value)
        self.fail: dict[str, float] = {}                    # key -> last failure time
        self.locks: dict[str, threading.Lock] = {}
        self.busy: set[str] = set()                         # keys with a background refresh running
        self.guard = threading.Lock()

    def _fetch(self, key: str, fn: Callable[[], Any]) -> Any:
        try:
            val = fn()
        except Exception as exc:  # noqa: BLE001
            self.fail[key] = time.time()
            LOGGER.warning("[NEWS] %s failed: %s", key, exc)
            raise
        self.data[key] = (time.time(), val)
        return val

    def _refresh(self, key: str, fn: Callable[[], Any], lock: threading.Lock) -> None:
        _TL.bg = True
        try:
            with lock:
                self._fetch(key, fn)
        except Exception:  # noqa: BLE001
            pass
        finally:
            _TL.bg = False
            with self.guard:
                self.busy.discard(key)

    def get(self, key: str, ttl: float, fn: Callable[[], Any], retry_after: float = 60) -> tuple[Any, float | None]:
        hit = self.data.get(key)
        if hit and time.time() - hit[0] < ttl:
            return hit[1], hit[0]
        with self.guard:
            lock = self.locks.setdefault(key, threading.Lock())
            if hit and not getattr(_TL, "bg", False):          # stale: serve it now, refresh once in the background
                if key not in self.busy and time.time() - self.fail.get(key, 0) >= retry_after:
                    self.busy.add(key)
                    threading.Thread(target=self._refresh, args=(key, fn, lock), name=f"news-{key}",
                                     daemon=True).start()
                return hit[1], hit[0]
        with lock:                                              # cold key, or inside a background refresh
            hit = self.data.get(key)
            if hit and time.time() - hit[0] < ttl:
                return hit[1], hit[0]
            if time.time() - self.fail.get(key, 0) < retry_after:      # back off after a failure, serve stale
                return (hit[1], hit[0]) if hit else (None, None)
            try:
                val = self._fetch(key, fn)
            except Exception:  # noqa: BLE001
                return (hit[1], hit[0]) if hit else (None, None)
            return val, self.data[key][0]


_C = _Cache()


# ── Forex Factory schedule ────────────────────────────────────────────────────────────────────────────────────
def _ff_fetch(which: str) -> list[dict[str, Any]]:
    r = _S.get(FF_URLS[which], timeout=15)
    if r.status_code == 404:
        return []
    r.raise_for_status()
    rows = r.json()
    if not isinstance(rows, list):
        raise ValueError("unexpected feed shape")
    if which == "this" and rows:
        try:
            FF_STATE.write_text(json.dumps({"saved": time.time(), "rows": rows}), encoding="utf-8")
        except OSError:
            pass
    return rows


def _ff(which: str) -> tuple[list[dict[str, Any]], float | None]:
    rows, at = _C.get(f"ff:{which}", FF_TTL if which == "this" else FF_NEXT_TTL, lambda: _ff_fetch(which), 15 * 60)
    if rows is None and which == "this" and FF_STATE.exists():      # first start / feed down: last good copy
        try:
            saved = json.loads(FF_STATE.read_text(encoding="utf-8"))
            return saved.get("rows") or [], saved.get("saved")
        except (OSError, ValueError):
            pass
    return rows or [], at


def _parse_ff(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out = []
    for e in rows:
        try:
            t = dt.datetime.fromisoformat(str(e.get("date"))).astimezone(UTC)
        except ValueError:
            continue
        cur, title = str(e.get("country") or "").upper(), html.unescape(str(e.get("title") or "")).strip()
        impact = str(e.get("impact") or "Low").title()
        out.append({
            "id": hashlib.sha1(f"{cur}|{title}|{t.isoformat()}".encode()).hexdigest()[:12],
            "title": title, "currency": cur, "impact": impact if impact in ("High", "Medium", "Low", "Holiday") else "Low",
            "time_utc": t.isoformat().replace("+00:00", "Z"), "_t": t,
            "all_day": impact.lower() == "holiday",
            "forecast": _clean(e.get("forecast")), "previous": _clean(e.get("previous")), "actual": None,
            "source": "forexfactory",
        })
    return out


# ── Nasdaq actuals ────────────────────────────────────────────────────────────────────────────────────────────
def _clean(v: Any) -> str | None:
    s = html.unescape(str(v or "")).replace("\xa0", " ").strip()
    return s or None


# Nasdaq sits behind Akamai. Since 2026-12-17 it stalls plain HTTP/1.1 clients (python-requests timed out on EVERY
# call, so the page had no actuals) and resets HTTP/2 requests that lack the browser fetch-metadata headers. curl over
# HTTP/2 with those headers answers in ~0.1 s, so the actuals are fetched with curl (requests only if curl is missing).
_NQ_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
                  "Chrome/131.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    "Origin": "https://www.nasdaq.com",
    "Referer": "https://www.nasdaq.com/",
    "sec-fetch-dest": "empty",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-site",
}
_CURL = shutil.which("curl")


def _nq_get(url: str) -> Any:
    if not _CURL:
        r = _S.get(url, timeout=15, headers=_NQ_HEADERS)
        r.raise_for_status()
        return r.json()
    cmd = [_CURL, "-sS", "--http2", "--compressed", "-m", "15", "-w", "\n%{http_code}"]
    for k, v in _NQ_HEADERS.items():
        cmd += ["-H", f"{k}: {v}"]
    p = subprocess.run([*cmd, url], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=25)
    body, _, code = p.stdout.rpartition("\n")
    if p.returncode != 0 or code.strip() != "200":
        raise RuntimeError(f"curl exit {p.returncode}, http {code.strip() or '-'}: {p.stderr.strip()[:160]}")
    return json.loads(body)


def _nq_fetch(qdate: str) -> list[dict[str, Any]]:
    rows = ((_nq_get(NQ_URL.format(d=qdate)) or {}).get("data") or {}).get("rows") or []
    return [x for x in rows if isinstance(x, dict)]


def _nq_rows(qdate: dt.date, hot: bool) -> list[dict[str, Any]]:
    rows, _ = _C.get(f"nq:{qdate.isoformat()}", NQ_HOT_TTL if hot else NQ_TTL, lambda: _nq_fetch(qdate.isoformat()), 45)
    return rows or []


def _nq_parse(rows: list[dict[str, Any]], et_day: dt.date) -> list[dict[str, Any]]:
    out = []
    for r in rows:
        m = re.match(r"^\s*(\d{1,2}):(\d{2})", str(r.get("gmt") or ""))
        if not m:
            continue
        t = dt.datetime.combine(et_day, dt.time(int(m.group(1)), int(m.group(2))), NY).astimezone(UTC)
        out.append({"t": t, "country": str(r.get("country") or "").strip(), "name": html.unescape(str(r.get("eventName") or "")).strip(),
                    "actual": _clean(r.get("actual")), "consensus": _clean(r.get("consensus")), "previous": _clean(r.get("previous"))})
    return out


_SYN = [  # Forex Factory wording -> Nasdaq wording
    (r"\bunemployment claims\b", "initial jobless claims"), (r"\bnon-farm employment change\b", "nonfarm payrolls"),
    (r"\bfederal funds rate\b", "fed interest rate decision"), (r"\b(prelim|advance|final)\b", ""),
    (r"\bism services pmi\b", "ism non-manufacturing pmi"), (r"\bjolts job openings\b", "jolts job openings"),
]
_STOP = {"the", "of", "and", "a", "mm", "yy", "qq", "s", "sa", "nsa", "index", "change", "rate", "m", "y", "q"}


def _toks(name: str) -> set[str]:
    s = name.lower()
    for pat, rep in _SYN:
        s = re.sub(pat, rep, s)
    s = re.sub(r"\b([mqy])/([mqy])\b", " ", s)
    return {w for w in re.findall(r"[a-z0-9]+", s) if w not in _STOP}


def _num_key(v: str | None) -> str | None:
    if not v:
        return None
    s = v.lower().replace(",", "").replace(" ", "")
    return s or None


_OFFSET: dict[dt.date, int] = {}   # ET day -> Nasdaq query-date offset that matched


def _attach_actuals(events: list[dict[str, Any]], now: dt.datetime) -> None:
    """Fill `actual` for released events from Nasdaq (ET day by ET day)."""
    by_day: dict[dt.date, list[dict[str, Any]]] = {}
    for e in events:
        if e["all_day"] or e["currency"] not in COUNTRY or e["_t"] > now + dt.timedelta(minutes=1):
            continue
        if now - e["_t"] > dt.timedelta(hours=40):
            continue
        by_day.setdefault(e["_t"].astimezone(NY).date(), []).append(e)
    for day, evs in by_day.items():
        hot = any(dt.timedelta(minutes=-3) <= now - e["_t"] <= dt.timedelta(minutes=40) for e in evs)
        best: list[tuple[dict[str, Any], dict[str, Any]]] = []
        offs = (_OFFSET.get(day),) if day in _OFFSET else (1, 0)   # observed: date=D answers with D-1
        for off in offs:
            rows = _nq_parse(_nq_rows(day + dt.timedelta(days=off), hot), day)
            pairs = _match(evs, rows)
            if len(pairs) > len(best):
                best = pairs
                if len(pairs) >= 2 or len(evs) < 3:
                    _OFFSET[day] = off
            if pairs:
                break
        for e, r in best:
            if r["actual"]:
                e["actual"] = r["actual"]


def _match(evs: list[dict[str, Any]], rows: list[dict[str, Any]]) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    pairs, used = [], set()
    for e in evs:
        names, et_ = COUNTRY.get(e["currency"], set()), _toks(e["title"])
        if not et_:
            continue
        scored = []
        for i, r in enumerate(rows):
            if i in used or r["country"] not in names or abs((r["t"] - e["_t"]).total_seconds()) > 120:
                continue
            rt = _toks(r["name"])
            jac = len(et_ & rt) / max(1, len(et_ | rt))
            f, c = _num_key(e["forecast"]), _num_key(r["consensus"])
            p, rp = _num_key(e["previous"]), _num_key(r["previous"])
            nums = (0.6 if f and c and f == c else 0) + (0.4 if p and rp and p == rp else 0)
            score = jac + nums
            if jac >= 0.5 or (jac >= 0.25 and nums > 0):
                scored.append((score, i, r))
        if not scored:
            continue
        scored.sort(key=lambda x: -x[0])
        if len(scored) > 1 and scored[0][0] - scored[1][0] < 0.05:   # e.g. CPI m/m vs y/y with no numbers: skip
            continue
        used.add(scored[0][1])
        pairs.append((e, scored[0][2]))
    return pairs


# ── days after the Forex Factory week: Nasdaq only ────────────────────────────────────────────────────────────
_HIGH = re.compile(r"\b(cpi|nonfarm|payrolls|unemployment rate|fed interest rate decision|fomc statement|fomc press|"
                   r"core pce|pce price|gdp|ppi|retail sales|ism manufacturing|ism non-manufacturing|powell)\b", re.I)
_MED = re.compile(r"\b(jobless claims|jolts|adp|durable goods|consumer sentiment|consumer confidence|fomc|fed\b|"
                  r"housing starts|new home sales|existing home sales|industrial production|average hourly earnings|"
                  r"philadelphia fed|empire state|crude oil inventories|trade balance|pmi)\b", re.I)
_NOISE = re.compile(r"\b(cftc|opec crude oil production|bill auction|mortgage|redbook|baker hughes|reserve balances|"
                    r"balance sheet|eia refinery|distillate|heating oil|gasoline production|cushing|wasde)\b", re.I)


def _nasdaq_only(days: list[dt.date]) -> list[dict[str, Any]]:
    out = []
    with ThreadPoolExecutor(max_workers=4) as pool:            # fetch the days side by side
        fetched = list(pool.map(lambda d: (d, _nq_rows(d + dt.timedelta(days=1), False)), days))
    for day, rows in fetched:
        for r in _nq_parse(rows, day):
            if r["country"] != "United States" or _NOISE.search(r["name"]):
                continue
            impact = "High" if _HIGH.search(r["name"]) else "Medium" if _MED.search(r["name"]) else "Low"
            out.append({
                "id": hashlib.sha1(f"NQ|{r['name']}|{r['t'].isoformat()}|{r['consensus']}|{r['previous']}".encode()).hexdigest()[:12],
                "title": r["name"], "currency": "USD", "impact": impact,
                "time_utc": r["t"].isoformat().replace("+00:00", "Z"), "_t": r["t"], "all_day": False,
                "forecast": r["consensus"], "previous": r["previous"], "actual": r["actual"], "source": "nasdaq",
            })
    return out


# ── gold relevance ────────────────────────────────────────────────────────────────────────────────────────────
_FED = re.compile(r"\b(fomc|fed|powell|federal funds|interest rate)\b", re.I)
_CB = re.compile(r"\b(main refinancing|monetary policy|policy rate|official bank rate|cash rate|overnight rate|"
                 r"press conference|interest rate decision)\b", re.I)          # central-bank decisions


def _gold(e: dict[str, Any]) -> int:
    """3 = big gold mover (US high), 2 = gold mover (US medium), 1 = can move gold (Fed talk, US holiday, China, ECB), 0 = minor."""
    if e["currency"] == "USD":
        if e["impact"] == "High":
            return 3
        if e["impact"] == "Medium":
            return 2
        return 1 if (_FED.search(e["title"]) or e["impact"] == "Holiday") else 0
    if e["currency"] == "CNY" and e["impact"] in ("High", "Medium"):
        return 1
    if e["impact"] == "High" and (e["currency"] == "EUR" or _CB.search(e["title"])):   # euro = 57% of the dollar index
        return 1
    return 0


def _calendar() -> dict[str, Any]:
    now = dt.datetime.now(UTC)
    this, at_this = _ff("this")
    nxt, _ = _ff("next")
    events = _parse_ff(this) + _parse_ff(nxt)
    seen, uniq = set(), []
    for e in sorted(events, key=lambda x: x["_t"]):
        if e["id"] not in seen:
            seen.add(e["id"])
            uniq.append(e)
    events = uniq
    ff_last = max((e["_t"] for e in events), default=now - dt.timedelta(days=1)).astimezone(NY).date()
    today_ny = now.astimezone(NY).date()
    extra_days = [today_ny + dt.timedelta(days=i) for i in range(EXTEND_DAYS) if today_ny + dt.timedelta(days=i) > ff_last]
    if extra_days:
        events += _nasdaq_only(extra_days)
    try:
        _attach_actuals(events, now)
    except Exception as exc:  # noqa: BLE001 - actuals are a bonus, never break the page
        LOGGER.warning("[NEWS] actuals failed: %s", exc)
    lo, hi = now - dt.timedelta(days=2), now + dt.timedelta(days=EXTEND_DAYS + 1)
    out = []
    for e in sorted(events, key=lambda x: (x["_t"], -_gold(x))):
        if lo <= e["_t"] <= hi:
            e = dict(e)
            e["gold"] = _gold(e)
            e.pop("_t", None)
            out.append(e)
    return {
        "now_utc": now.isoformat().replace("+00:00", "Z"),
        "calendar_updated_utc": dt.datetime.fromtimestamp(at_this, UTC).isoformat().replace("+00:00", "Z") if at_this else None,
        "nasdaq_days": [d.isoformat() for d in extra_days],
        "sources": {"schedule": "Forex Factory", "actuals": "Nasdaq", "headlines": "Google News"},
        "events": out,
    }


@router.get("/calendar")
def news_calendar() -> dict[str, Any]:
    data, _ = _C.get("calendar", 10, _calendar, 10)
    if data is None:
        raise HTTPException(503, "news calendar unavailable, try again in a minute")
    return data


# ── headlines ─────────────────────────────────────────────────────────────────────────────────────────────────
def _gn_fetch(topic: str) -> list[dict[str, Any]]:
    r = _S.get(GN_URL.format(q=quote_plus(GN_TOPICS[topic])), timeout=15)
    r.raise_for_status()
    root = ET.fromstring(r.content)
    items, seen = [], set()
    for it in root.iter("item"):
        title = html.unescape((it.findtext("title") or "").strip())
        src_el = it.find("source")
        source = (src_el.text or "").strip() if src_el is not None and src_el.text else ""
        if source and title.endswith(" - " + source):
            title = title[: -len(source) - 3].rstrip()
        key = re.sub(r"[^a-z0-9]", "", title.lower())[:80]
        if not title or key in seen:
            continue
        seen.add(key)
        try:
            pub = email.utils.parsedate_to_datetime(it.findtext("pubDate") or "").astimezone(UTC)
        except (TypeError, ValueError):
            continue
        link = (it.findtext("link") or "").strip()
        if not link.startswith("https://"):
            continue
        items.append({"title": title, "source": source, "link": link, "time_utc": pub.isoformat().replace("+00:00", "Z"), "_t": pub})
    items.sort(key=lambda x: x["_t"], reverse=True)
    for x in items:
        x.pop("_t", None)
    return items[:40]


@router.get("/headlines")
def news_headlines(topic: str = "gold") -> dict[str, Any]:
    if topic not in GN_TOPICS:
        raise HTTPException(404, "unknown topic")
    items, at = _C.get(f"gn:{topic}", GN_TTL, lambda: _gn_fetch(topic), 60)
    if items is None:
        raise HTTPException(503, "headlines unavailable, try again in a minute")
    return {"topic": topic, "updated_utc": dt.datetime.fromtimestamp(at or time.time(), UTC).isoformat().replace("+00:00", "Z"),
            "source": "Google News", "items": items}


def _warm() -> None:
    """Fill the caches at start-up, then keep them fresh every minute so no viewer waits for the feeds."""
    time.sleep(5)
    while True:
        for fn in (lambda: news_calendar(), lambda: news_headlines("gold"), lambda: news_headlines("macro")):
            try:
                fn()
            except Exception:  # noqa: BLE001
                pass
        time.sleep(60)


threading.Thread(target=_warm, name="news-warm", daemon=True).start()

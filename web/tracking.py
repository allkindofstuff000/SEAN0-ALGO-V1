"""TRADE TRACKING: a journal of every MT5 account, synced by a small read-only EA (dashboard page /trade-tracking).

Copied from the owner's Replit mock-up (2026-12-14). Each MT5 account is added on the page and gets a sync key
(shown once, only its SHA-256 is stored). The EA `SeanAlgoTracker.mq5` (frontend/public, never places orders) posts the
account's balance, open positions and closed deals to POST /api/tracking/sync with header X-Sync-Key.

Storage: SQLite `tracking.db` next to the app (WAL). One row per closing deal (a partial close is its own trade) and
per balance deal (deposit / withdrawal), upserted on (account, ticket), so the EA can resend safely.

Access:
- every page endpoint needs the dashboard login (the same session cookie nginx checks on the domain), so the open
  :8080 API can never show balances or trades;
- /api/tracking/sync is open in nginx (an EA has no cookie) and checks the sync key instead; 20 wrong keys per IP in
  15 minutes -> 429.
"""

import datetime as dt
import hashlib
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from web.auth import _session_user

ROOT = Path(__file__).resolve().parent.parent
DB_FILE = Path(os.getenv("TRACKING_DB") or (ROOT / "tracking.db"))
EA_FILE = Path(__file__).resolve().parent / "static" / "SeanAlgoTracker.mq5"
ONLINE_S = 180            # the EA syncs every 60 s; 3 missed syncs = offline
MAX_ACCOUNTS = 50
MAX_DEALS = 5000          # per sync request (the EA sends batches of 1000)
MAX_POSITIONS = 500

router = APIRouter(prefix="/api/tracking", tags=["tracking"])
_LOCK = threading.RLock()
_DB: sqlite3.Connection | None = None
_FAILS: dict[str, list[float]] = {}
_TICKET_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,40}$")


def _db() -> sqlite3.Connection:
    global _DB
    if _DB is None:
        db = sqlite3.connect(str(DB_FILE), check_same_thread=False, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA synchronous=NORMAL")
        db.executescript("""
            CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, broker TEXT,
                login TEXT NOT NULL, server TEXT NOT NULL, currency TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
                balance REAL, equity REAL, created_at TEXT NOT NULL, last_sync_at TEXT, positions TEXT,
                ea_info TEXT);
            CREATE TABLE IF NOT EXISTS deals(account_id INTEGER NOT NULL, ticket TEXT NOT NULL, kind TEXT NOT NULL,
                symbol TEXT, side TEXT, lots REAL, open_price REAL, close_price REAL, opened_at TEXT,
                closed_at TEXT NOT NULL, profit REAL NOT NULL DEFAULT 0, commission REAL NOT NULL DEFAULT 0,
                swap REAL NOT NULL DEFAULT 0, magic INTEGER, comment TEXT, PRIMARY KEY(account_id, ticket));
            CREATE INDEX IF NOT EXISTS deals_closed ON deals(closed_at);
        """)
        _DB = db
    return _DB


class _tx:
    """BEGIN ... COMMIT, or ROLLBACK when the block raises (autocommit connection)."""

    def __init__(self, db: sqlite3.Connection):
        self.db = db

    def __enter__(self) -> sqlite3.Connection:
        self.db.execute("BEGIN")
        return self.db

    def __exit__(self, exc_type, exc, tb) -> None:  # noqa: ANN001
        self.db.execute("ROLLBACK" if exc_type else "COMMIT")


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _iso(v: Any) -> str | None:
    """Any ISO time -> 'YYYY-MM-DDTHH:MM:SSZ' (UTC), or None."""
    if not v:
        return None
    try:
        t = dt.datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    except ValueError:
        return None
    if t.tzinfo is None:
        t = t.replace(tzinfo=dt.timezone.utc)
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def _need_login(request: Request) -> None:
    if not _session_user(request):
        raise HTTPException(status_code=401, detail="login required")


def _status(last: str | None) -> str:
    if not last:
        return "never"
    try:
        age = time.time() - dt.datetime.fromisoformat(last.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return "offline"
    return "online" if age < ONLINE_S else "offline"


def _account_view(r: sqlite3.Row, counts: dict[int, int]) -> dict[str, Any]:
    return {
        "id": r["id"], "name": r["name"], "broker": r["broker"] or "", "login": r["login"], "server": r["server"],
        "currency": r["currency"], "balance": r["balance"], "equity": r["equity"], "status": _status(r["last_sync_at"]),
        "tradeCount": counts.get(r["id"], 0), "lastSyncAt": r["last_sync_at"], "createdAt": r["created_at"],
    }


def _accounts(db: sqlite3.Connection) -> list[dict[str, Any]]:
    counts = {row[0]: row[1] for row in db.execute("SELECT account_id, COUNT(*) FROM deals WHERE kind='trade' GROUP BY account_id")}
    return [_account_view(r, counts) for r in db.execute("SELECT * FROM accounts ORDER BY id")]


def _new_key() -> str:
    return "sat_" + secrets.token_urlsafe(32)


# ── page endpoints (login required) ───────────────────────────────────────────────────────────────────────────
@router.get("/accounts")
def list_accounts(request: Request) -> list[dict[str, Any]]:
    _need_login(request)
    with _LOCK:
        return _accounts(_db())


class NewAccount(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    broker: str = Field(default="", max_length=60)
    login: str = Field(min_length=1, max_length=32)
    server: str = Field(min_length=1, max_length=100)
    currency: str = Field(default="USD", min_length=1, max_length=8)


@router.post("/accounts")
def create_account(req: NewAccount, request: Request) -> dict[str, Any]:
    _need_login(request)
    login = req.login.strip()
    if not re.fullmatch(r"\d{1,32}", login):
        raise HTTPException(status_code=400, detail="Login must be the MT5 account number (digits only).")
    key = _new_key()
    with _LOCK:
        db = _db()
        if db.execute("SELECT COUNT(*) FROM accounts").fetchone()[0] >= MAX_ACCOUNTS:
            raise HTTPException(status_code=400, detail=f"At most {MAX_ACCOUNTS} accounts.")
        cur = db.execute(
            "INSERT INTO accounts(name, broker, login, server, currency, key_hash, created_at) VALUES(?,?,?,?,?,?,?)",
            (req.name.strip(), req.broker.strip(), login, req.server.strip(), req.currency.strip().upper(), _hash(key), _now_iso()),
        )
        row = db.execute("SELECT * FROM accounts WHERE id=?", (cur.lastrowid,)).fetchone()
        return {"account": _account_view(row, {}), "syncKey": key}


@router.post("/accounts/{account_id}/key")
def rotate_key(account_id: int, request: Request) -> dict[str, Any]:
    _need_login(request)
    key = _new_key()
    with _LOCK:
        db = _db()
        if db.execute("UPDATE accounts SET key_hash=? WHERE id=?", (_hash(key), account_id)).rowcount == 0:
            raise HTTPException(status_code=404, detail="No such account.")
        row = db.execute("SELECT * FROM accounts WHERE id=?", (account_id,)).fetchone()
        n = db.execute("SELECT COUNT(*) FROM deals WHERE account_id=? AND kind='trade'", (account_id,)).fetchone()[0]
        return {"account": _account_view(row, {account_id: n}), "syncKey": key}


@router.delete("/accounts/{account_id}")
def delete_account(account_id: int, request: Request) -> dict[str, Any]:
    _need_login(request)
    with _LOCK:
        db = _db()
        with _tx(db):
            n = db.execute("DELETE FROM accounts WHERE id=?", (account_id,)).rowcount
            d = db.execute("DELETE FROM deals WHERE account_id=?", (account_id,)).rowcount
    if not n:
        raise HTTPException(status_code=404, detail="No such account.")
    return {"ok": True, "deleted_deals": d}


@router.get("/dashboard")
def dashboard(request: Request, accountId: int | None = None) -> dict[str, Any]:  # noqa: N803
    """Everything the page draws; ?from=<ISO> limits trades + cash flows (the window's start balance is returned)."""
    _need_login(request)
    since = _iso(request.query_params.get("from"))
    with _LOCK:
        db = _db()
        accounts = _accounts(db)
        ids = [a["id"] for a in accounts if accountId is None or a["id"] == accountId]
        if not ids:
            return {"accounts": accounts, "trades": [], "cashFlows": [], "openPositions": [], "startingBalance": 0,
                    "lastSyncAt": None}
        qs = ",".join("?" * len(ids))
        where, args = f"account_id IN ({qs})", list(ids)
        if since:
            # balance at the start of the window = every deposit, withdrawal and trade result before it
            start = db.execute(f"SELECT COALESCE(SUM(profit + commission + swap), 0) FROM deals WHERE {where} AND closed_at < ?",
                               [*args, since]).fetchone()[0]
            where += " AND closed_at >= ?"
            args.append(since)
        else:
            start = 0.0
        rows = db.execute(f"SELECT * FROM deals WHERE {where} ORDER BY closed_at, ticket", args).fetchall()
        acc_rows = db.execute(f"SELECT id, positions, last_sync_at FROM accounts WHERE id IN ({qs})", ids).fetchall()
    trades, flows = [], []
    for r in rows:
        if r["kind"] == "trade":
            trades.append({
                "id": f'{r["account_id"]}-{r["ticket"]}', "accountId": r["account_id"], "ticket": r["ticket"],
                "symbol": r["symbol"], "side": r["side"], "lots": r["lots"], "openPrice": r["open_price"],
                "closePrice": r["close_price"], "openedAt": r["opened_at"], "closedAt": r["closed_at"],
                "profit": r["profit"], "commission": r["commission"], "swap": r["swap"], "magic": r["magic"],
                "comment": r["comment"],
            })
        else:
            flows.append({"accountId": r["account_id"], "kind": r["kind"], "amount": r["profit"], "at": r["closed_at"]})
    positions: list[dict[str, Any]] = []
    last = None
    for r in acc_rows:
        if r["last_sync_at"] and (last is None or r["last_sync_at"] > last):
            last = r["last_sync_at"]
        try:
            positions.extend({**p, "accountId": r["id"]} for p in json.loads(r["positions"] or "[]"))
        except ValueError:
            pass
    return {"accounts": accounts, "trades": trades, "cashFlows": flows, "openPositions": positions,
            "startingBalance": round(float(start), 2), "lastSyncAt": last}


@router.get("/ea")
def download_ea(request: Request) -> FileResponse:
    _need_login(request)
    if not EA_FILE.is_file():
        raise HTTPException(status_code=404, detail="EA file missing on the server.")
    return FileResponse(str(EA_FILE), media_type="text/plain", filename="SeanAlgoTracker.mq5")


# ── EA sync (sync key, no login) ──────────────────────────────────────────────────────────────────────────────
class SyncDeal(BaseModel):
    ticket: str = Field(max_length=40)
    kind: str = Field(max_length=16)
    symbol: str | None = Field(default=None, max_length=40)
    side: str | None = Field(default=None, max_length=8)
    lots: float | None = None
    openPrice: float | None = None
    closePrice: float | None = None
    openedAt: str | None = Field(default=None, max_length=40)
    closedAt: str = Field(max_length=40)
    profit: float = 0.0
    commission: float = 0.0
    swap: float = 0.0
    magic: int | None = None
    comment: str | None = Field(default=None, max_length=64)


class SyncPosition(BaseModel):
    ticket: str = Field(max_length=40)
    symbol: str = Field(max_length=40)
    side: str = Field(max_length=8)
    lots: float
    openPrice: float
    currentPrice: float | None = None
    profit: float = 0.0
    openedAt: str | None = Field(default=None, max_length=40)
    sl: float | None = None
    tp: float | None = None
    magic: int | None = None


class SyncBody(BaseModel):
    login: str = Field(max_length=32)
    balance: float | None = None
    equity: float | None = None
    currency: str | None = Field(default=None, max_length=8)
    server: str | None = Field(default=None, max_length=100)
    eaVersion: str | None = Field(default=None, max_length=16)
    positions: list[SyncPosition] = Field(default_factory=list)
    deals: list[SyncDeal] = Field(default_factory=list)


def _ip(request: Request) -> str:
    return (request.headers.get("x-real-ip") or (request.client.host if request.client else "") or "?")[:64]


def _key_failed(ip: str) -> None:
    now = time.time()
    lst = [t for t in _FAILS.get(ip, []) if now - t < 900]
    lst.append(now)
    _FAILS[ip] = lst


@router.post("/sync")
def sync(body: SyncBody, request: Request) -> dict[str, Any]:
    ip = _ip(request)
    if len([t for t in _FAILS.get(ip, []) if time.time() - t < 900]) >= 20:
        raise HTTPException(status_code=429, detail="Too many wrong sync keys. Try again in 15 minutes.")
    key = (request.headers.get("x-sync-key") or "").strip()
    if len(body.deals) > MAX_DEALS or len(body.positions) > MAX_POSITIONS:
        raise HTTPException(status_code=413, detail=f"At most {MAX_DEALS} deals and {MAX_POSITIONS} positions per sync.")
    with _LOCK:
        db = _db()
        acc = db.execute("SELECT * FROM accounts WHERE key_hash=?", (_hash(key),)).fetchone() if key else None
        if acc is None:
            _key_failed(ip)
            raise HTTPException(status_code=401, detail="Unknown sync key. Copy it again from Trade Tracking.")
        if body.login.strip() != acc["login"]:
            raise HTTPException(status_code=409, detail=f"This key belongs to account {acc['login']}, "
                                                        f"but the EA runs on account {body.login.strip()}.")
        rows = []
        for d in body.deals:
            kind = d.kind if d.kind in ("trade", "deposit", "withdrawal") else None
            closed = _iso(d.closedAt)
            if not kind or not closed or not _TICKET_RE.match(d.ticket):
                continue
            side = (d.side or "").upper() if kind == "trade" else None
            if kind == "trade" and side not in ("BUY", "SELL"):
                continue
            rows.append((acc["id"], d.ticket, kind, d.symbol, side, d.lots, d.openPrice, d.closePrice, _iso(d.openedAt),
                         closed, round(d.profit, 2), round(d.commission, 2), round(d.swap, 2), d.magic, d.comment))
        positions = [{
            "ticket": p.ticket, "symbol": p.symbol, "side": p.side.upper(), "lots": p.lots, "openPrice": p.openPrice,
            "currentPrice": p.currentPrice, "profit": round(p.profit, 2), "openedAt": _iso(p.openedAt), "sl": p.sl,
            "tp": p.tp, "magic": p.magic,
        } for p in body.positions if _TICKET_RE.match(p.ticket)]
        with _tx(db):
            db.executemany(
            "INSERT OR REPLACE INTO deals(account_id, ticket, kind, symbol, side, lots, open_price, close_price, opened_at, "
                "closed_at, profit, commission, swap, magic, comment) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)
            db.execute(
                "UPDATE accounts SET balance=?, equity=?, last_sync_at=?, positions=?, ea_info=? WHERE id=?",
                (body.balance, body.equity, _now_iso(), json.dumps(positions),
                 json.dumps({"version": body.eaVersion, "ip": ip, "server": body.server, "currency": body.currency}), acc["id"]))
    return {"ok": True, "stored": len(rows), "positions": len(positions)}

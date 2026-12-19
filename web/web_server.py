"""SEAN0-ALGO Web Dashboard Server
Replaces the legacy Streamlit dashboard.py.

Run:
    python web_server.py

Then open:  http://localhost:8000
"""
from __future__ import annotations

import asyncio
import gzip as _gzip
import io as _io
import json as _json
import logging
import os
import shutil
import signal
import ssl as _ssl
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path
from typing import Any

import pandas as pd
import uvicorn
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from starlette.datastructures import MutableHeaders

# The repo root must be on sys.path BEFORE the core imports: run as a script, the first copy of this module
# logged a false "[MONGO] import failed: No module named 'core'" at every start.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

# MongoDB persistence (non-fatal if unavailable)
try:
    from core.mongo_store import (
        save_backtest_report,
        load_backtest_history,
        load_backtest_report,
        save_bot_state,
        load_bot_state,
        save_strategy_state,
        load_strategy_state,
        load_strategy_started_at,
        load_live_signals,
        load_open_signals,
        update_signal_outcome,
    )
    _MONGO_AVAILABLE = True
except Exception as _mongo_exc:
    _MONGO_AVAILABLE = False
    import logging as _log; _log.getLogger("dashboard").warning("[MONGO] import failed: %s", _mongo_exc)
    def save_backtest_report(**_):       return None
    def load_backtest_history(**_):      return []
    def load_backtest_report(_):         return None
    def save_bot_state(_):               return False
    def load_bot_state():                return None
    def save_strategy_state(*_):         return False
    def load_strategy_state(_):          return None
    def load_strategy_started_at(_):     return None
    def load_live_signals(**_):          return []
    def load_open_signals(**_):          return []
    def update_signal_outcome(*_, **__): return False

# ── Boot ──────────────────────────────────────────────────────────────────────
WEB_DIR = Path(__file__).resolve().parent
ROOT = WEB_DIR.parent
load_dotenv(ROOT / ".env")
sys.path.insert(0, str(ROOT))

# Candle engine (non-fatal if import fails)
try:
    from core.candle_engine import OandaStreamEngine, TIMEFRAMES as _TF_MAP
    _ENGINE_AVAILABLE = True
except Exception as _eng_exc:
    LOGGER = logging.getLogger("dashboard")
    logging.basicConfig(level=logging.INFO)
    LOGGER.warning("[ENGINE] import failed: %s", _eng_exc)
    _ENGINE_AVAILABLE = False

_stream_engine: "OandaStreamEngine | None" = None

# ── VWAP + Supertrend strategy (backtest-only for now; live bot deploys later) ─
try:
    from strategies.vwap_supertrend import run_backtest as _vwap_st_run_backtest
    _VWAP_ST_AVAILABLE = True
except Exception as _vwap_st_exc:
    _VWAP_ST_AVAILABLE = False
    logging.getLogger("dashboard").warning("[VWAP-ST] import failed: %s", _vwap_st_exc)

# ── Gold MACD day-trade strategy (XAUUSD H1) ──
try:
    from strategies.macd_gold.backtester import run_backtest as _macd_gold_run_backtest
    _MACD_GOLD_AVAILABLE = True
except Exception as _macd_gold_exc:
    _MACD_GOLD_AVAILABLE = False
    logging.getLogger("dashboard").warning("[MACD-GOLD] import failed: %s", _macd_gold_exc)

# ── BTC RSI EMA strategy (Binance data mirror; reuses the XAU RSI EMA engine) ──
try:
    from strategies.rsi_btc.backtester import run_backtest as _btc_run_backtest
    from core.btc_fetcher import BtcFetcher as _BtcFetcher, CRYPTO_SYMBOLS as _CRYPTO_SYMBOLS, resolve_crypto as _resolve_crypto
    # One fetcher per crypto pair (BTC / ETH / SOL). `_btc_fetcher` stays as the BTC alias.
    _crypto_fetchers = {key: _BtcFetcher(key) for key in _CRYPTO_SYMBOLS}
    _btc_fetcher = _crypto_fetchers["BTC"]
    _BTC_AVAILABLE = True
except Exception as _btc_exc:
    _BTC_AVAILABLE = False
    _btc_fetcher = None
    _crypto_fetchers = {}
    _CRYPTO_SYMBOLS = {}
    logging.getLogger("dashboard").warning("[BTC] import failed: %s", _btc_exc)

# Shared, single-flight caches for the Coinbase display feed. Before 2026-10-09 every
# SSE client polled Coinbase on its own (1 candles page + 1 ticker per client every
# 2 s): a single /charts grid viewer was ~3.6 req/s and three viewers crossed the
# public ~10 req/s per-IP limit, whose fallback then stalled the whole thread pool.
# Now at most one upstream fetch per (symbol, tf) per TTL, however many viewers.
_CRYPTO_CANDLES_TTL_S = 1.5
_CRYPTO_SPOT_TTL_S = 1.0
_crypto_cache: dict[tuple, tuple[float, Any]] = {}
_crypto_cache_locks: dict[tuple, threading.Lock] = {}
_crypto_cache_guard = threading.Lock()


def _crypto_cache_lock(k: tuple) -> threading.Lock:
    with _crypto_cache_guard:
        lock = _crypto_cache_locks.get(k)
        if lock is None:
            lock = _crypto_cache_locks[k] = threading.Lock()
        return lock


def _crypto_cached(k: tuple, ttl: float, compute):
    """Return the cached value for k if younger than ttl, else compute it once
    (concurrent callers wait on the per-key lock and reuse the fresh result)."""
    with _crypto_cache_lock(k):
        hit = _crypto_cache.get(k)
        now = time.time()
        if hit is not None and now - hit[0] < ttl:
            return hit[1]
        val = compute()
        _crypto_cache[k] = (time.time(), val)
        return val


def _crypto_spot_cached(key: str) -> dict[str, Any]:
    return _crypto_cached(("spot", key), _CRYPTO_SPOT_TTL_S, lambda: _crypto_fetchers[key].fetch_spot_price())


def _crypto_key_or_404(symbol: str) -> str:
    try:
        return _resolve_crypto(symbol)["key"]
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=404, detail=str(exc)) from exc

# ── Binance ETH engine (isolated — does NOT touch OANDA code) ─────────────────
try:
    from core.binance_engine import BinanceCandleEngine
    _BINANCE_AVAILABLE = True
except Exception as _bin_exc:
    _BINANCE_AVAILABLE = False
    logging.getLogger("dashboard").warning("[BINANCE] import failed: %s", _bin_exc)

_binance_engine: "BinanceCandleEngine | None" = None

# ── ETH strategies ────────────────────────────────────────────────────────────
try:
    from strategies.rsi_eth import RsiEthSignal as _RsiEthSignal
    _RSI_ETH_AVAILABLE = True
except Exception:
    _RSI_ETH_AVAILABLE = False

_rsi_eth: "_RsiEthSignal | None" = None

# Live-bot decision log (written by main.py)
LOG_PATH = ROOT / "logs" / "decision_trace.log"
# Backtest trades CSV (written by backtest_forex_engine.run_backtest)
TRADES_CSV_PATH = ROOT / "trades.csv"
STATIC_DIR = WEB_DIR / "static"
STATIC_DIR.mkdir(exist_ok=True)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)s | %(message)s",
)
LOGGER = logging.getLogger("dashboard")


def _env_flag(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


ENABLE_BINANCE_ETH = _env_flag("ENABLE_BINANCE_ETH", default=False)


# ── Forex market hours ────────────────────────────────────────────────────────
import datetime as _dt

def is_market_open(now_utc: _dt.datetime | None = None) -> dict[str, Any]:
    """Gold (OANDA XAU_USD) availability from the DST-aware New-York calendar
    (core.market_calendar): weekend Fri 17:00 → Sun 18:00 ET and the daily
    17:00-18:00 ET settlement break. Fixed-UTC hours would drift by an hour
    every time the US changes clocks (next: 2026-11-01)."""
    from core.market_calendar import gold_market_state
    st = gold_market_state(now_utc)
    return {
        "open": st["open"],
        "closed": st["closed"],
        "settlement": st["settlement"],
        "weekend": st["weekend"],
        "reason": st["reason"],
        "nextOpen": st["next_open_utc"].isoformat() if st["next_open_utc"] else None,
        "secondsSinceOpen": st["seconds_since_open"],
        "nyTime": st["ny_time"],
    }


# Prevent two backtest runs overlapping
# Single shared lock for ALL XAU backtests (RSI EMA + VWAP+ST). Both endpoints
# temporarily patch the shared engine global DETECTION_LAG_POINTS, so they must
# never run concurrently — otherwise they race on it and can even leak a non-zero
# value into every later backtest. Serialising on one lock removes that entirely.
_backtest_lock = threading.Lock()

# ── Bot process management ────────────────────────────────────────────────────
_bot_process: subprocess.Popen | None = None
_bot_lock = threading.Lock()
_bot_start_time: float | None = None
BOT_SERVICE_NAME = os.getenv("BOT_SERVICE_NAME", "").strip()
VWAP_ST_SERVICE_NAME = os.getenv("VWAP_ST_SERVICE_NAME", "vwap-st").strip()
BTC_RSI_EMA_SERVICE_NAME = os.getenv("BTC_RSI_EMA_SERVICE_NAME", "btc-rsi-ema").strip()
# ETH / SOL run the same bot script as systemd template instances (crypto-rsi-ema@<key>).
ETH_RSI_EMA_SERVICE_NAME = os.getenv("ETH_RSI_EMA_SERVICE_NAME", "crypto-rsi-ema@eth").strip()
SOL_RSI_EMA_SERVICE_NAME = os.getenv("SOL_RSI_EMA_SERVICE_NAME", "crypto-rsi-ema@sol").strip()
NYORB_ETH_SERVICE_NAME = os.getenv("NYORB_ETH_SERVICE_NAME", "nyorb@eth").strip()
NYORB_BOT_SERVICES: dict[str, tuple[str, str, str]] = {
    # key -> (systemd unit, bot_state strategy id, label)
    "ETH": (NYORB_ETH_SERVICE_NAME, "nyorb-eth", "ETH NY Open Range"),
}
# CFD opening-range breakout bots (orb_cfd_live.py as systemd template orb-cfd@<market>).
ORB_NAS_SERVICE_NAME = os.getenv("ORB_NAS_SERVICE_NAME", "orb-cfd@nas").strip()
ORB_OIL_SERVICE_NAME = os.getenv("ORB_OIL_SERVICE_NAME", "orb-cfd@oil").strip()
# Gold SMC setup alerts (smc_alert_live.py): Telegram alerts only, no orders, no Mongo signals.
SMC_ALERT_SERVICE_NAME = os.getenv("SMC_ALERT_SERVICE_NAME", "smc-alert").strip()
# BTC VWAP-cross scalp (vwap_scalp_live.py, 2026-12-19): alerts only, tracked as `vwap-btc`, never an order.
VWAP_SCALP_SERVICE_NAME = os.getenv("VWAP_SCALP_SERVICE_NAME", "vwap-scalp").strip()
ORB_CFD_BOT_SERVICES: dict[str, tuple[str, str, str]] = {
    # market -> (systemd unit, bot_state strategy id, label)
    "NAS": (ORB_NAS_SERVICE_NAME, "orb-nas", "NASDAQ Open Range"),
    "OIL": (ORB_OIL_SERVICE_NAME, "orb-oil", "Oil Open Range"),
}
CRYPTO_BOT_SERVICES: dict[str, tuple[str, str, str]] = {
    # key -> (systemd unit, bot_state strategy id, human label)
    "BTC": (BTC_RSI_EMA_SERVICE_NAME, "btc-rsi-ema", "BTC RSI EMA"),
    "ETH": (ETH_RSI_EMA_SERVICE_NAME, "eth-rsi-ema", "ETH RSI EMA"),
    "SOL": (SOL_RSI_EMA_SERVICE_NAME, "sol-rsi-ema", "SOL RSI EMA"),
}
MACD_GOLD_SERVICE_NAME = os.getenv("MACD_GOLD_SERVICE_NAME", "macd-gold").strip()
SYSTEMCTL_PATH = shutil.which("systemctl")  # None on Windows / non-systemd hosts

# ── Robustness / performance knobs ─────────────────────────────────────────────
# Cap every systemctl/ps subprocess so a stuck unit can't wedge a worker thread.
SYSTEMCTL_TIMEOUT = float(os.getenv("SYSTEMCTL_TIMEOUT", "5"))
# Micro-cache /api/bot/status: the dashboard polls it every 5s per open tab and it
# otherwise forks ~5 systemctl processes + 5 Mongo reads each time. A short TTL
# collapses multi-tab / rapid polling to one real sweep; start/stop bust it instantly.
_BOT_STATUS_TTL = float(os.getenv("BOT_STATUS_TTL", "2.5"))
_bot_status_cache: dict[str, Any] = {"ts": 0.0, "data": None}
_bot_status_lock = threading.Lock()
_APP_START_TIME = time.time()


def _bust_bot_status_cache() -> None:
    """Invalidate the /api/bot/status micro-cache (called after any start/stop)."""
    with _bot_status_lock:
        _bot_status_cache["ts"] = 0.0


class SmartGZipMiddleware:
    """gzip full JSON/text responses over the wire, but NEVER streaming ones.

    SSE (text/event-stream) and any multi-chunk response must flush unbuffered, so
    the first ``more_body`` chunk switches this to transparent pass-through. Only a
    single-shot compressible body above ``minimum_size`` is compressed — which is
    exactly the candles / backtest-history / signals payloads.
    """

    _COMPRESSIBLE = ("application/json", "text/", "application/javascript", "application/xml")

    def __init__(self, app, minimum_size: int = 500, compresslevel: int = 6) -> None:
        self.app = app
        self.minimum_size = minimum_size
        self.compresslevel = compresslevel

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        accept = ""
        for k, v in scope.get("headers", []):
            if k == b"accept-encoding":
                accept = v.decode("latin-1")
                break
        if "gzip" not in accept.lower():
            return await self.app(scope, receive, send)

        state: dict[str, Any] = {"start": None, "streaming": False}

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                state["start"] = message
                return
            if message["type"] != "http.response.body":
                return await send(message)
            if state["streaming"]:
                return await send(message)
            if message.get("more_body", False):
                # Multi-chunk (SSE / streaming) — flush start + chunk uncompressed.
                state["streaming"] = True
                await send(state["start"])
                return await send(message)
            # Single-shot body: compress when it is worth it.
            body = message.get("body", b"")
            start = state["start"]
            headers = MutableHeaders(raw=start["headers"])
            ctype = headers.get("content-type", "")
            worth_it = (
                "content-encoding" not in headers
                and len(body) >= self.minimum_size
                and not ctype.startswith("text/event-stream")
                and any(ctype.startswith(t) for t in self._COMPRESSIBLE)
            )
            if worth_it:
                buf = _io.BytesIO()
                with _gzip.GzipFile(mode="wb", fileobj=buf, compresslevel=self.compresslevel) as gz:
                    gz.write(body)
                body = buf.getvalue()
                headers["Content-Encoding"] = "gzip"
                headers["Content-Length"] = str(len(body))
                vary = headers.get("vary")
                headers["Vary"] = f"{vary}, Accept-Encoding" if vary else "Accept-Encoding"
            await send(start)
            await send({"type": "http.response.body", "body": body, "more_body": False})

        await self.app(scope, receive, send_wrapper)


# ── App ───────────────────────────────────────────────────────────────────────
# No public API docs: the :8080 port is open, and the schema listed every endpoint.
app = FastAPI(title="SEAN0-ALGO Dashboard API", docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)
# SSE-safe gzip for the big JSON payloads (candles / history / signals).
app.add_middleware(SmartGZipMiddleware, minimum_size=500)


class ImmutableAssetsMiddleware:
    """Vite emits content-hashed files under /assets/: cache them for a year.
    Pure ASGI (header-only) so streaming/SSE responses pass through untouched."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope.get("path", "").startswith("/assets/"):
            return await self.app(scope, receive, send)

        async def send_wrapper(message):
            if message["type"] == "http.response.start" and message.get("status") == 200:
                headers = MutableHeaders(raw=message["headers"])
                headers["Cache-Control"] = "public, max-age=31536000, immutable"
            await send(message)

        return await self.app(scope, receive, send_wrapper)


app.add_middleware(ImmutableAssetsMiddleware)


# ── Schemas ───────────────────────────────────────────────────────────────────
def _atr_mults(req: "BacktestRequest") -> tuple[float, float]:
    sl = float(req.sl_atr) if req.sl_atr and req.sl_atr > 0 else req.sl_candles * 0.3
    tp = float(req.tp_atr) if req.tp_atr and req.tp_atr > 0 else req.tp_candles * 0.3
    return max(0.1, min(10.0, sl)), max(0.1, min(20.0, tp))


def _env_int(name: str, default: int, *fallbacks: str) -> int:
    for n in (name, *fallbacks):
        v = os.getenv(n)
        if v not in (None, ""):
            try:
                return int(v)
            except ValueError:
                pass
    return default


def _gold_rsi_risk_limits() -> tuple[int, int]:
    """The gold RSI EMA bot's daily cap + cooldown (main.py RiskManager), so backtest == live."""
    return _env_int("MAX_SIGNALS_PER_DAY", 3), _env_int("COOLDOWN_CANDLES", 6)


def _crypto_risk_limits(key: str) -> tuple[int, int]:
    """The crypto RSI EMA bot's daily cap + cooldown (btc_rsi_ema_live.py), so backtest == live."""
    k = key.upper()
    return (_env_int(f"{k}_MAX_SIGNALS_PER_DAY", 8, "BTC_MAX_SIGNALS_PER_DAY"),
            _env_int(f"{k}_COOLDOWN_BARS", 3, "BTC_COOLDOWN_BARS"))


class BacktestRequest(BaseModel):
    start_date: str | None = None
    end_date: str | None = None
    # 5-20 candles → ATR multiplier = candles × 0.3
    # sl=5 → 1.5×ATR  (live engine default SL)
    # tp=10 → 3.0×ATR (live engine default TP)
    sl_candles: int = 5
    tp_candles: int = 10
    # Exact ATR multipliers from the dashboard sliders. When set they win over sl/tp_candles × 0.3,
    # which could only hit multiples of 0.3 (SL 1.0 ran as 0.9, TP 2.0 as 2.1).
    sl_atr: float | None = None
    tp_atr: float | None = None
    starting_balance: float = 5000.0
    # 1-10 (%) → fraction sent to engine: 0.01–0.10
    risk_per_trade_pct: float = 5.0
    # Detection-lag stress: points of adverse entry slippage (0 = off)
    detection_lag_points: float = 0.0
    # Detection lag (seconds): honest M1-drift fill this many seconds after the
    # signal bar closes (models the 60s live poll). 0 = off (exact next-bar open).
    detection_lag_seconds: float = 0.0


class VwapStBacktestRequest(BaseModel):
    start_date: str | None = None
    end_date: str | None = None
    starting_balance: float = 5_000.0
    risk_per_trade_pct: float = 2.0   # 0.5–5 %
    st_period: int = 10
    st_mult: float = 3.0
    sl_atr: float = 1.5
    tp_atr: float = 3.0
    max_hold_bars: int = 12
    # Detection-lag stress: points of adverse entry slippage (0 = off)
    detection_lag_points: float = 0.0
    # Detection lag (seconds): honest M1-drift fill this many seconds after the
    # signal bar closes (models the 60s live poll). 0 = off (exact next-bar open).
    detection_lag_seconds: float = 0.0


# ── Helpers ───────────────────────────────────────────────────────────────────
def _parse_log_line(raw: str) -> dict[str, str]:
    """Split 'timestamp | level | logger | message' log lines."""
    parts = raw.split(" | ", 3)
    if len(parts) >= 4:
        return {
            "timestamp": parts[0].strip(),
            "level": parts[1].strip(),
            "logger": parts[2].strip(),
            "message": parts[3].strip(),
            "raw": raw,
        }
    return {"timestamp": "", "level": "INFO", "logger": "", "message": raw, "raw": raw}


def _safe_num(v: Any) -> Any:
    """Convert to JSON-safe scalar (handle Inf / NaN)."""
    if not isinstance(v, (int, float)):
        return v
    f = float(v)
    if f != f or f == float("inf") or f == float("-inf"):
        return None
    return round(f, 6)


def _use_systemd_bot() -> bool:
    return bool(BOT_SERVICE_NAME and SYSTEMCTL_PATH)


def _run_systemctl(action: str, extra_args: list[str] | None = None) -> subprocess.CompletedProcess[str]:
    if not BOT_SERVICE_NAME:
        raise RuntimeError("BOT_SERVICE_NAME is not configured.")

    base_cmd = [SYSTEMCTL_PATH, action]
    if extra_args:
        base_cmd.extend(extra_args)
    base_cmd.append(BOT_SERVICE_NAME)

    if hasattr(os, "geteuid") and os.geteuid() == 0:
        command = base_cmd
    elif shutil.which("sudo"):
        command = ["sudo", *base_cmd]
    else:
        command = base_cmd

    try:
        result = subprocess.run(command, capture_output=True, text=True, check=False, timeout=SYSTEMCTL_TIMEOUT)
    except subprocess.TimeoutExpired:
        result = subprocess.CompletedProcess(command, 124, "", f"systemctl {action} timed out after {SYSTEMCTL_TIMEOUT}s")
    if action in ("start", "stop", "restart"):
        _bust_bot_status_cache()
    return result


def _run_systemctl_named(service: str, action: str) -> subprocess.CompletedProcess[str]:
    """systemctl <action> <service> — parallel to _run_systemctl but per-service."""
    if not SYSTEMCTL_PATH or not service:
        raise RuntimeError("systemctl not available or service name blank")
    base_cmd = [SYSTEMCTL_PATH, action, service]
    if hasattr(os, "geteuid") and os.geteuid() == 0:
        command = base_cmd
    elif shutil.which("sudo"):
        command = ["sudo", *base_cmd]
    else:
        command = base_cmd
    try:
        result = subprocess.run(command, capture_output=True, text=True, check=False, timeout=SYSTEMCTL_TIMEOUT)
    except subprocess.TimeoutExpired:
        result = subprocess.CompletedProcess(command, 124, "", f"systemctl {action} {service} timed out after {SYSTEMCTL_TIMEOUT}s")
    if action in ("start", "stop", "restart"):
        _bust_bot_status_cache()
    return result


def _service_status_many(services: list[str]) -> dict[str, dict[str, Any]]:
    """One `systemctl show` for many units → {service: {running, pid, active_state}}.

    Collapses the per-service subprocess fan-out in /api/bot/status into a single
    fork. Never raises: on timeout / error every service reports not-running so the
    status endpoint degrades gracefully instead of 500-ing.
    """
    result = {s: {"running": False, "pid": None, "active_state": "unknown"} for s in services}
    if not SYSTEMCTL_PATH or not services:
        return result
    base_cmd = [SYSTEMCTL_PATH, "show", "--property=Id,ActiveState,MainPID", *services]
    if hasattr(os, "geteuid") and os.geteuid() == 0:
        command = base_cmd
    elif shutil.which("sudo"):
        command = ["sudo", *base_cmd]
    else:
        command = base_cmd
    try:
        proc = subprocess.run(command, capture_output=True, text=True, check=False, timeout=SYSTEMCTL_TIMEOUT)
    except subprocess.TimeoutExpired:
        LOGGER.warning("[BOT] batched systemctl show timed out after %ss", SYSTEMCTL_TIMEOUT)
        return result
    if not proc.stdout:
        if proc.returncode != 0:
            LOGGER.warning("[BOT] batched systemctl show rc=%s: %s", proc.returncode, (proc.stderr or "").strip())
        return result

    def _norm(name: str) -> str:
        return name[:-8] if name.endswith(".service") else name

    want = {_norm(s): s for s in services}
    for block in proc.stdout.split("\n\n"):
        vals: dict[str, str] = {}
        for line in block.splitlines():
            if "=" in line:
                k, v = line.split("=", 1)
                vals[k] = v.strip()
        svc = want.get(_norm(vals.get("Id", "")))
        if svc is None:
            continue
        active = vals.get("ActiveState", "inactive")
        pid_raw = vals.get("MainPID", "0")
        pid = int(pid_raw) if pid_raw.isdigit() and int(pid_raw) > 0 else None
        result[svc] = {"running": active == "active" and pid is not None, "pid": pid, "active_state": active}
    return result


def _service_status_named(service: str) -> dict[str, Any]:
    """Query systemd show output for <service>. Parallel to _service_status."""
    show = _run_systemctl_named(service, "show")
    if show.returncode != 0:
        detail = (show.stderr or show.stdout).strip()
        raise RuntimeError(detail or f"Unable to read {service} status.")
    values: dict[str, str] = {}
    for line in show.stdout.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            values[k] = v.strip()
    active_state = values.get("ActiveState", "inactive")
    pid_raw = values.get("MainPID", "0")
    pid = int(pid_raw) if pid_raw.isdigit() and int(pid_raw) > 0 else None
    running = active_state == "active" and pid is not None
    return {"running": running, "pid": pid, "active_state": active_state}


def _service_status() -> dict[str, Any]:
    show = _run_systemctl("show")
    if show.returncode != 0:
        detail = (show.stderr or show.stdout).strip()
        raise RuntimeError(detail or "Unable to read bot service status.")

    values: dict[str, str] = {}
    for line in show.stdout.splitlines():
        if "=" in line:
            key, value = line.split("=", 1)
            values[key] = value.strip()

    active_state = values.get("ActiveState", "inactive")
    pid_raw = values.get("MainPID", "0")
    pid = int(pid_raw) if pid_raw.isdigit() and int(pid_raw) > 0 else None
    running = active_state == "active" and pid is not None

    uptime_seconds: float | None = None
    if pid is not None:
        try:
            elapsed = subprocess.run(
                ["ps", "-o", "etimes=", "-p", str(pid)],
                capture_output=True,
                text=True,
                check=False,
                timeout=3,
            )
            elapsed_text = elapsed.stdout.strip()
            if elapsed.returncode == 0 and elapsed_text.isdigit():
                uptime_seconds = float(elapsed_text)
        except subprocess.TimeoutExpired:
            uptime_seconds = None

    return {
        "running": running,
        "pid": pid,
        "uptime_seconds": uptime_seconds,
    }


# ── Endpoints ─────────────────────────────────────────────────────────────────
@app.get("/logs")
def get_logs(limit: int = 20) -> dict[str, Any]:
    """Return the last *limit* log entries, newest first."""
    if not LOG_PATH.exists():
        return {"logs": [], "error": "Log file not found – start the bot first."}
    try:
        lines = [
            ln for ln in
            LOG_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
            if ln.strip()
        ]
        recent = list(reversed(lines[-limit:]))
        mtime  = os.path.getmtime(LOG_PATH)
        return {
            "logs":        [_parse_log_line(ln) for ln in recent],
            "total_lines": len(lines),
            "file_mtime":  mtime,           # Unix timestamp of last bot write
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/logs/stream")
async def stream_logs():
    """SSE endpoint — pushes new log lines to the browser the instant they appear.
    The frontend connects once; new lines are streamed with zero polling delay.
    """
    async def generator():
        # ── send keepalive so browser knows we're alive ──
        yield "retry: 3000\n\n"          # tell browser: reconnect after 3s on drop

        if not LOG_PATH.exists():
            yield f"data: {_json.dumps({'status': 'no_file'})}\n\n"
            return

        # Seek to END of file — we only push NEW lines from here on
        with open(LOG_PATH, "r", encoding="utf-8", errors="replace") as fh:
            fh.seek(0, 2)
            while True:
                line = fh.readline()
                if line and line.strip():
                    parsed = _parse_log_line(line.strip())
                    yield f"data: {_json.dumps(parsed)}\n\n"
                else:
                    # No new line yet — yield a comment ping and wait
                    yield ": ping\n\n"
                    await asyncio.sleep(0.5)   # check file twice per second

    return StreamingResponse(
        generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control":    "no-cache",
            "X-Accel-Buffering": "no",    # disable nginx buffering if proxied
            "Connection":       "keep-alive",
        },
    )


@app.get("/trades")
def get_trades() -> dict[str, Any]:
    """Return all trades from the last backtest CSV, newest first."""
    if not TRADES_CSV_PATH.exists():
        return {"trades": [], "count": 0}
    try:
        df = pd.read_csv(TRADES_CSV_PATH).fillna("")
        sort_col = next((c for c in ("exit_timestamp", "entry_timestamp", "timestamp") if c in df.columns), None)
        if sort_col:
            df = df.sort_values(sort_col, ascending=False)
        # Stringify timestamp columns
        for col in ("timestamp", "entry_timestamp", "exit_timestamp"):
            if col in df.columns:
                df[col] = df[col].astype(str).str[:19]
        return {"trades": df.to_dict(orient="records"), "count": len(df)}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/backtest")
def run_backtest_endpoint(req: BacktestRequest) -> dict[str, Any]:
    """
    Run the XAUUSD backtest via the existing engine.

    SL/TP candle sliders (5-20) map to ATR multipliers:
      candles × 0.3  →  5→1.5×ATR, 10→3.0×ATR, 20→6.0×ATR
    """
    if not _backtest_lock.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="A backtest is already running. Please wait.")

    try:
        from backtests import backtest_forex_engine as engine  # noqa: PLC0415

        # ── Map slider → ATR multiplier ──────────────────────────────────────
        sl_mult, tp_mult = _atr_mults(req)   # exact slider values (old clients: candles × 0.3)
        max_day, cooldown = _gold_rsi_risk_limits()

        LOGGER.info(
            "Backtest start  sl=%s→%.2f×ATR  tp=%s→%.2f×ATR  range=[%s → %s]",
            req.sl_candles, sl_mult, req.tp_candles, tp_mult,
            req.start_date, req.end_date,
        )

        # ── Resolve date range ────────────────────────────────────────────────
        now_utc = pd.Timestamp.now(tz="UTC")
        today   = now_utc.normalize()
        start_utc = engine.parse_date_utc(req.start_date) if req.start_date else (today - pd.Timedelta(days=180))
        end_utc   = engine.parse_date_utc(req.end_date, inclusive_end=True) if req.end_date else today
        # Cap end_utc to yesterday 23:59:59 UTC.
        # OANDA rejects any "to" timestamp that falls on today's date (even
        # midnight-of-today) because the current trading day is still open.
        # Using yesterday's final second guarantees every requested window
        # contains only fully-closed candles and the API never returns 400.
        yesterday_end = today.normalize() - pd.Timedelta(seconds=1)
        end_utc = min(end_utc, yesterday_end)

        if end_utc <= start_utc:
            return {"error": "End date must be after start date.", "metrics": {}, "trades": [], "equity_curve": []}

        # ── Temporarily patch module-level SL / TP / detection-lag constants ──
        orig_sl = engine.STOP_LOSS_ATR_MULTIPLIER
        orig_tp = engine.TAKE_PROFIT_ATR_MULTIPLIER
        orig_lag = getattr(engine, "DETECTION_LAG_POINTS", 0.0)
        engine.STOP_LOSS_ATR_MULTIPLIER = sl_mult
        engine.TAKE_PROFIT_ATR_MULTIPLIER = tp_mult
        engine.DETECTION_LAG_POINTS = max(0.0, float(getattr(req, "detection_lag_points", 0.0) or 0.0))

        risk_fraction = max(0.01, min(0.10, req.risk_per_trade_pct / 100.0))
        lag_seconds = max(0.0, min(300.0, float(req.detection_lag_seconds or 0.0)))
        if lag_seconds:
            LOGGER.info("Backtest detection-lag ON: %.0fs (honest M1 fill)", lag_seconds)

        try:
            trades_df, metrics = engine.run_backtest(
                start_utc=start_utc,
                end_utc=end_utc,
                starting_balance=req.starting_balance,
                risk_per_trade=risk_fraction,
                detection_lag_seconds=lag_seconds,
                max_signals_per_day=max_day,
                cooldown_bars=cooldown,
            )
        finally:
            # Always restore originals even if backtest throws
            engine.STOP_LOSS_ATR_MULTIPLIER = orig_sl
            engine.TAKE_PROFIT_ATR_MULTIPLIER = orig_tp
            engine.DETECTION_LAG_POINTS = orig_lag

        # ── Build equity curve from balance column ────────────────────────────
        equity_curve: list[dict[str, Any]] = []
        if not trades_df.empty and "equity_after" in trades_df.columns:
            ts_col = next((c for c in ("exit_timestamp", "entry_timestamp", "timestamp") if c in trades_df.columns), None)
            for i, row in trades_df.reset_index(drop=True).iterrows():
                equity_curve.append({
                    "trade": int(i) + 1,
                    "equity": round(float(row["equity_after"]), 2),
                    "ts": str(row[ts_col])[:10] if ts_col else str(i),
                })

        # ── Serialise trades ─────────────────────────────────────────────────
        trades_out: list[dict[str, Any]] = []
        if not trades_df.empty:
            for row in trades_df.fillna("").to_dict(orient="records"):
                for k in ("timestamp", "entry_timestamp", "exit_timestamp"):
                    if k in row and not isinstance(row[k], str):
                        row[k] = str(row[k])[:19]
                trades_out.append(row)

        # ── Serialise metrics ────────────────────────────────────────────────
        safe_metrics = {k: _safe_num(v) for k, v in metrics.items()}

        LOGGER.info(
            "Backtest complete  trades=%s  win_rate=%.1f%%  ending_balance=$%.2f",
            safe_metrics.get("total_trades", 0),
            safe_metrics.get("win_rate", 0.0) or 0.0,
            safe_metrics.get("ending_balance", 0.0) or 0.0,
        )

        # ── Persist to MongoDB ────────────────────────────────────────────────
        mongo_id = save_backtest_report(
            metrics=safe_metrics,
            trades=trades_out,
            equity_curve=equity_curve,
            params={
                "strategy":          "rsi-ema",
                "start_date":        req.start_date,
                "end_date":          req.end_date,
                "max_signals_per_day": max_day,
                "cooldown_bars":     cooldown,
                "sl_candles":        req.sl_candles,
                "tp_candles":        req.tp_candles,
                "starting_balance":  req.starting_balance,
                "risk_per_trade_pct": req.risk_per_trade_pct,
                "sl_atr_multiplier": sl_mult,
                "tp_atr_multiplier": tp_mult,
                "detection_lag_seconds": lag_seconds,
            },
        )

        return {
            "metrics":      safe_metrics,
            "trades":       trades_out,
            "equity_curve": equity_curve,
            "mongo_id":     mongo_id,
        }

    except Exception as exc:
        LOGGER.exception("Backtest failed")
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    finally:
        _backtest_lock.release()


# ── Backtest History (MongoDB) ────────────────────────────────────────────────
@app.get("/backtest/history")
def get_backtest_history(limit: int = 50) -> dict[str, Any]:
    """Return the last *limit* backtest summaries from MongoDB (no trade list). Up to 150 = all that
    Mongo keeps (MAX_REPORTS), so every strategy page still finds its own older runs."""
    docs = load_backtest_history(limit=max(1, min(limit, 150)))
    return {"reports": docs, "count": len(docs), "mongo_available": _MONGO_AVAILABLE}


@app.get("/backtest/history/{report_id}")
def get_backtest_report(report_id: str) -> dict[str, Any]:
    """Return a single full backtest report including all trades."""
    doc = load_backtest_report(report_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="Report not found.")
    return doc


# ── Live Signal Endpoints ─────────────────────────────────────────────────────
@app.get("/signals")
def get_live_signals(limit: int = 100) -> dict[str, Any]:
    """Return most recent live signals, newest first."""
    docs = load_live_signals(limit=min(limit, 500))
    return {"signals": docs, "count": len(docs)}


class OutcomeRequest(BaseModel):
    outcome: str          # WIN | LOSS | BREAKEVEN
    exit_price: float | None = None
    note: str | None = None


@app.patch("/signals/{signal_id}/outcome")
def mark_signal_outcome(signal_id: str, req: OutcomeRequest, request: Request) -> dict[str, Any]:
    """Mark a live signal as WIN / LOSS / BREAKEVEN by hand. Needs the placer key: an open
    endpoint let anyone fake a result (which the resolver then posts to Telegram)."""
    key = os.getenv("AUTOTRADE_PLACER_KEY", "").strip()
    given = (request.headers.get("x-placer-key") or "").strip()
    if not key or not _hmac.compare_digest(given.encode(), key.encode()):
        raise HTTPException(status_code=403, detail="bad placer key")
    valid = {"WIN", "LOSS", "BREAKEVEN"}
    outcome = req.outcome.strip().upper()
    if outcome not in valid:
        raise HTTPException(status_code=400, detail=f"outcome must be one of {valid}")
    ok = update_signal_outcome(signal_id, outcome, exit_price=req.exit_price, note=req.note)
    if not ok:
        raise HTTPException(status_code=500, detail="Failed to update signal outcome.")
    return {"status": "updated", "signal_id": signal_id, "outcome": outcome}


# ── Bot Control Endpoints ─────────────────────────────────────────────────────
@app.post("/bot/start")
def bot_start() -> dict[str, Any]:
    """Launch main.py as a subprocess. Idempotent — does nothing if already running."""
    global _bot_process, _bot_start_time
    if _use_systemd_bot():
        with _bot_lock:
            status = _service_status()
            if status["running"]:
                return {"status": "already_running", "pid": status["pid"]}
            result = _run_systemctl("start")
            if result.returncode != 0:
                detail = (result.stderr or result.stdout).strip()
                raise HTTPException(status_code=500, detail=f"Failed to start bot service: {detail}")
            status = _service_status()
            save_bot_state("running")
            LOGGER.info("[BOT] started via systemd service=%s pid=%s", BOT_SERVICE_NAME, status["pid"])
            return {"status": "started", "pid": status["pid"]}

    with _bot_lock:
        # Check if already alive
        if _bot_process is not None and _bot_process.poll() is None:
            return {"status": "already_running", "pid": _bot_process.pid}
        main_py = ROOT / "main.py"
        if not main_py.exists():
            raise HTTPException(status_code=500, detail="main.py not found in bot directory.")
        try:
            _bot_process = subprocess.Popen(
                [sys.executable, str(main_py)],
                cwd=str(ROOT),
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            _bot_start_time = time.time()
            save_bot_state("running")
            LOGGER.info("[BOT] started pid=%s", _bot_process.pid)
            return {"status": "started", "pid": _bot_process.pid}
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Failed to start bot: {exc}") from exc


@app.post("/bot/stop")
def bot_stop() -> dict[str, Any]:
    """Gracefully terminate the bot subprocess."""
    global _bot_process, _bot_start_time
    if _use_systemd_bot():
        with _bot_lock:
            status = _service_status()
            if not status["running"]:
                return {"status": "not_running"}
            result = _run_systemctl("stop")
            if result.returncode != 0:
                detail = (result.stderr or result.stdout).strip()
                raise HTTPException(status_code=500, detail=f"Failed to stop bot service: {detail}")
            save_bot_state("stopped")
            LOGGER.info("[BOT] stopped via systemd service=%s pid=%s", BOT_SERVICE_NAME, status["pid"])
            return {"status": "stopped", "pid": status["pid"]}

    with _bot_lock:
        if _bot_process is None or _bot_process.poll() is not None:
            _bot_process = None
            _bot_start_time = None
            return {"status": "not_running"}
        pid = _bot_process.pid
        try:
            _bot_process.terminate()
            try:
                _bot_process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                _bot_process.kill()
                _bot_process.wait(timeout=3)
        except Exception as exc:
            LOGGER.warning("[BOT] stop error pid=%s: %s", pid, exc)
        _bot_process = None
        _bot_start_time = None
        save_bot_state("stopped")
        LOGGER.info("[BOT] stopped pid=%s", pid)
        return {"status": "stopped", "pid": pid}


@app.get("/bot/status")
def bot_status() -> dict[str, Any]:
    """Return bot running state + log freshness for the dashboard indicator."""
    global _bot_process, _bot_start_time
    if _use_systemd_bot():
        with _bot_lock:
            status = _service_status()
            running = status["running"]
            pid = status["pid"]
            uptime_seconds = status["uptime_seconds"]
    else:
        with _bot_lock:
            running = _bot_process is not None and _bot_process.poll() is None
            pid = _bot_process.pid if running else None
            uptime_seconds = None
            # If process was started but exited by itself, clean up
            if _bot_process is not None and not running:
                exit_code = _bot_process.poll()
                _bot_process = None
                _bot_start_time = None
                LOGGER.info("[BOT] process exited exit_code=%s", exit_code)

    log_age_seconds: float | None = None
    log_mtime: float | None = None
    if LOG_PATH.exists():
        log_mtime = os.path.getmtime(LOG_PATH)
        log_age_seconds = round(time.time() - log_mtime, 1)

    if not _use_systemd_bot() and running and _bot_start_time is not None:
        uptime_seconds = round(time.time() - _bot_start_time, 0)

    return {
        "running": running,
        "pid": pid,
        "uptime_seconds": uptime_seconds,
        "log_age_seconds": log_age_seconds,
        "log_mtime": log_mtime,
    }


# ── Startup: auto-resume bot if it was running before ────────────────────────
@app.on_event("startup")
async def _init_candle_engine() -> None:
    """Start the multi-TF candle engine on server startup."""
    global _stream_engine
    if not _ENGINE_AVAILABLE:
        LOGGER.warning("[ENGINE] candle engine not available — chart stream disabled")
        return
    try:
        engine = OandaStreamEngine.from_env()
        if not engine.api_key:
            LOGGER.warning("[ENGINE] OANDA_API_KEY not set — stream disabled")
            return
        loop = asyncio.get_event_loop()
        await engine.start(loop)
        _stream_engine = engine
        LOGGER.info("[ENGINE] candle engine started")
    except Exception as exc:
        LOGGER.error("[ENGINE] startup failed: %s", exc)

    # ── Start Binance ETH engine only when explicitly enabled ──
    global _binance_engine, _rsi_eth
    if not ENABLE_BINANCE_ETH:
        LOGGER.info("[BINANCE] ETH engine disabled by config (set ENABLE_BINANCE_ETH=true to enable)")
        _binance_engine = None
        _rsi_eth = None
    elif _BINANCE_AVAILABLE:
        try:
            _binance_engine = BinanceCandleEngine.from_env()
            loop = asyncio.get_event_loop()
            await _binance_engine.start(loop)
            LOGGER.info("[BINANCE] ETH candle engine started")

            # Start RSI EMA ETH strategy
            if _RSI_ETH_AVAILABLE and _binance_engine:
                _rsi_eth = _RsiEthSignal(_binance_engine)
                await _rsi_eth.initialize()
                LOGGER.info("[RSI-ETH] strategy started")

        except Exception as exc:
            LOGGER.error("[BINANCE] startup failed: %s", exc)
            _binance_engine = None


@app.on_event("startup")
async def _auto_resume_bot() -> None:
    """If MongoDB says the bot should be running, start it automatically."""
    try:
        intent = load_bot_state()
        if intent != "running":
            LOGGER.info("[BOT] startup: last intent=%s — not auto-starting", intent)
            return
        LOGGER.info("[BOT] startup: MongoDB intent=running — auto-starting bot")
        if _use_systemd_bot():
            status = _service_status()
            if status["running"]:
                LOGGER.info("[BOT] startup: already running pid=%s", status["pid"])
                return
            result = _run_systemctl("start")
            if result.returncode == 0:
                LOGGER.info("[BOT] startup: auto-start via systemd OK")
            else:
                LOGGER.warning("[BOT] startup: systemctl start failed: %s", (result.stderr or result.stdout).strip())
        else:
            global _bot_process, _bot_start_time
            with _bot_lock:
                if _bot_process is not None and _bot_process.poll() is None:
                    LOGGER.info("[BOT] startup: subprocess already running pid=%s", _bot_process.pid)
                    return
                main_py = ROOT / "main.py"
                if main_py.exists():
                    _bot_process = subprocess.Popen(
                        [sys.executable, str(main_py)],
                        cwd=str(ROOT),
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
                    _bot_start_time = time.time()
                    LOGGER.info("[BOT] startup: auto-start subprocess pid=%s", _bot_process.pid)
    except Exception as exc:
        LOGGER.warning("[BOT] startup auto-resume failed: %s", exc)

    # Auto-resume ETH strategies from MongoDB
    try:
        if _rsi_eth is not None:
            rsi_eth_intent = load_strategy_state("rsi-eth")
            if rsi_eth_intent == "running":
                if _rsi_eth._paused:
                    await _rsi_eth.resume()
                    LOGGER.info("[RSI-ETH] auto-resumed from MongoDB state")
            else:
                # Default: start paused — user must click Start
                if _rsi_eth._initialized and not _rsi_eth._paused:
                    _rsi_eth.stop()
                    LOGGER.info("[RSI-ETH] stopped on startup (last intent=%s)", rsi_eth_intent)
    except Exception as exc:
        LOGGER.warning("[ETH] startup auto-resume failed: %s", exc)


# ── Chart API ────────────────────────────────────────────────────────────────
# H4 / D / W are not kept by the stream engine: they always come straight from OANDA.
_CHART_GRAN_MAP = {"M1": "M1", "M5": "M5", "M15": "M15", "M30": "M30", "H1": "H1", "H4": "H4", "D": "D", "W": "W"}
_OANDA_MAX_COUNT = 5000


def _chart_oanda_config() -> tuple[str, str]:
    """Return (api_key, base_url_no_slash) for chart OANDA calls."""
    api_key = os.getenv("OANDA_API_KEY", "").strip()
    raw_url = os.getenv("OANDA_API_URL", "").strip()
    env = os.getenv("OANDA_ENV", "practice").strip().lower()
    if raw_url:
        base = raw_url.rstrip("/")
        if "/v3" not in base:
            base += "/v3"
    elif env == "live":
        base = "https://api-fxtrade.oanda.com/v3"
    else:
        base = "https://api-fxpractice.oanda.com/v3"
    return api_key, base


def _fetch_chart_candles(granularity: str, count: int) -> list[dict[str, Any]]:
    """
    Fetch OANDA candles (including the latest incomplete one) for chart display.
    Returns list of {time (unix seconds), open, high, low, close, complete}.
    """
    api_key, base_url = _chart_oanda_config()
    if not api_key:
        raise HTTPException(status_code=500, detail="OANDA_API_KEY not configured.")
    gran = _CHART_GRAN_MAP.get(granularity.upper(), "M5")
    url = f"{base_url}/instruments/XAU_USD/candles?price=M&granularity={gran}&count={count}"
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Accept-Datetime-Format": "RFC3339",
        "User-Agent": "SEAN0-ALGO-V1/1.0",
    }
    ssl_ctx = _ssl.create_default_context()
    req = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=15, context=ssl_ctx) as resp:
            payload = _json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            raise HTTPException(status_code=401, detail="Invalid OANDA API Key.")
        raise HTTPException(status_code=502, detail=f"OANDA error: {exc.code}")
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"OANDA unreachable: {exc}")

    candles: list[dict[str, Any]] = []
    for c in payload.get("candles", []):
        mid = c.get("mid") or c.get("bid") or c.get("ask") or {}
        if not mid:
            continue
        ts_unix = int(pd.Timestamp(c["time"]).timestamp())
        candles.append({
            "time":     ts_unix,
            "open":     float(mid.get("o", 0)),
            "high":     float(mid.get("h", 0)),
            "low":      float(mid.get("l", 0)),
            "close":    float(mid.get("c", 0)),
            "complete": bool(c.get("complete", False)),
        })
    return candles


@app.get("/api/candles")
def get_chart_candles(granularity: str = "M5", count: int = 200) -> dict[str, Any]:
    """Historical candles — tries engine cache first, falls back to direct OANDA fetch."""
    count = min(max(count, 10), 12000)
    gran = granularity.upper()
    if gran not in _CHART_GRAN_MAP:
        # Was a 500 (KeyError in the engine store) for H4 / D, and the direct fetch silently fell back to M5.
        raise HTTPException(status_code=400, detail=f"timeframe must be one of {sorted(_CHART_GRAN_MAP)}")

    # Serve from engine cache if available and populated (the engine keeps M1 / M5 / M15 / H1 only)
    if _stream_engine is not None and gran in _TF_MAP:
        cached = _stream_engine.store.get_all(gran)
        if cached:
            return {"candles": cached[-count:], "granularity": gran, "source": "engine"}

    # Fallback: direct OANDA fetch (OANDA answers at most 5000 candles)
    all_candles = _fetch_chart_candles(gran, min(count + 2, _OANDA_MAX_COUNT))
    complete = [c for c in all_candles if c["complete"]]
    return {"candles": complete[-count:], "granularity": gran, "source": "direct"}


@app.get("/api/candles/{timeframe}")
def get_chart_candles_tf(timeframe: str, count: int = 200) -> dict[str, Any]:
    """Historical candles for a specific timeframe (M1/M5/M15/H1)."""
    return get_chart_candles(granularity=timeframe, count=count)


@app.get("/api/stream/{timeframe}")
async def stream_candle_updates(timeframe: str) -> StreamingResponse:
    """
    SSE endpoint for real-time candle updates.
    timeframe: M1 | M5 | M15 | H1 | all
    Events: init, tick, candle, status, heartbeat
    """
    tf = timeframe.upper()
    valid = {"M1", "M5", "M15", "H1", "ALL"}
    if tf not in valid:
        raise HTTPException(status_code=400, detail=f"timeframe must be one of {valid}")

    if _stream_engine is None:
        # Engine not available — fall back to polling SSE (original behaviour)
        return await _polling_sse_fallback(timeframe)

    sub_id, queue = _stream_engine.subscribe()

    async def event_gen():
        try:
            # Send init with stored historical candles immediately
            if _stream_engine._history_loaded:
                # Cap the init to the last ~800 bars per TF — the full store is
                # ~2000 bars (7d M5) = a heavy first payload; 800 is plenty and
                # matches the chart's initial fetch.
                if tf == "ALL":
                    init_payload = {t: _stream_engine.store.get_all(t)[-800:] for t in _TF_MAP}
                else:
                    init_payload = {tf: _stream_engine.store.get_all(tf)[-800:]}
                yield f"data: {_json.dumps({'type': 'init', 'candles': init_payload})}\n\n"

            # Also send current stream status
            yield f"data: {_json.dumps({'type': 'status', 'status': _stream_engine.stream_status})}\n\n"

            heartbeat_at = time.time()
            while True:
                try:
                    payload_str = await asyncio.wait_for(queue.get(), timeout=15.0)
                    msg = _json.loads(payload_str)

                    # Filter by requested timeframe
                    if tf != "ALL":
                        msg_tf = msg.get("timeframe")
                        if msg_tf and msg_tf != tf:
                            continue  # skip other TF candle events
                        if msg.get("type") == "tick" and "candles" in msg:
                            # Keep only the requested TF's current candle
                            msg = dict(msg)
                            msg["candles"] = {tf: msg["candles"].get(tf)}

                    yield f"data: {payload_str if tf == 'ALL' else _json.dumps(msg)}\n\n"

                    # Heartbeat every 30s to keep connection alive
                    if time.time() - heartbeat_at > 30:
                        yield f"data: {_json.dumps({'type': 'heartbeat', 'time': time.time()})}\n\n"
                        heartbeat_at = time.time()

                except asyncio.TimeoutError:
                    yield f"data: {_json.dumps({'type': 'heartbeat', 'time': time.time()})}\n\n"
                    heartbeat_at = time.time()

        finally:
            _stream_engine.unsubscribe(sub_id)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"},
    )


async def _polling_sse_fallback(granularity: str) -> StreamingResponse:
    """Original polling-based SSE when engine is unavailable."""
    gran = _CHART_GRAN_MAP.get(granularity.upper(), "M5")

    async def event_gen():
        while True:
            try:
                candles = await asyncio.to_thread(_fetch_chart_candles, gran, 3)
                for c in candles[-2:]:
                    yield f"data: {_json.dumps({'type': 'tick', 'timeframe': gran, 'candles': {gran: c}})}\n\n"
            except Exception as exc:
                yield f"data: {_json.dumps({'type': 'error', 'detail': str(exc)})}\n\n"
            await asyncio.sleep(3)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.get("/api/stream")
async def stream_chart_candles(granularity: str = "M5") -> StreamingResponse:
    """
    SSE endpoint — pushes the latest 2 candles every 3 seconds so the frontend
    can update the current in-progress candle in real time.
    """
    gran = _CHART_GRAN_MAP.get(granularity.upper(), "M5")

    async def event_gen():
        while True:
            try:
                candles = await asyncio.to_thread(_fetch_chart_candles, gran, 3)
                # Send last complete + latest (possibly incomplete) candle
                for c in candles[-2:]:
                    yield f"data: {_json.dumps(c)}\n\n"
            except Exception as exc:
                yield f"data: {_json.dumps({'error': str(exc)})}\n\n"
            await asyncio.sleep(3)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )


# ─────────────────────────────────────────────────────────────────────────────
# LIVE PRICE — lightweight snapshot from the OANDA stream engine
# (replaces the deprecated /api/xau-scalp/status endpoint that page headers
#  used to poll for live XAU/USD price)
# ─────────────────────────────────────────────────────────────────────────────

@app.get("/api/live/price", tags=["live"])
def api_live_price() -> dict[str, Any]:
    """Latest XAU/USD price + timestamp (from the M1 candle stream)."""
    if _stream_engine is None:
        return {"price": None, "time": None, "initialized": False}
    try:
        last = _stream_engine.store.get_latest("M1")  # O(1) — no full-deque copy
        if not last:
            return {"price": None, "time": None, "initialized": False}
        return {
            "price": float(last.get("close", 0.0)),
            "time": int(last.get("time", 0)),
            "initialized": True,
        }
    except Exception as exc:
        LOGGER.warning("[LIVE_PRICE] error: %s", exc)
        return {"price": None, "time": None, "initialized": False}


# ─────────────────────────────────────────────────────────────────────────────
# VWAP + SUPERTREND STRATEGY — API Routes
# Backtest only for now. Live bot deploys in a follow-up (separate systemd svc).
# ─────────────────────────────────────────────────────────────────────────────

@app.post("/api/vwap-st/backtest", tags=["vwap-st"])
def vwap_st_backtest(req: VwapStBacktestRequest) -> dict[str, Any]:
    """Run the VWAP + Supertrend strategy over historical M5 XAUUSD candles."""
    if not _VWAP_ST_AVAILABLE:
        raise HTTPException(status_code=503, detail="VWAP+ST strategy module not available.")
    if not _backtest_lock.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="A backtest is already running. Please wait.")
    try:
        now_utc       = pd.Timestamp.now(tz="UTC")
        today         = now_utc.normalize()
        yesterday_end = today - pd.Timedelta(seconds=1)

        if req.start_date:
            start_utc = pd.Timestamp(req.start_date).tz_localize("UTC")
        else:
            start_utc = today - pd.Timedelta(days=60)

        if req.end_date:
            end_utc = pd.Timestamp(req.end_date).tz_localize("UTC") + pd.Timedelta(days=1)
        else:
            end_utc = yesterday_end
        end_utc = min(end_utc, yesterday_end)

        if end_utc <= start_utc:
            return {"error": "End date must be after start date.", "metrics": {}, "trades": [], "equity_curve": []}

        risk_frac = max(0.005, min(0.05, req.risk_per_trade_pct / 100.0))
        lag_seconds = max(0.0, min(300.0, float(req.detection_lag_seconds or 0.0)))
        if lag_seconds:
            LOGGER.info("VWAP+ST backtest detection-lag ON: %.0fs (honest M1 fill)", lag_seconds)

        # Detection-lag stress (shared engine global, restored after the run)
        from backtests import backtest_forex_engine as _bt_engine  # noqa: PLC0415
        _orig_lag = getattr(_bt_engine, "DETECTION_LAG_POINTS", 0.0)
        _bt_engine.DETECTION_LAG_POINTS = max(0.0, float(getattr(req, "detection_lag_points", 0.0) or 0.0))
        try:
            trades_df, metrics, equity_curve = _vwap_st_run_backtest(
                start_utc         = start_utc,
                end_utc           = end_utc,
                starting_balance  = req.starting_balance,
                risk_per_trade    = risk_frac,
                st_period         = req.st_period,
                st_mult           = req.st_mult,
                sl_atr_multiplier = req.sl_atr,
                tp_atr_multiplier = req.tp_atr,
                max_hold_bars     = req.max_hold_bars,
                detection_lag_seconds = lag_seconds,
            )
        finally:
            _bt_engine.DETECTION_LAG_POINTS = _orig_lag

        trades_out: list[dict[str, Any]] = []
        if not trades_df.empty:
            for row in trades_df.fillna("").to_dict(orient="records"):
                for k in ("timestamp", "entry_timestamp", "exit_timestamp"):
                    if k in row and not isinstance(row[k], str):
                        row[k] = str(row[k])[:19]
                trades_out.append({k: _safe_num(v) if not isinstance(v, str) else v for k, v in row.items()})

        metrics_out = {k: _safe_num(v) for k, v in metrics.items()}

        LOGGER.info(
            "VWAP+ST backtest complete  trades=%s  win_rate=%.1f%%  balance=$%.2f",
            metrics_out.get("total_trades", 0),
            metrics_out.get("win_rate", 0.0) or 0.0,
            metrics_out.get("ending_balance", 0.0) or 0.0,
        )

        mongo_id = save_backtest_report(
            metrics=metrics_out,
            trades=trades_out,
            equity_curve=equity_curve,
            params={
                "strategy":           "vwap-st",
                "start_date":         req.start_date,
                "end_date":           req.end_date,
                "starting_balance":   req.starting_balance,
                "risk_per_trade_pct": req.risk_per_trade_pct,
                "st_period":          req.st_period,
                "st_mult":            req.st_mult,
                "sl_atr":             req.sl_atr,
                "tp_atr":             req.tp_atr,
                "max_hold_bars":      req.max_hold_bars,
                "detection_lag_seconds": lag_seconds,
            },
        )

        return {
            "metrics":      metrics_out,
            "trades":       trades_out,
            "equity_curve": equity_curve,
            "mongo_id":     mongo_id,
        }

    except Exception as exc:
        LOGGER.error("VWAP+ST backtest error: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    finally:
        _backtest_lock.release()


# ── Crypto (BTC / ETH / SOL): Coinbase live display + Binance mirror history ──
def _crypto_candles_payload(key: str, timeframe: str, count: int, *, live_last: bool = True) -> dict[str, Any]:
    fetcher = _crypto_fetchers[key]
    count = min(max(int(count), 10), 1500)
    # Live chart display uses Coinbase candles (fast). The newest /candles bar
    # still lags a little, so overlay the real-time /ticker onto the in-progress
    # (last) candle's close/high/low — that's what makes the chart tick live.
    df = fetcher.fetch_display_candles(timeframe, count + 2)
    candles = [
        {
            "time": int(pd.Timestamp(r["timestamp"]).timestamp()),
            "open": float(r["open"]),
            "high": float(r["high"]),
            "low": float(r["low"]),
            "close": float(r["close"]),
            "volume": float(r["volume"]),
            "complete": True,
        }
        for _, r in df.iterrows()
    ]
    if candles:
        candles[-1]["complete"] = False   # the newest bar is still forming
    if live_last and candles:
        try:
            spot = float(_crypto_spot_cached(key).get("price") or 0)
            if spot > 0:
                last = candles[-1]
                last["close"] = spot
                last["high"] = max(last["high"], spot)
                last["low"] = min(last["low"], spot)
        except Exception:  # noqa: BLE001
            pass
    return {"candles": candles[-count:], "granularity": timeframe.upper(), "source": "coinbase", "symbol": fetcher.display_symbol}


def _crypto_candles_cached(key: str, timeframe: str, count: int, *, live_last: bool = True) -> dict[str, Any]:
    # Clamp BEFORE building the cache key: a raw ?count= in the key let every new value add a
    # cache entry (and a lock) that is never removed.
    count = min(max(int(count), 10), 1500)
    return _crypto_cached(("candles", key, timeframe.upper(), int(count), bool(live_last)), _CRYPTO_CANDLES_TTL_S,
                          lambda: _crypto_candles_payload(key, timeframe, count, live_last=live_last))


def _btc_candles_payload(timeframe: str, count: int, *, live_last: bool = True) -> dict[str, Any]:
    return _crypto_candles_cached("BTC", timeframe, count, live_last=live_last)


@app.get("/api/crypto/symbols", tags=["crypto"])
def api_crypto_symbols() -> dict[str, Any]:
    """The crypto pairs the engine knows (chart feeds + live bots)."""
    return {
        "symbols": [
            {"key": k, **spec, "service": CRYPTO_BOT_SERVICES.get(k, ("", "", ""))[1]}
            for k, spec in _CRYPTO_SYMBOLS.items()
        ]
    }


@app.get("/api/crypto/{symbol}/price", tags=["crypto"])
def api_crypto_price(symbol: str) -> dict[str, Any]:
    key = _crypto_key_or_404(symbol)
    if not _BTC_AVAILABLE:
        raise HTTPException(status_code=503, detail="Crypto data source unavailable.")
    try:
        snap = _crypto_spot_cached(key)  # Coinbase (fast, matches TradingView); shared 1 s cache
        return {
            "price": float(snap["price"]),
            "time": int(pd.Timestamp(snap["time"]).timestamp()),
            "initialized": True,
            "symbol": _crypto_fetchers[key].display_symbol,
        }
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"{key} price fetch failed: {exc}") from exc


def _crypto_tf_or_404(timeframe: str) -> None:
    try:
        _BtcFetcher._interval(timeframe)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=404,
                            detail=f"unsupported timeframe {timeframe!r} (M1 M5 M15 M30 H1 H4 D)") from exc


@app.get("/api/crypto/{symbol}/candles/{timeframe}", tags=["crypto"])
def api_crypto_candles(symbol: str, timeframe: str, count: int = 300) -> dict[str, Any]:
    key = _crypto_key_or_404(symbol)
    if not _BTC_AVAILABLE:
        raise HTTPException(status_code=503, detail="Crypto data source unavailable.")
    _crypto_tf_or_404(timeframe)
    try:
        return _crypto_candles_cached(key, timeframe, count)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"{key} candles fetch failed: {exc}") from exc


@app.get("/api/crypto/{symbol}/stream/{timeframe}", tags=["crypto"])
async def api_crypto_stream(symbol: str, timeframe: str) -> StreamingResponse:
    key = _crypto_key_or_404(symbol)
    if not _BTC_AVAILABLE:
        raise HTTPException(status_code=503, detail="Crypto data source unavailable.")
    try:
        _crypto_fetchers[key]._interval(timeframe)   # unknown tf -> 404 now, not an error event every 2 s forever
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=404, detail=f"unsupported timeframe {timeframe!r}") from exc

    async def event_gen():
        while True:
            try:
                payload = await asyncio.to_thread(_crypto_candles_cached, key, timeframe, 3)
                for c in payload["candles"][-2:]:
                    yield f"data: {_json.dumps({'type': 'candle', 'candle': c})}\n\n"
            except Exception as exc:  # noqa: BLE001
                yield f"data: {_json.dumps({'type': 'error', 'detail': str(exc)})}\n\n"
            await asyncio.sleep(2)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"},
    )


@app.get("/api/btc/price", tags=["btc"])
def api_btc_price() -> dict[str, Any]:
    if not _BTC_AVAILABLE or _btc_fetcher is None:
        raise HTTPException(status_code=503, detail="BTC data source unavailable.")
    try:
        snap = _btc_fetcher.fetch_spot_price()  # Coinbase (fast, matches TradingView)
        return {
            "price": float(snap["price"]),
            "time": int(pd.Timestamp(snap["time"]).timestamp()),
            "initialized": True,
            "symbol": "BTCUSD",
        }
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"BTC price fetch failed: {exc}") from exc


@app.get("/api/btc/candles/{timeframe}", tags=["btc"])
def api_btc_candles(timeframe: str, count: int = 300) -> dict[str, Any]:
    if not _BTC_AVAILABLE or _btc_fetcher is None:
        raise HTTPException(status_code=503, detail="BTC data source unavailable.")
    _crypto_tf_or_404(timeframe)
    try:
        return _btc_candles_payload(timeframe, count)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"BTC candles fetch failed: {exc}") from exc


@app.get("/api/btc/stream/{timeframe}", tags=["btc"])
async def api_btc_stream(timeframe: str) -> StreamingResponse:
    if _BTC_AVAILABLE:
        _crypto_tf_or_404(timeframe)

    async def event_gen():
        while True:
            try:
                payload = await asyncio.to_thread(_btc_candles_payload, timeframe, 3)
                for c in payload["candles"][-2:]:
                    yield f"data: {_json.dumps({'type': 'candle', 'candle': c})}\n\n"
            except Exception as exc:  # noqa: BLE001
                yield f"data: {_json.dumps({'type': 'error', 'detail': str(exc)})}\n\n"
            await asyncio.sleep(2)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"},
    )


def _crypto_backtest(key: str, req: BacktestRequest) -> dict[str, Any]:
    """RSI EMA strategy over a crypto pair's M5 candles. BTC uses the live bot's
    12-18 UTC session filter (re-added 2026-12-09) so backtest == live; ETH/SOL 24/7."""
    if not _BTC_AVAILABLE:
        raise HTTPException(status_code=503, detail="BTC strategy module not available.")
    if not _backtest_lock.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="A backtest is already running. Please wait.")
    try:
        from backtests import backtest_forex_engine as engine  # noqa: PLC0415

        sl_mult, tp_mult = _atr_mults(req)
        max_day, cooldown = _crypto_risk_limits(key)

        now_utc = pd.Timestamp.now(tz="UTC")
        today = now_utc.normalize()
        start_utc = engine.parse_date_utc(req.start_date) if req.start_date else (today - pd.Timedelta(days=30))
        end_utc = engine.parse_date_utc(req.end_date, inclusive_end=True) if req.end_date else today
        end_utc = min(end_utc, now_utc.floor("5min"))  # BTC trades 'today' too (24/7)
        if end_utc <= start_utc:
            return {"error": "End date must be after start date.", "metrics": {}, "trades": [], "equity_curve": []}

        orig_sl = engine.STOP_LOSS_ATR_MULTIPLIER
        orig_tp = engine.TAKE_PROFIT_ATR_MULTIPLIER
        orig_lag = getattr(engine, "DETECTION_LAG_POINTS", 0.0)
        engine.STOP_LOSS_ATR_MULTIPLIER = sl_mult
        engine.TAKE_PROFIT_ATR_MULTIPLIER = tp_mult
        engine.DETECTION_LAG_POINTS = max(0.0, float(getattr(req, "detection_lag_points", 0.0) or 0.0))

        risk_fraction = max(0.01, min(0.10, req.risk_per_trade_pct / 100.0))
        lag_seconds = max(0.0, min(300.0, float(req.detection_lag_seconds or 0.0)))
        try:
            trades_df, metrics, equity_curve = _btc_run_backtest(
                symbol=key,
                start_utc=start_utc,
                end_utc=end_utc,
                starting_balance=req.starting_balance,
                risk_per_trade=risk_fraction,
                detection_lag_seconds=lag_seconds,
                session_filter=(key == "BTC"),
                max_signals_per_day=max_day,
                cooldown_bars=cooldown,
            )
        except RuntimeError as exc:
            if "candles" not in str(exc):
                raise
            # no price history for that range (e.g. before the coin listed): a clear message, not a 500
            return {"error": f"No {key} price data for that date range.", "metrics": {}, "trades": [],
                    "equity_curve": []}
        finally:
            engine.STOP_LOSS_ATR_MULTIPLIER = orig_sl
            engine.TAKE_PROFIT_ATR_MULTIPLIER = orig_tp
            engine.DETECTION_LAG_POINTS = orig_lag

        trades_out: list[dict[str, Any]] = []
        if not trades_df.empty:
            for row in trades_df.fillna("").to_dict(orient="records"):
                for k in ("timestamp", "entry_timestamp", "exit_timestamp"):
                    if k in row and not isinstance(row[k], str):
                        row[k] = str(row[k])[:19]
                trades_out.append({k: _safe_num(v) if not isinstance(v, str) else v for k, v in row.items()})
        metrics_out = {k: _safe_num(v) for k, v in metrics.items()}

        LOGGER.info(
            "%s backtest complete  trades=%s  win_rate=%.1f%%  balance=$%.2f",
            key,
            metrics_out.get("total_trades", 0),
            metrics_out.get("win_rate", 0.0) or 0.0,
            metrics_out.get("ending_balance", 0.0) or 0.0,
        )

        mongo_id = save_backtest_report(
            metrics=metrics_out,
            trades=trades_out,
            equity_curve=equity_curve,
            params={
                "strategy": f"rsi-{key.lower()}",
                "symbol": key,
                "start_date": req.start_date,
                "end_date": req.end_date,
                "max_signals_per_day": max_day,
                "cooldown_bars": cooldown,
                "sl_candles": req.sl_candles,
                "tp_candles": req.tp_candles,
                "starting_balance": req.starting_balance,
                "risk_per_trade_pct": req.risk_per_trade_pct,
                "sl_atr_multiplier": sl_mult,
                "tp_atr_multiplier": tp_mult,
                "detection_lag_seconds": lag_seconds,
            },
        )

        return {"metrics": metrics_out, "trades": trades_out, "equity_curve": equity_curve, "mongo_id": mongo_id}

    except HTTPException:
        raise
    except Exception as exc:
        LOGGER.error("%s backtest error: %s", key, exc, exc_info=True)
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    finally:
        _backtest_lock.release()


@app.post("/api/btc/backtest", tags=["btc"])
def api_btc_backtest(req: BacktestRequest) -> dict[str, Any]:
    """RSI EMA backtest on BTC (alias of /api/crypto/BTC/backtest)."""
    return _crypto_backtest("BTC", req)


@app.post("/api/crypto/{symbol}/backtest", tags=["crypto"])
def api_crypto_backtest(symbol: str, req: BacktestRequest) -> dict[str, Any]:
    """RSI EMA backtest on BTC / ETH / SOL (M5 + M15 trend, Binance mirror history)."""
    return _crypto_backtest(_crypto_key_or_404(symbol), req)


@app.post("/api/macd-gold/backtest", tags=["macd-gold"])
def api_macd_gold_backtest(req: BacktestRequest) -> dict[str, Any]:
    """Gold MACD day-trade strategy over XAUUSD H1 (MACD cross in EMA200 trend, RR 1:2)."""
    if not _MACD_GOLD_AVAILABLE:
        raise HTTPException(status_code=503, detail="MACD gold strategy module not available.")
    if not _backtest_lock.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="A backtest is already running. Please wait.")
    try:
        from backtests import backtest_forex_engine as engine  # noqa: PLC0415

        now_utc = pd.Timestamp.now(tz="UTC")
        today = now_utc.normalize()
        start_utc = engine.parse_date_utc(req.start_date) if req.start_date else (today - pd.Timedelta(days=60))
        end_utc = engine.parse_date_utc(req.end_date, inclusive_end=True) if req.end_date else today
        end_utc = min(end_utc, now_utc.floor("5min"))   # a future 'to' made OANDA drop the last 14-day window
        if end_utc <= start_utc:
            return {"error": "End date must be after start date.", "metrics": {}, "trades": [], "equity_curve": []}

        risk_fraction = max(0.01, min(0.10, req.risk_per_trade_pct / 100.0))
        trades_df, metrics, equity_curve = _macd_gold_run_backtest(
            start_utc=start_utc,
            end_utc=end_utc,
            starting_balance=req.starting_balance,
            risk_per_trade=risk_fraction,
        )

        trades_out: list[dict[str, Any]] = []
        if not trades_df.empty:
            for row in trades_df.fillna("").to_dict(orient="records"):
                trades_out.append({k: _safe_num(v) if not isinstance(v, str) else v for k, v in row.items()})
        metrics_out = {k: _safe_num(v) for k, v in metrics.items()}

        LOGGER.info(
            "MACD gold backtest complete  trades=%s  win_rate=%.1f%%  balance=$%.2f",
            metrics_out.get("total_trades", 0),
            metrics_out.get("win_rate", 0.0) or 0.0,
            metrics_out.get("ending_balance", 0.0) or 0.0,
        )

        mongo_id = save_backtest_report(
            metrics=metrics_out,
            trades=trades_out,
            equity_curve=equity_curve,
            params={
                "strategy": "macd-gold",
                "start_date": req.start_date,
                "end_date": req.end_date,
                "starting_balance": req.starting_balance,
                "risk_per_trade_pct": req.risk_per_trade_pct,
            },
        )

        return {"metrics": metrics_out, "trades": trades_out, "equity_curve": equity_curve, "mongo_id": mongo_id}

    except HTTPException:
        raise
    except Exception as exc:
        LOGGER.error("MACD gold backtest error: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    finally:
        _backtest_lock.release()


@app.post("/api/bot/btc-rsi-ema/start", tags=["bot"])
def api_btc_bot_start() -> dict[str, Any]:
    """Start the BTC RSI EMA live signal bot (systemctl start btc-rsi-ema.service)."""
    if not SYSTEMCTL_PATH:
        raise HTTPException(status_code=500, detail="systemctl not available on this host")
    result = _run_systemctl_named(BTC_RSI_EMA_SERVICE_NAME, "start")
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip() or "systemctl start failed"
        raise HTTPException(status_code=500, detail=detail)
    save_strategy_state("btc-rsi-ema", "running")
    LOGGER.info("[BOT] btc-rsi-ema started")
    return {"status": "started", "message": "BTC RSI EMA live bot started"}


@app.post("/api/bot/btc-rsi-ema/stop", tags=["bot"])
def api_btc_bot_stop() -> dict[str, Any]:
    """Stop the BTC RSI EMA live signal bot (systemctl stop btc-rsi-ema.service)."""
    if not SYSTEMCTL_PATH:
        raise HTTPException(status_code=500, detail="systemctl not available on this host")
    result = _run_systemctl_named(BTC_RSI_EMA_SERVICE_NAME, "stop")
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip() or "systemctl stop failed"
        raise HTTPException(status_code=500, detail=detail)
    save_strategy_state("btc-rsi-ema", "stopped")
    LOGGER.info("[BOT] btc-rsi-ema stopped")
    return {"status": "stopped", "message": "BTC RSI EMA live bot stopped"}


def _crypto_bot_control(key: str, action: str) -> dict[str, Any]:
    """start/stop a crypto RSI EMA bot (systemd unit per symbol)."""
    if not SYSTEMCTL_PATH:
        raise HTTPException(status_code=500, detail="systemctl not available on this host")
    unit, state_id, label = CRYPTO_BOT_SERVICES[key]
    result = _run_systemctl_named(unit, action)
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip() or f"systemctl {action} failed"
        raise HTTPException(status_code=500, detail=detail)
    save_strategy_state(state_id, "running" if action == "start" else "stopped")
    LOGGER.info("[BOT] %s %s", state_id, "started" if action == "start" else "stopped")
    return {"status": "started" if action == "start" else "stopped", "message": f"{label} live bot {'started' if action == 'start' else 'stopped'}"}


@app.post("/api/bot/eth-rsi-ema/start", tags=["bot"])
def api_eth_bot_start() -> dict[str, Any]:
    return _crypto_bot_control("ETH", "start")


@app.post("/api/bot/eth-rsi-ema/stop", tags=["bot"])
def api_eth_bot_stop() -> dict[str, Any]:
    return _crypto_bot_control("ETH", "stop")


@app.post("/api/bot/sol-rsi-ema/start", tags=["bot"])
def api_sol_bot_start() -> dict[str, Any]:
    return _crypto_bot_control("SOL", "start")


@app.post("/api/bot/sol-rsi-ema/stop", tags=["bot"])
def api_sol_bot_stop() -> dict[str, Any]:
    return _crypto_bot_control("SOL", "stop")


def _nyorb_bot_control(key: str, action: str) -> dict[str, Any]:
    if not SYSTEMCTL_PATH:
        raise HTTPException(status_code=500, detail="systemctl not available on this host")
    if key not in NYORB_BOT_SERVICES:
        raise HTTPException(status_code=404, detail=f"no NY range bot for {key}")
    unit, state_id, label = NYORB_BOT_SERVICES[key]
    result = _run_systemctl_named(unit, action)
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip() or f"systemctl {action} failed"
        raise HTTPException(status_code=500, detail=detail)
    save_strategy_state(state_id, "running" if action == "start" else "stopped")
    LOGGER.info("[BOT] %s %s", state_id, action)
    return {"status": "started" if action == "start" else "stopped", "message": f"{label} bot {'started' if action == 'start' else 'stopped'}"}


@app.post("/api/bot/nyorb-eth/start", tags=["bot"])
def api_nyorb_eth_start() -> dict[str, Any]:
    return _nyorb_bot_control("ETH", "start")


@app.post("/api/bot/nyorb-eth/stop", tags=["bot"])
def api_nyorb_eth_stop() -> dict[str, Any]:
    return _nyorb_bot_control("ETH", "stop")


def _orb_cfd_bot_control(market: str, action: str) -> dict[str, Any]:
    if not SYSTEMCTL_PATH:
        raise HTTPException(status_code=500, detail="systemctl not available on this host")
    unit, state_id, label = ORB_CFD_BOT_SERVICES[market]
    result = _run_systemctl_named(unit, action)
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip() or f"systemctl {action} failed"
        raise HTTPException(status_code=500, detail=detail)
    save_strategy_state(state_id, "running" if action == "start" else "stopped")
    LOGGER.info("[BOT] %s %s", state_id, action)
    return {"status": "started" if action == "start" else "stopped", "message": f"{label} bot {'started' if action == 'start' else 'stopped'}"}


@app.post("/api/bot/orb-nas/start", tags=["bot"])
def api_orb_nas_start() -> dict[str, Any]:
    return _orb_cfd_bot_control("NAS", "start")


@app.post("/api/bot/orb-nas/stop", tags=["bot"])
def api_orb_nas_stop() -> dict[str, Any]:
    return _orb_cfd_bot_control("NAS", "stop")


@app.post("/api/bot/orb-oil/start", tags=["bot"])
def api_orb_oil_start() -> dict[str, Any]:
    return _orb_cfd_bot_control("OIL", "start")


@app.post("/api/bot/orb-oil/stop", tags=["bot"])
def api_orb_oil_stop() -> dict[str, Any]:
    return _orb_cfd_bot_control("OIL", "stop")


def _smc_alert_control(action: str) -> dict[str, Any]:
    if not SYSTEMCTL_PATH:
        raise HTTPException(status_code=500, detail="systemctl not available on this host")
    result = _run_systemctl_named(SMC_ALERT_SERVICE_NAME, action)
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip() or f"systemctl {action} failed"
        raise HTTPException(status_code=500, detail=detail)
    save_strategy_state("smc-alert", "running" if action == "start" else "stopped")
    LOGGER.info("[BOT] smc-alert %s", action)
    return {"status": "started" if action == "start" else "stopped", "message": f"Gold SMC alerts {'started' if action == 'start' else 'stopped'}"}


@app.post("/api/bot/smc-alert/start", tags=["bot"])
def api_smc_alert_start() -> dict[str, Any]:
    return _smc_alert_control("start")


@app.post("/api/bot/smc-alert/stop", tags=["bot"])
def api_smc_alert_stop() -> dict[str, Any]:
    return _smc_alert_control("stop")


def _vwap_scalp_control(action: str) -> dict[str, Any]:
    if not SYSTEMCTL_PATH:
        raise HTTPException(status_code=500, detail="systemctl not available on this host")
    result = _run_systemctl_named(VWAP_SCALP_SERVICE_NAME, action)
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip() or f"systemctl {action} failed"
        raise HTTPException(status_code=500, detail=detail)
    save_strategy_state("vwap-scalp", "running" if action == "start" else "stopped")
    LOGGER.info("[BOT] vwap-scalp %s", action)
    return {"status": "started" if action == "start" else "stopped", "message": f"BTC VWAP scalp alerts {'started' if action == 'start' else 'stopped'}"}


@app.post("/api/bot/vwap-scalp/start", tags=["bot"])
def api_vwap_scalp_start() -> dict[str, Any]:
    return _vwap_scalp_control("start")


@app.post("/api/bot/vwap-scalp/stop", tags=["bot"])
def api_vwap_scalp_stop() -> dict[str, Any]:
    return _vwap_scalp_control("stop")


# ── MT5 auto trading (all strategies) ───────────────────────────────────────
# Orders are placed by a program on the owner's PC (mt5_autotrader/), next to MetaTrader 5.
# The server stores, per strategy, the ON/OFF switch and the dollar risk per order, and shows
# whether that program is alive. Turning ON or raising the risk needs AUTOTRADE_PIN (the
# dashboard is public); turning OFF or lowering the risk never does. The PC program proves
# itself with AUTOTRADE_PLACER_KEY when it reports its status.
import hmac as _hmac  # noqa: E402

_AUTOTRADE_FILE = Path(__file__).resolve().parent.parent / "state_autotrade.json"
_AUTOTRADE_LOCK = threading.Lock()
_AUTOTRADE_FAILS: dict[str, list[float]] = {}   # wrong PINs per client IP (nginx X-Real-IP)
_AUTOTRADE_STRATEGIES = {
    "rsi-ema": "Gold RSI EMA", "vwap-st": "Gold VWAP+ST", "macd-gold": "Gold MACD",
    "rsi-btc": "BTC RSI EMA", "rsi-eth": "ETH RSI EMA", "rsi-sol": "SOL RSI EMA", "nyorb-eth": "ETH NY Open Range",
    "orb-nas": "NASDAQ Open Range", "orb-oil": "Oil Open Range",
    # My Plans (own analysis, zone alerts): ON = a plan that triggers is ordered by the PC program
    # without waiting for the Telegram tap, at this risk (capped by the plan's own risk).
    "plans": "My Plans",
}
_AUTOTRADE_DEFAULT_RISK = 20.0
_AUTOTRADE_DEFAULT_RISK_BY = {"plans": 10.0}
_AUTOTRADE_MAX_RISK = 500.0


def _autotrade_load() -> dict[str, Any]:
    try:
        return _json.loads(_AUTOTRADE_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}


def _autotrade_save(data: dict[str, Any]) -> None:
    tmp = _AUTOTRADE_FILE.with_suffix(".tmp")
    tmp.write_text(_json.dumps(data, indent=1), encoding="utf-8")
    os.replace(tmp, _AUTOTRADE_FILE)


def _autotrade_placer(data: dict[str, Any]) -> dict[str, Any]:
    placer = data.get("_placer") or (data.get("nyorb-eth") or {}).get("placer") or {}
    seen = placer.get("last_seen")
    age = round(time.time() - seen, 1) if seen else None
    return {**{k: v for k, v in placer.items() if k != "last_seen"}, "age_s": age, "online": age is not None and age < 60}


def _autotrade_view(strategy: str, data: dict[str, Any] | None = None) -> dict[str, Any]:
    data = _autotrade_load() if data is None else data
    d = data.get(strategy) or {}
    return {
        "strategy": strategy, "label": _AUTOTRADE_STRATEGIES[strategy],
        "enabled": bool(d.get("enabled")), "risk_usd": float(d.get("risk_usd") or _AUTOTRADE_DEFAULT_RISK_BY.get(strategy, _AUTOTRADE_DEFAULT_RISK)),
        "updated_at": d.get("updated_at"), "pin_configured": bool(os.getenv("AUTOTRADE_PIN", "").strip()),
        "last_action": d.get("last_action"), "min_risk": d.get("min_risk"), "placer": _autotrade_placer(data),
    }


class AutotradeSwitch(BaseModel):
    enabled: bool | None = None
    risk_usd: float | None = None
    pin: str | None = None


class AutotradeHeartbeat(BaseModel):
    account_type: str | None = None
    server: str | None = None
    currency: str | None = None
    balance: float | None = None
    equity: float | None = None
    algo_button: bool | None = None
    open_position: str | None = None
    last_action: str | None = None
    last_actions: dict[str, str] | None = None
    min_risk: dict[str, dict[str, Any]] | None = None
    positions: list[dict[str, Any]] | None = None
    version: str | None = None


def _autotrade_check(strategy: str) -> None:
    if strategy not in _AUTOTRADE_STRATEGIES:
        raise HTTPException(status_code=404, detail=f"no auto trading for {strategy}")


def _autotrade_require_pin(pin: str | None, ip: str = "?") -> None:
    """5 wrong PINs per IP in 15 min, plus a 40-try cap for everyone (stops a spread-out guess
    run). A shared counter alone let anyone lock the owner out with 5 wrong tries."""
    want = os.getenv("AUTOTRADE_PIN", "").strip()
    now = time.time()
    with _AUTOTRADE_LOCK:
        for k in list(_AUTOTRADE_FAILS):
            _AUTOTRADE_FAILS[k] = [t for t in _AUTOTRADE_FAILS[k] if now - t < 900]
            if not _AUTOTRADE_FAILS[k]:
                del _AUTOTRADE_FAILS[k]
        mine = len(_AUTOTRADE_FAILS.get(ip, []))
        everyone = sum(len(v) for v in _AUTOTRADE_FAILS.values())
    if mine >= 5 or everyone >= 40:
        raise HTTPException(status_code=429, detail="Too many wrong PINs. Try again in 15 minutes.")
    if not want:
        raise HTTPException(status_code=403, detail="Auto trading PIN is not set on the server.")
    if not _hmac.compare_digest((pin or "").strip().encode(), want.encode()):
        with _AUTOTRADE_LOCK:
            _AUTOTRADE_FAILS.setdefault(ip, []).append(now)
        LOGGER.warning("[AUTOTRADE] wrong PIN from %s", ip)
        raise HTTPException(status_code=403, detail="Wrong PIN.")


@app.get("/api/autotrade", tags=["autotrade"])
def api_autotrade_all() -> dict[str, Any]:
    data = _autotrade_load()
    return {"strategies": [_autotrade_view(k, data) for k in _AUTOTRADE_STRATEGIES], "placer": _autotrade_placer(data)}


@app.get("/api/autotrade/{strategy}", tags=["autotrade"])
def api_autotrade_get(strategy: str) -> dict[str, Any]:
    _autotrade_check(strategy)
    return _autotrade_view(strategy)


@app.post("/api/autotrade/{strategy}", tags=["autotrade"])
def api_autotrade_set(strategy: str, req: AutotradeSwitch, request: Request) -> dict[str, Any]:
    _autotrade_check(strategy)
    cur = _autotrade_view(strategy)
    if req.risk_usd is not None and not (1.0 <= float(req.risk_usd) <= _AUTOTRADE_MAX_RISK):
        raise HTTPException(status_code=400, detail=f"Risk must be between 1 and {_AUTOTRADE_MAX_RISK:g} USD.")
    raises = (req.enabled is True and not cur["enabled"]) or (req.risk_usd is not None and float(req.risk_usd) > cur["risk_usd"])
    if raises:
        ip = (request.headers.get("x-real-ip") or (request.client.host if request.client else "") or "?")[:64]
        _autotrade_require_pin(req.pin, ip)
    with _AUTOTRADE_LOCK:
        data = _autotrade_load()
        d = data.setdefault(strategy, {})
        if req.enabled is not None:
            d["enabled"] = bool(req.enabled)
        if req.risk_usd is not None:
            d["risk_usd"] = round(float(req.risk_usd), 2)
        d["updated_at"] = _dt.datetime.now(_dt.timezone.utc).isoformat(timespec="seconds")
        _autotrade_save(data)
    LOGGER.info("[AUTOTRADE] %s -> enabled=%s risk=%s", strategy, d.get("enabled"), d.get("risk_usd"))
    return _autotrade_view(strategy)


def _autotrade_heartbeat_store(req: AutotradeHeartbeat, request: Request) -> dict[str, Any]:
    key = os.getenv("AUTOTRADE_PLACER_KEY", "").strip()
    given = (request.headers.get("x-placer-key") or "").strip()
    if not key or not _hmac.compare_digest(given.encode(), key.encode()):
        raise HTTPException(status_code=403, detail="bad placer key")
    clean = {k: (v[:160] if isinstance(v, str) else v) for k, v in req.model_dump().items()
             if v is not None and k not in ("last_actions", "min_risk", "positions")}
    with _AUTOTRADE_LOCK:
        data = _autotrade_load()
        data["_placer"] = {**clean, "last_seen": time.time()}
        if req.positions is not None:                   # every open MT5 position, for /api/open-trades
            data["_positions"] = {"at": time.time(), "list": _clean_positions(req.positions)}
        for k, v in (req.last_actions or {}).items():
            if k in _AUTOTRADE_STRATEGIES and isinstance(v, str):
                data.setdefault(k, {})["last_action"] = v[:200]
        for k, v in (req.min_risk or {}).items():
            if k in _AUTOTRADE_STRATEGIES and isinstance(v, dict):
                try:
                    data.setdefault(k, {})["min_risk"] = {"usd": float(v.get("usd")), "lots": float(v.get("lots")),
                                                          "symbol": str(v.get("symbol") or "")[:20], "signal_at": str(v.get("signal_at") or "")[:40]}
                except (TypeError, ValueError):
                    pass
        _autotrade_save(data)
    return {k: {"enabled": v["enabled"], "risk_usd": v["risk_usd"]} for k, v in ((k, _autotrade_view(k, data)) for k in _AUTOTRADE_STRATEGIES)}


@app.post("/api/autotrade-heartbeat", tags=["autotrade"])
def api_autotrade_heartbeat(req: AutotradeHeartbeat, request: Request) -> dict[str, Any]:
    return _autotrade_heartbeat_store(req, request)


# ─── Open trades (My Plans page) ───────────────────────────────────────────────
# Two views of what is running right now:
#   positions: every open MT5 position the PC program reports in its heartbeat (strategy orders,
#              My Plans orders and manual trades), with the broker's live P/L;
#   signals:   every strategy signal with no outcome yet (the resolver's open list), at the live
#              price (OANDA stream for gold, Coinbase spot for crypto), in R and in points, and
#              whether an MT5 position was opened from it.
_OPEN_SIGNAL_MATCH_S = 2 * 3600       # a position opened within 2 h after a signal counts as its order


def _clean_positions(raw: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for p in (raw or [])[:50]:
        if not isinstance(p, dict):
            continue

        def num(k: str) -> float | None:
            try:
                v = p.get(k)
                return None if v is None or v == "" else float(v)
            except (TypeError, ValueError):
                return None

        src = str(p.get("source") or "manual").lower()
        out.append({
            "ticket": str(p.get("ticket") or "")[:24], "symbol": str(p.get("symbol") or "")[:20],
            "side": "SELL" if str(p.get("side") or "").upper() == "SELL" else "BUY",
            "volume": num("volume"), "open_price": num("open_price"), "sl": num("sl") or None, "tp": num("tp") or None,
            "price": num("price"), "profit": num("profit"), "open_time_utc": str(p.get("open_time_utc") or "")[:32],
            "source": src if src in ("strategy", "plan", "manual") else "manual",
            "strategy": (str(p.get("strategy") or "")[:20] or None), "label": str(p.get("label") or "")[:100],
            "tp1_done": bool(p.get("tp1_done")),
        })
    return out


_CFD_QUOTE_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}


def _cfd_quote_cached(instrument: str) -> dict[str, Any] | None:
    hit = _CFD_QUOTE_CACHE.get(instrument)
    if hit and time.time() - hit[0] < 3:
        return hit[1]
    try:
        from strategies.orb_cfd import engine as _orb  # noqa: PLC0415
        q = _orb.fetch_quote(instrument)
    except Exception:  # noqa: BLE001
        return hit[1] if hit else None
    _CFD_QUOTE_CACHE[instrument] = (time.time(), q)
    return q


def _open_trade_price(symbol: str) -> tuple[float | None, Any]:
    s = (symbol or "").upper()
    for prefix, inst in (("NAS100", "NAS100_USD"), ("USTEC", "NAS100_USD"), ("USOIL", "WTICO_USD"), ("WTI", "WTICO_USD")):
        if s.startswith(prefix):
            q = _cfd_quote_cached(inst)
            return (float(q["price"]), q.get("time")) if q else (None, None)
    if s.startswith("XAU"):
        lp = api_live_price()
        return (lp.get("price"), lp.get("time")) if lp.get("initialized") else (None, None)
    for key in ("BTC", "ETH", "SOL"):
        if s.startswith(key) and key in _crypto_fetchers:
            try:
                snap = _crypto_spot_cached(key)
                return float(snap["price"]), snap.get("time")
            except Exception:  # noqa: BLE001
                return None, None
    return None, None


def _asset_of(symbol: str) -> str:
    """One name per market, so a signal symbol matches its MT5 symbol (NAS100 = USTECm,
    USOIL = USOILm / WTI, XAUUSD = XAUUSDm, BTCUSD = BTCUSDm)."""
    s = (symbol or "").upper()
    for prefix, name in (("NAS100", "NAS"), ("USTEC", "NAS"), ("US100", "NAS"), ("USOIL", "OIL"), ("WTI", "OIL"),
                         ("XAU", "XAU"), ("BTC", "BTC"), ("ETH", "ETH"), ("SOL", "SOL")):
        if s.startswith(prefix):
            return name
    return s[:6]


def _ts_epoch(v: Any) -> float | None:
    try:
        t = _dt.datetime.fromisoformat(str(v).replace("Z", "+00:00").replace(" ", "T"))
        if t.tzinfo is None:
            t = t.replace(tzinfo=_dt.timezone.utc)
        return t.timestamp()
    except Exception:  # noqa: BLE001
        return None


@app.get("/api/open-trades", tags=["plans"])
def api_open_trades() -> dict[str, Any]:
    data = _autotrade_load()
    placer = _autotrade_placer(data)
    pos_rec = data.get("_positions") or {}
    seen = pos_rec.get("at")
    age = round(time.time() - seen, 1) if seen else None
    positions = pos_rec.get("list") or []
    fresh = age is not None and age < 60
    prices: dict[str, tuple[float | None, Any]] = {}
    signals: list[dict[str, Any]] = []
    for s in load_open_signals(limit=60):
        if s.get("paper"):
            continue
        try:
            e, sl, tp = float(s["entry_price"]), float(s["stop_loss"]), float(s["take_profit"])
        except (KeyError, TypeError, ValueError):
            continue
        sym = str(s.get("symbol") or "")
        if sym not in prices:
            prices[sym] = _open_trade_price(sym)
        px, px_at = prices[sym]
        sell = str(s.get("direction") or "").upper() == "SELL"
        risk, reward = abs(e - sl), abs(tp - e)
        # limit-entry ideas (gold SMC) are not a trade until the resolver records the fill
        pending = str(s.get("entry_type") or "").lower() == "limit" and not s.get("filled_at_utc")
        move = None if (px is None or pending) else ((e - px) if sell else (px - e))
        tag = s.get("strategy")
        sent_t = _ts_epoch(s.get("sent_at"))
        orders = []                                     # MT5 positions opened from this signal
        for p in positions:
            pt = _ts_epoch(p.get("open_time_utc"))
            if (p.get("side") != ("SELL" if sell else "BUY") or _asset_of(str(p.get("symbol") or "")) != _asset_of(sym)
                    or pt is None or sent_t is None or not (sent_t - 60 <= pt <= sent_t + _OPEN_SIGNAL_MATCH_S)):
                continue
            if p.get("source") == "strategy":
                ok = p.get("strategy") == tag
            elif p.get("source") == "manual":         # placed by hand: same stop and target as the signal
                tol_sl, tol_tp = max(0.15 * risk, 0.5), max(0.15 * reward, 0.5)
                ok = (p.get("sl") is not None and abs(float(p["sl"]) - sl) <= tol_sl
                      and (p.get("tp") is None or abs(float(p["tp"]) - tp) <= tol_tp))
            else:
                ok = False
            if ok:
                orders.append({"ticket": p.get("ticket"), "volume": p.get("volume"), "open_price": p.get("open_price"),
                               "profit": p.get("profit"), "source": p.get("source")})
        on_mt5 = orders or None
        signals.append({
            "id": s.get("_id"), "strategy": tag, "name": s.get("strategyName") or (_AUTOTRADE_STRATEGIES.get(tag) if tag else None) or tag,
            "symbol": sym, "direction": "SELL" if sell else "BUY", "entry": e, "stop_loss": sl, "take_profit": tp,
            "sent_at": s.get("sent_at"), "flat_at_utc": s.get("flat_at_utc"), "price": px, "price_at": px_at,
            "points": None if move is None else round(move, 2),
            "r_now": None if move is None or risk <= 0 else round(move / risk, 2),
            "rr": None if risk <= 0 else round(reward / risk, 2),
            "to_tp": None if move is None or reward <= 0 else round(move / reward, 3),
            "on_mt5": on_mt5,
            "entry_type": s.get("entry_type") or "market", "pending": pending,
            "filled_at_utc": s.get("filled_at_utc"), "order_valid_until_utc": s.get("order_valid_until_utc"),
        })
    return {
        "signals": signals,
        "positions": positions if fresh else [],
        "positions_age_s": age, "positions_live": fresh, "placer_online": bool(placer.get("online")),
        "account": {k: placer.get(k) for k in ("account_type", "server", "balance", "equity", "currency")},
    }


# ─── Own analysis: trade plans ──────────────────────────────────────────────────
# Hand-made trade plans (analysis + entry zone + trigger conditions) are watched by the PC program
# (mt5_autotrader zone alerts). It pushes every plan with its status and timeline here; the dashboard
# page /plans shows them. Writes need the placer key; reads are public like the rest of the dashboard.
_PLANS_FILE = Path(__file__).resolve().parent.parent / "state_plans.json"
_PLANS_LOCK = threading.Lock()
_PLANS_MAX = 500
_PLAN_FIELDS = {"id", "name", "symbol", "strategy", "direction", "status", "status_text", "created_utc", "updated_utc",
                "expires_utc", "group", "risk_usd", "levels", "conditions", "analysis", "note", "events", "signal",
                "order", "result", "last_price", "last_price_at", "source", "settings", "armed_utc", "journal_notes"}


def _plans_load() -> dict[str, Any]:
    try:
        return _json.loads(_PLANS_FILE.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}


# ── Market watch (Live Bot page, 2026-12-14) ─────────────────────────────────────────────────────────────────────
# Every symbol a bot trades + a US dollar index worked out from 6 OANDA pairs (the ICE DXY formula; OANDA has no DXY).
# OANDA: price = the forming H1 candle's mid, change vs the previous New York 17:00 daily close. Crypto: Coinbase spot,
# change over 24 h. Cached (single-flight) so viewers never hit the sources more than every 15 s / 10 min.
_MW_OANDA = [("XAUUSD", "Gold", "XAU_USD", 2), ("NAS100", "NASDAQ 100", "NAS100_USD", 1), ("USOIL", "WTI crude oil", "WTICO_USD", 2)]
_MW_DXY = {"EUR_USD": -0.576, "USD_JPY": 0.136, "GBP_USD": -0.119, "USD_CAD": 0.091, "USD_SEK": 0.042, "USD_CHF": 0.036}
_MW_ORDER = ["XAUUSD", "BTCUSD", "ETHUSD", "SOLUSD", "NAS100", "USOIL", "DXY"]


def _mw_oanda_candles(inst: str, gran: str, count: int) -> list[dict[str, Any]]:
    import requests as _rq  # noqa: PLC0415
    from strategies.orb_cfd import engine as _orb  # noqa: PLC0415
    params: dict[str, Any] = {"granularity": gran, "count": count, "price": "M"}
    if gran == "D":
        params.update({"dailyAlignment": 17, "alignmentTimezone": "America/New_York"})
    r = _rq.get(f"{_orb._base_url()}/v3/instruments/{inst}/candles", headers=_orb._hdr(), timeout=10, params=params)
    r.raise_for_status()
    return r.json().get("candles", [])


def _mw_prev_closes() -> dict[str, float]:
    """Previous daily close (NY 17:00) per OANDA instrument; 10-minute cache."""
    from concurrent.futures import ThreadPoolExecutor  # noqa: PLC0415

    def one(inst: str) -> tuple[str, float | None]:
        try:
            cs = _mw_oanda_candles(inst, "D", 2)
            return inst, float(cs[-2]["mid"]["c"]) if len(cs) >= 2 else None
        except Exception:  # noqa: BLE001
            return inst, None

    insts = [i for _, _, i, _ in _MW_OANDA] + list(_MW_DXY)
    with ThreadPoolExecutor(max_workers=len(insts)) as ex:
        return {k: v for k, v in ex.map(one, insts) if v is not None}


def _mw_dxy(vals: dict[str, float]) -> float | None:
    if any(k not in vals for k in _MW_DXY):
        return None
    out = 50.14348112
    for k, w in _MW_DXY.items():
        out *= vals[k] ** w
    return out


def _mw_compute() -> list[dict[str, Any]]:
    from concurrent.futures import ThreadPoolExecutor  # noqa: PLC0415

    prev = _crypto_cached(("mw", "prev"), 600, _mw_prev_closes)
    insts = [i for _, _, i, _ in _MW_OANDA] + list(_MW_DXY)

    def h1(inst: str) -> tuple[str, list[dict[str, Any]]]:
        try:
            return inst, _mw_oanda_candles(inst, "H1", 25)
        except Exception:  # noqa: BLE001
            return inst, []

    with ThreadPoolExecutor(max_workers=len(insts)) as ex:
        bars = dict(ex.map(h1, insts))
    items: dict[str, dict[str, Any]] = {}
    for sym, name, inst, digits in _MW_OANDA:
        cs = bars.get(inst) or []
        if not cs:
            continue
        price = float(cs[-1]["mid"]["c"])
        if sym == "XAUUSD":
            try:
                lp = api_live_price()
                if lp.get("initialized") and lp.get("price"):
                    price = float(lp["price"])
            except Exception:  # noqa: BLE001
                pass
        pc = prev.get(inst)
        items[sym] = {"symbol": sym, "name": name, "price": round(price, digits + 1), "digits": digits,
                      "prev": pc, "change_pct": round((price / pc - 1) * 100, 3) if pc else None,
                      "spark": [float(c["mid"]["c"]) for c in cs[-24:]], "source": "OANDA", "time": cs[-1]["time"]}
    # Dollar index from the six pairs, bar by bar (bars matched on their open time).
    series = {k: {c["time"]: float(c["mid"]["c"]) for c in (bars.get(k) or [])} for k in _MW_DXY}
    times = sorted(set.intersection(*(set(v) for v in series.values()))) if all(series.values()) else []
    spark = [v for v in (_mw_dxy({k: series[k][t] for k in _MW_DXY}) for t in times[-24:]) if v is not None]
    now_vals = {k: float(bars[k][-1]["mid"]["c"]) for k in _MW_DXY if bars.get(k)}
    dxy, dxy_prev = _mw_dxy(now_vals), _mw_dxy(prev)
    if dxy is not None:
        items["DXY"] = {"symbol": "DXY", "name": "US dollar index (calc.)", "price": round(dxy, 3), "digits": 3,
                        "prev": round(dxy_prev, 3) if dxy_prev else None,
                        "change_pct": round((dxy / dxy_prev - 1) * 100, 3) if dxy_prev else None,
                        "spark": [round(v, 3) for v in spark], "source": "OANDA (6 pairs)",
                        "time": bars["EUR_USD"][-1]["time"]}
    for key, name in (("BTC", "Bitcoin"), ("ETH", "Ethereum"), ("SOL", "Solana")):
        if key not in _crypto_fetchers:
            continue
        try:
            snap = _crypto_spot_cached(key)
            df = _crypto_cached(("mw", key, "h1"), 60, lambda k=key: _crypto_fetchers[k].fetch_display_candles("1h", 25))
            closes = [float(x) for x in df["close"].tolist()] if df is not None and len(df) else []
            price = float(snap["price"])
            ref = closes[-25] if len(closes) >= 25 else (closes[0] if closes else None)
            items[f"{key}USD"] = {"symbol": f"{key}USD", "name": name, "price": price, "digits": 2, "prev": ref,
                                  "change_pct": round((price / ref - 1) * 100, 3) if ref else None,
                                  "spark": closes[-24:] + [price], "source": "Coinbase", "time": snap.get("time"),
                                  "change_basis": "24h"}
        except Exception:  # noqa: BLE001
            continue
    return [items[k] for k in _MW_ORDER if k in items]


@app.get("/api/market-watch", tags=["live"])
def api_market_watch() -> dict[str, Any]:
    try:
        items = _crypto_cached(("mw", "all"), 15, _mw_compute)
    except Exception as exc:  # noqa: BLE001
        LOGGER.warning("[MARKET WATCH] %s", exc)
        items = []
    return {"items": items, "time": _dt.datetime.now(_dt.timezone.utc).isoformat(timespec="seconds")}


# ── Charts page feeds (/charts, 2026-12-19) ──────────────────────────────────────────────────────────────────────
# What the gold stream engine and the Coinbase feed do not hold: NASDAQ / oil on every timeframe, gold H4 / D. Same
# shared single-flight cache, so any number of viewers is one OANDA request per (symbol, tf) every 2 s.
_CHART_OANDA = {"XAUUSD": "XAU_USD", "NAS100": "NAS100_USD", "USOIL": "WTICO_USD"}
_CHART_TFS = ("M1", "M5", "M15", "H1", "H4", "D")
_CHART_TTL_S = 2.0


def _chart_key_or_404(symbol: str, timeframe: str) -> tuple[str, str]:
    sym, tf = symbol.strip().upper(), timeframe.strip().upper()
    if sym not in _CHART_OANDA:
        raise HTTPException(status_code=404, detail=f"unknown symbol {symbol!r} (known: {', '.join(_CHART_OANDA)})")
    if tf not in _CHART_TFS:
        raise HTTPException(status_code=404, detail=f"unsupported timeframe {timeframe!r} ({' '.join(_CHART_TFS)})")
    return sym, tf


def _chart_candles(sym: str, tf: str, count: int) -> list[dict[str, Any]]:
    """OANDA mid candles, oldest first, the forming one included. Fetched in fixed sizes so ?count= cannot grow the cache."""
    count = min(max(int(count), 1), 1500)
    size = next(n for n in (3, 300, 800, 1500) if n >= count)

    def load() -> list[dict[str, Any]]:
        return [
            {"time": int(pd.Timestamp(c["time"]).timestamp()), "open": float(c["mid"]["o"]), "high": float(c["mid"]["h"]),
             "low": float(c["mid"]["l"]), "close": float(c["mid"]["c"]), "complete": bool(c.get("complete"))}
            for c in _mw_oanda_candles(_CHART_OANDA[sym], tf, size) if c.get("mid")
        ]

    return _crypto_cached(("chart", sym, tf, size), _CHART_TTL_S, load)[-count:]


@app.get("/api/chart/quotes", tags=["live"])
def api_chart_quotes() -> dict[str, Any]:
    """Live price + day change of the six chart markets in one call (watchlist of /charts)."""
    return _crypto_cached(("chart", "quotes"), _CHART_TTL_S, _chart_quotes)


def _chart_quotes() -> dict[str, Any]:
    from concurrent.futures import ThreadPoolExecutor  # noqa: PLC0415

    prev = _crypto_cached(("mw", "prev"), 600, _mw_prev_closes)

    def one(sym: str) -> dict[str, Any]:
        price = ref = None
        basis = "day"
        try:
            if sym in _CHART_OANDA:
                ref = prev.get(_CHART_OANDA[sym])
                live = api_live_price() if sym == "XAUUSD" else {}
                price = float(live["price"]) if live.get("initialized") and live.get("price") else _chart_candles(sym, "M1", 1)[-1]["close"]
            else:
                key, basis = sym[:3], "24h"
                price = float(_crypto_spot_cached(key)["price"])
                df = _crypto_cached(("mw", key, "h1"), 60, lambda: _crypto_fetchers[key].fetch_display_candles("1h", 25))
                ref = float(df["close"].iloc[-25 if len(df) >= 25 else 0])
        except Exception as exc:  # noqa: BLE001
            LOGGER.warning("[CHART QUOTES] %s: %s", sym, exc)
        return {"symbol": sym, "price": price, "prev": ref, "basis": basis,
                "change_pct": round((price / ref - 1) * 100, 3) if price and ref else None}

    syms = ["XAUUSD", "BTCUSD", "ETHUSD", "SOLUSD", "NAS100", "USOIL"]
    with ThreadPoolExecutor(max_workers=len(syms)) as ex:
        quotes = list(ex.map(one, syms))
    return {"quotes": quotes, "time": _dt.datetime.now(_dt.timezone.utc).isoformat(timespec="seconds")}


@app.get("/api/chart/{symbol}/candles/{timeframe}", tags=["live"])
def api_chart_candles(symbol: str, timeframe: str, count: int = 800) -> dict[str, Any]:
    sym, tf = _chart_key_or_404(symbol, timeframe)
    try:
        return {"candles": _chart_candles(sym, tf, count), "granularity": tf, "source": "oanda", "symbol": sym}
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"{sym} candles fetch failed: {type(exc).__name__}") from exc


@app.get("/api/chart/{symbol}/stream/{timeframe}", tags=["live"])
async def api_chart_stream(symbol: str, timeframe: str) -> StreamingResponse:
    sym, tf = _chart_key_or_404(symbol, timeframe)

    async def event_gen():
        while True:
            try:
                for c in await asyncio.to_thread(_chart_candles, sym, tf, 2):
                    yield f"data: {_json.dumps({'type': 'candle', 'timeframe': tf, 'candle': c})}\n\n"
            except Exception as exc:  # noqa: BLE001
                yield f"data: {_json.dumps({'type': 'error', 'detail': type(exc).__name__})}\n\n"
            await asyncio.sleep(2)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"},
    )


class PlansSync(BaseModel):
    plans: list[dict[str, Any]]


@app.post("/api/plans/sync", tags=["plans"])
def api_plans_sync(req: PlansSync, request: Request) -> dict[str, Any]:
    key = os.getenv("AUTOTRADE_PLACER_KEY", "").strip()
    given = (request.headers.get("x-placer-key") or "").strip()
    if not key or not _hmac.compare_digest(given.encode(), key.encode()):
        raise HTTPException(status_code=403, detail="bad placer key")
    n = 0
    with _PLANS_LOCK:
        data = _plans_load()
        for p in req.plans[:100]:
            pid = str(p.get("id") or "")[:80]
            if not pid:
                continue
            clean = {k: v for k, v in p.items() if k in _PLAN_FIELDS}
            if "journal" in (data.get(pid) or {}):        # the PDF link is set by the server, keep it
                clean["journal"] = data[pid]["journal"]
            if len(_json.dumps(clean)) > 40_000:          # keep one plan small
                clean["events"] = (clean.get("events") or [])[-40:]
                clean["analysis"] = str(clean.get("analysis") or "")[:6000]
            data[pid] = clean
            n += 1
        if len(data) > _PLANS_MAX:
            for pid in sorted(data, key=lambda k: str(data[k].get("created_utc") or ""))[: len(data) - _PLANS_MAX]:
                data.pop(pid, None)
        tmp = _PLANS_FILE.with_suffix(".tmp")
        tmp.write_text(_json.dumps(data), encoding="utf-8")
        tmp.replace(_PLANS_FILE)
    return {"ok": True, "stored": n}


_JOURNAL_DIR = Path(__file__).resolve().parent.parent / "journals"


class PlanJournal(BaseModel):
    pdf_b64: str


def _safe_plan_id(plan_id: str) -> str:
    if not plan_id or len(plan_id) > 80 or not all(ch.isalnum() or ch in "-_" for ch in plan_id):
        raise HTTPException(status_code=400, detail="bad plan id")
    return plan_id


@app.post("/api/plans/{plan_id}/journal", tags=["plans"])
def api_plan_journal_upload(plan_id: str, req: PlanJournal, request: Request) -> dict[str, Any]:
    """The PC program uploads the trade-journal PDF of a closed plan trade."""
    key = os.getenv("AUTOTRADE_PLACER_KEY", "").strip()
    given = (request.headers.get("x-placer-key") or "").strip()
    if not key or not _hmac.compare_digest(given.encode(), key.encode()):
        raise HTTPException(status_code=403, detail="bad placer key")
    pid = _safe_plan_id(plan_id)
    import base64 as _b64
    try:
        pdf = _b64.b64decode(req.pdf_b64, validate=True)
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=400, detail="bad pdf data")
    if not pdf.startswith(b"%PDF") or len(pdf) > 8_000_000:
        raise HTTPException(status_code=400, detail="not a PDF or too big")
    _JOURNAL_DIR.mkdir(exist_ok=True)
    tmp = _JOURNAL_DIR / f"{pid}.tmp"
    tmp.write_bytes(pdf)
    tmp.replace(_JOURNAL_DIR / f"{pid}.pdf")
    with _PLANS_LOCK:
        data = _plans_load()
        if pid in data:
            data[pid]["journal"] = {"url": f"/api/plans/{pid}/journal.pdf",
                                    "at": _dt.datetime.now(_dt.timezone.utc).isoformat(timespec="seconds"), "bytes": len(pdf)}
            t = _PLANS_FILE.with_suffix(".tmp")
            t.write_text(_json.dumps(data), encoding="utf-8")
            t.replace(_PLANS_FILE)
    return {"ok": True, "url": f"/api/plans/{pid}/journal.pdf"}


@app.get("/api/plans/{plan_id}/journal.pdf", tags=["plans"])
def api_plan_journal_pdf(plan_id: str):
    pid = _safe_plan_id(plan_id)
    f = _JOURNAL_DIR / f"{pid}.pdf"
    if not f.exists():
        raise HTTPException(status_code=404, detail="no journal for this plan yet")
    return FileResponse(str(f), media_type="application/pdf", filename=f"journal-{pid}.pdf",
                        headers={"Cache-Control": "no-store"})


@app.get("/api/plans", tags=["plans"])
def api_plans(limit: int = 100) -> dict[str, Any]:
    data = _plans_load()
    plans = sorted(data.values(), key=lambda p: str(p.get("created_utc") or ""), reverse=True)[: max(1, min(limit, _PLANS_MAX))]
    placer = _autotrade_placer(_autotrade_load())
    return {"plans": plans, "placer": placer, "server_time": _dt.datetime.now(_dt.timezone.utc).isoformat(timespec="seconds")}


class NyorbBacktestRequest(BaseModel):
    start_date: str | None = None
    end_date: str | None = None
    tp_r: float = 1.5
    range_minutes: int = 60
    long_only: bool = False
    starting_balance: float = 10_000.0
    risk_per_trade_pct: float = 2.0


@app.post("/api/nyorb/{symbol}/backtest", tags=["crypto"])
def api_nyorb_backtest(symbol: str, req: NyorbBacktestRequest) -> dict[str, Any]:
    """NY opening-range breakout backtest (M5, Binance mirror history, 0.06% cost, flat 21:00 UTC)."""
    key = _crypto_key_or_404(symbol)
    if not _backtest_lock.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="A backtest is already running. Please wait.")
    try:
        from backtests import backtest_forex_engine as engine  # noqa: PLC0415
        from strategies.nyorb import engine as nyorb  # noqa: PLC0415

        now_utc = pd.Timestamp.now(tz="UTC")
        today = now_utc.normalize()
        start_utc = engine.parse_date_utc(req.start_date) if req.start_date else (today - pd.Timedelta(days=90))
        end_utc = engine.parse_date_utc(req.end_date, inclusive_end=True) if req.end_date else today
        end_utc = min(end_utc, now_utc.floor("5min"))
        if end_utc <= start_utc:
            return {"error": "End date must be after start date.", "metrics": {}, "trades": [], "equity_curve": []}
        tp_r = max(0.5, min(5.0, float(req.tp_r)))
        minutes = 30 if int(req.range_minutes) <= 30 else 60
        risk_fraction = max(0.005, min(0.10, req.risk_per_trade_pct / 100.0))
        trades_df, metrics, equity_curve = nyorb.backtest(
            key, start_utc, end_utc, tp_r=tp_r, minutes=minutes, long_only=bool(req.long_only),
            starting_balance=float(req.starting_balance), risk_per_trade=risk_fraction,
        )
        trades_out = [] if trades_df.empty else [{k: _safe_num(v) if not isinstance(v, str) else v for k, v in row.items()} for row in trades_df.to_dict(orient="records")]
        metrics_out = {k: _safe_num(v) for k, v in metrics.items()}
        mongo_id = save_backtest_report(
            metrics=metrics_out, trades=trades_out, equity_curve=equity_curve,
            params={"strategy": f"nyorb-{key.lower()}", "symbol": key, "start_date": req.start_date, "end_date": req.end_date,
                    "tp_r": tp_r, "range_minutes": minutes, "long_only": bool(req.long_only),
                    "starting_balance": req.starting_balance, "risk_per_trade_pct": req.risk_per_trade_pct},
        )
        LOGGER.info("NYORB %s backtest  trades=%s win=%.1f%% pf=%s", key, metrics_out.get("total_trades"), metrics_out.get("win_rate", 0.0) or 0.0, metrics_out.get("profit_factor"))
        return {"metrics": metrics_out, "trades": trades_out, "equity_curve": equity_curve, "mongo_id": mongo_id}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        LOGGER.error("NYORB backtest error: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    finally:
        _backtest_lock.release()


class OrbBacktestRequest(BaseModel):
    start_date: str | None = None
    end_date: str | None = None
    tp_r: float | None = None
    range_minutes: int = 60
    stop: str | None = None            # "far" | "mid" (default per market)
    long_only: bool = False
    starting_balance: float = 5_000.0
    risk_per_trade_pct: float = 5.0


@app.post("/api/orb/{market}/backtest", tags=["orb"])
def api_orb_backtest(market: str, req: OrbBacktestRequest) -> dict[str, Any]:
    """Opening-range breakout on CFDs (NAS = NASDAQ 100, OIL = WTI) — OANDA M5 bid/ask fills."""
    from strategies.orb_cfd import engine as orb  # noqa: PLC0415

    try:
        mk = orb.market(market)
    except KeyError:
        raise HTTPException(status_code=404, detail=f"unknown market {market!r} (use NAS or OIL)") from None
    if not _backtest_lock.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="A backtest is already running. Please wait.")
    try:
        from backtests import backtest_forex_engine as engine  # noqa: PLC0415

        now_utc = pd.Timestamp.now(tz="UTC")
        today = now_utc.normalize()
        start_utc = engine.parse_date_utc(req.start_date) if req.start_date else (today - pd.Timedelta(days=365))
        end_utc = engine.parse_date_utc(req.end_date, inclusive_end=True) if req.end_date else today
        end_utc = min(end_utc, now_utc.floor("5min"))
        if end_utc <= start_utc:
            return {"error": "End date must be after start date.", "metrics": {}, "trades": [], "equity_curve": []}
        if end_utc - start_utc > pd.Timedelta(days=740):
            return {"error": "Pick a window of 2 years or less.", "metrics": {}, "trades": [], "equity_curve": []}
        tp_r = max(0.5, min(5.0, float(req.tp_r if req.tp_r is not None else mk["tp_r"])))
        minutes = 30 if int(req.range_minutes) <= 30 else 60
        stop = req.stop if req.stop in ("far", "mid") else mk["stop"]
        risk_fraction = max(0.005, min(0.10, req.risk_per_trade_pct / 100.0))
        trades_df, metrics, equity_curve = orb.backtest(
            mk["key"], start_utc, end_utc, tp_r=tp_r, range_min=minutes, stop=stop, long_only=bool(req.long_only),
            starting_balance=float(req.starting_balance), risk_per_trade=risk_fraction,
        )
        trades_out = [] if trades_df.empty else [{k: _safe_num(v) if not isinstance(v, str) else v for k, v in row.items()} for row in trades_df.to_dict(orient="records")]
        metrics_out = {k: _safe_num(v) for k, v in metrics.items()}
        mongo_id = save_backtest_report(
            metrics=metrics_out, trades=trades_out, equity_curve=equity_curve,
            params={"strategy": mk["tag"], "symbol": mk["display"], "instrument": mk["instrument"],
                    "start_date": req.start_date or str(start_utc.date()), "end_date": req.end_date or str(end_utc.date()),
                    "tp_r": tp_r, "range_minutes": minutes, "stop": stop, "long_only": bool(req.long_only),
                    "starting_balance": req.starting_balance, "risk_per_trade_pct": req.risk_per_trade_pct},
        )
        LOGGER.info("ORB %s backtest  trades=%s win=%.1f%% pf=%s", mk["key"], metrics_out.get("total_trades"),
                    metrics_out.get("win_rate", 0.0) or 0.0, metrics_out.get("profit_factor"))
        return {"metrics": metrics_out, "trades": trades_out, "equity_curve": equity_curve, "mongo_id": mongo_id}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        LOGGER.error("ORB backtest error: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    finally:
        _backtest_lock.release()


class SmcBacktestRequest(BaseModel):
    start_date: str | None = None
    end_date: str | None = None
    rr: float = 2.0
    pools: str = "both"                # "both" | "4h" | "8h"
    trend_only: bool = False           # only ideas with the H1 trend (EMA50)
    starting_balance: float = 5_000.0
    risk_per_trade_pct: float = 1.0


@app.post("/api/smc-gold/backtest", tags=["smc"])
def api_smc_gold_backtest(req: SmcBacktestRequest) -> dict[str, Any]:
    """Gold SMC sweep alerts (smc_alert_live.py rules) on OANDA XAU_USD M5, scored like the live tracker."""
    from strategies.smc_sweep import backtest as smc_bt  # noqa: PLC0415

    if not _backtest_lock.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="A backtest is already running. Please wait.")
    try:
        from backtests import backtest_forex_engine as engine  # noqa: PLC0415

        now_utc = pd.Timestamp.now(tz="UTC")
        today = now_utc.normalize()
        start_utc = engine.parse_date_utc(req.start_date) if req.start_date else (today - pd.Timedelta(days=365))
        end_utc = engine.parse_date_utc(req.end_date, inclusive_end=True) if req.end_date else today
        end_utc = min(end_utc, now_utc.floor("5min"))
        if end_utc <= start_utc:
            return {"error": "End date must be after start date.", "metrics": {}, "trades": [], "equity_curve": []}
        if end_utc - start_utc > pd.Timedelta(days=740):
            return {"error": "Pick a window of 2 years or less.", "metrics": {}, "trades": [], "equity_curve": []}
        rr = max(1.0, min(4.0, float(req.rr)))
        pools = req.pools if req.pools in ("both", "4h", "8h") else "both"
        risk_fraction = max(0.0025, min(0.05, req.risk_per_trade_pct / 100.0))
        trades_df, metrics, equity_curve = smc_bt.backtest(
            start_utc, end_utc, rr=rr, pools=pools, trend_only=bool(req.trend_only),
            starting_balance=float(req.starting_balance), risk_per_trade=risk_fraction,
        )
        trades_out = [] if trades_df.empty else [{k: _safe_num(v) if not isinstance(v, (str, bool)) else v for k, v in row.items()} for row in trades_df.to_dict(orient="records")]
        metrics_out = {k: _safe_num(v) for k, v in metrics.items()}
        mongo_id = save_backtest_report(
            metrics=metrics_out, trades=trades_out, equity_curve=equity_curve,
            params={"strategy": "smc-gold", "symbol": "XAUUSD", "instrument": "XAU_USD",
                    "start_date": req.start_date or str(start_utc.date()), "end_date": req.end_date or str(end_utc.date()),
                    "rr": rr, "pools": pools, "trend_only": bool(req.trend_only),
                    "starting_balance": req.starting_balance, "risk_per_trade_pct": req.risk_per_trade_pct},
        )
        LOGGER.info("SMC gold backtest  trades=%s win=%.1f%% pf=%s", metrics_out.get("total_trades"),
                    metrics_out.get("win_rate", 0.0) or 0.0, metrics_out.get("profit_factor"))
        return {"metrics": metrics_out, "trades": trades_out, "equity_curve": equity_curve, "mongo_id": mongo_id}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        LOGGER.error("SMC backtest error: %s", exc, exc_info=True)
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    finally:
        _backtest_lock.release()


@app.post("/api/bot/macd-gold/start", tags=["bot"])
def api_macd_gold_bot_start() -> dict[str, Any]:
    """Start the Gold MACD day-trade bot (systemctl start macd-gold.service)."""
    if not SYSTEMCTL_PATH:
        raise HTTPException(status_code=500, detail="systemctl not available on this host")
    result = _run_systemctl_named(MACD_GOLD_SERVICE_NAME, "start")
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip() or "systemctl start failed"
        raise HTTPException(status_code=500, detail=detail)
    save_strategy_state("macd-gold", "running")
    LOGGER.info("[BOT] macd-gold started")
    return {"status": "started", "message": "Gold MACD day-trade bot started"}


@app.post("/api/bot/macd-gold/stop", tags=["bot"])
def api_macd_gold_bot_stop() -> dict[str, Any]:
    """Stop the Gold MACD day-trade bot (systemctl stop macd-gold.service)."""
    if not SYSTEMCTL_PATH:
        raise HTTPException(status_code=500, detail="systemctl not available on this host")
    result = _run_systemctl_named(MACD_GOLD_SERVICE_NAME, "stop")
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip() or "systemctl stop failed"
        raise HTTPException(status_code=500, detail=detail)
    save_strategy_state("macd-gold", "stopped")
    LOGGER.info("[BOT] macd-gold stopped")
    return {"status": "stopped", "message": "Gold MACD day-trade bot stopped"}


# ── Static files (React SPA) ──────────────────────────────────────────────────
# Serve index.html with no-cache headers so browser always gets the latest build
from fastapi.responses import FileResponse

# ── Unified bot status ─────────────────────────────────────────────────────
def _compute_bot_status() -> dict[str, Any]:
    """Actual status assembly — one batched systemctl call for every strategy service."""
    # Map internal keys → configured systemd unit names (skip any that are unset).
    svc_names: dict[str, str] = {}
    if SYSTEMCTL_PATH:
        if BOT_SERVICE_NAME:
            svc_names["rsi"] = BOT_SERVICE_NAME
        if VWAP_ST_SERVICE_NAME:
            svc_names["vwap"] = VWAP_ST_SERVICE_NAME
        if BTC_RSI_EMA_SERVICE_NAME:
            svc_names["btc"] = BTC_RSI_EMA_SERVICE_NAME
        if ETH_RSI_EMA_SERVICE_NAME:
            svc_names["eth"] = ETH_RSI_EMA_SERVICE_NAME
        if SOL_RSI_EMA_SERVICE_NAME:
            svc_names["sol"] = SOL_RSI_EMA_SERVICE_NAME
        if NYORB_ETH_SERVICE_NAME:
            svc_names["nyorb_eth"] = NYORB_ETH_SERVICE_NAME
        if ORB_NAS_SERVICE_NAME:
            svc_names["orb_nas"] = ORB_NAS_SERVICE_NAME
        if ORB_OIL_SERVICE_NAME:
            svc_names["orb_oil"] = ORB_OIL_SERVICE_NAME
        if SMC_ALERT_SERVICE_NAME:
            svc_names["smc_alert"] = SMC_ALERT_SERVICE_NAME
        if VWAP_SCALP_SERVICE_NAME:
            svc_names["vwap_scalp"] = VWAP_SCALP_SERVICE_NAME
        if MACD_GOLD_SERVICE_NAME:
            svc_names["macd"] = MACD_GOLD_SERVICE_NAME
    statuses = _service_status_many(list(svc_names.values())) if svc_names else {}

    def _st(key: str) -> tuple[bool, int | None]:
        name = svc_names.get(key)
        s = statuses.get(name) if name else None
        return (bool(s and s["running"]), (s or {}).get("pid"))

    # RSI EMA: systemd unit if configured, else the in-process subprocess fallback.
    if "rsi" in svc_names:
        rsi_running, rsi_pid = _st("rsi")
    elif _bot_process is not None and _bot_process.poll() is None:
        rsi_running, rsi_pid = True, _bot_process.pid
    else:
        rsi_running, rsi_pid = False, None

    vwap_running, vwap_pid = _st("vwap")
    btc_running, btc_pid = _st("btc")
    eth_running, eth_pid = _st("eth")
    sol_running, sol_pid = _st("sol")
    nyorb_eth_running, nyorb_eth_pid = _st("nyorb_eth")
    orb_nas_running, orb_nas_pid = _st("orb_nas")
    orb_oil_running, orb_oil_pid = _st("orb_oil")
    smc_alert_running, smc_alert_pid = _st("smc_alert")
    vwap_scalp_running, vwap_scalp_pid = _st("vwap_scalp")
    macd_running, macd_pid = _st("macd")

    market = is_market_open()

    # ETH strategies
    rsi_eth_running = _rsi_eth is not None and getattr(_rsi_eth, "_initialized", False) and not getattr(_rsi_eth, "_paused", False)
    rsi_eth_status = _rsi_eth.get_status() if _rsi_eth is not None else {}

    # Load uptime started_at from MongoDB (only for running bots)
    rsi_started = load_strategy_started_at("rsi-ema") if rsi_running else None
    rsi_eth_started = load_strategy_started_at("rsi-eth") if rsi_eth_running else None
    vwap_started = load_strategy_started_at("vwap-st") if vwap_running else None
    btc_started = load_strategy_started_at("btc-rsi-ema") if btc_running else None
    eth_started = load_strategy_started_at("eth-rsi-ema") if eth_running else None
    sol_started = load_strategy_started_at("sol-rsi-ema") if sol_running else None
    nyorb_eth_started = load_strategy_started_at("nyorb-eth") if nyorb_eth_running else None
    orb_nas_started = load_strategy_started_at("orb-nas") if orb_nas_running else None
    orb_oil_started = load_strategy_started_at("orb-oil") if orb_oil_running else None
    smc_alert_started = load_strategy_started_at("smc-alert") if smc_alert_running else None
    vwap_scalp_started = load_strategy_started_at("vwap-scalp") if vwap_scalp_running else None
    macd_started = load_strategy_started_at("macd-gold") if macd_running else None

    return {
        "rsiEma": {"running": rsi_running, "pid": rsi_pid, "startedAt": rsi_started},
        "vwapSt": {"running": vwap_running, "pid": vwap_pid, "startedAt": vwap_started},
        "btcRsiEma": {"running": btc_running, "pid": btc_pid, "startedAt": btc_started},
        "ethRsiEma": {"running": eth_running, "pid": eth_pid, "startedAt": eth_started},
        "solRsiEma": {"running": sol_running, "pid": sol_pid, "startedAt": sol_started},
        "nyorbEth": {"running": nyorb_eth_running, "pid": nyorb_eth_pid, "startedAt": nyorb_eth_started},
        "orbNas": {"running": orb_nas_running, "pid": orb_nas_pid, "startedAt": orb_nas_started},
        "orbOil": {"running": orb_oil_running, "pid": orb_oil_pid, "startedAt": orb_oil_started},
        "smcAlert": {"running": smc_alert_running, "pid": smc_alert_pid, "startedAt": smc_alert_started},
        "vwapScalp": {"running": vwap_scalp_running, "pid": vwap_scalp_pid, "startedAt": vwap_scalp_started},
        "macdGold": {"running": macd_running, "pid": macd_pid, "startedAt": macd_started},
        "rsiEth": {
            "running": rsi_eth_running,
            "paused": getattr(_rsi_eth, "_paused", False) if _rsi_eth else False,
            "startedAt": rsi_eth_started,
            "session": rsi_eth_status.get("session"),
            "market_regime": rsi_eth_status.get("market_regime"),
            "regime_details": rsi_eth_status.get("regime_details", {}),
            "strategy_behavior": rsi_eth_status.get("strategy_behavior"),
            "market_open": rsi_eth_status.get("market_open", True),
        },
        "anyRunning": ((rsi_running or rsi_eth_running or vwap_running or btc_running or macd_running) or eth_running or sol_running) or nyorb_eth_running or orb_nas_running or orb_oil_running or smc_alert_running or vwap_scalp_running,
        "market": market,
    }


@app.get("/api/bot/status", tags=["bot"])
def api_bot_status() -> dict[str, Any]:
    """Unified status for all strategy bots (micro-cached; single batched systemctl)."""
    now = time.time()
    with _bot_status_lock:
        cached = _bot_status_cache["data"]
        if cached is not None and (now - _bot_status_cache["ts"]) < _BOT_STATUS_TTL:
            return cached
    data = _compute_bot_status()
    with _bot_status_lock:
        _bot_status_cache["ts"] = time.time()
        _bot_status_cache["data"] = data
    return data


@app.get("/api/market/status", tags=["market"])
def api_market_status() -> dict[str, Any]:
    """Check if forex market is currently open."""
    return is_market_open()


# Heartbeat name -> (systemd unit, bot-status key, max age in s, gold-only). A bot
# touches logs/heartbeat/<name> after every good cycle (core/heartbeat.py); older
# than max age while its unit runs = "active but blind" -> reported in bot_stalled
# and alerted by ops/healthcheck.sh. Gold bots are only judged while gold trades.
_BOT_HEARTBEATS: dict[str, tuple[str, str | None, int, bool]] = {
    "rsi-ema":   ("sean-algo",          "rsiEma",    600, False),
    "vwap-st":   ("vwap-st",            "vwapSt",    600, True),
    "macd-gold": ("macd-gold",          "macdGold",  900, True),
    "rsi-btc":   ("btc-rsi-ema",        "btcRsiEma", 600, False),
    "rsi-eth":   ("crypto-rsi-ema@eth", "ethRsiEma", 600, False),
    "rsi-sol":   ("crypto-rsi-ema@sol", "solRsiEma", 600, False),
    "nyorb-eth": ("nyorb@eth",          "nyorbEth",  600, False),
    "orb-nas":   ("orb-cfd@nas",        "orbNas",    600, False),
    "orb-oil":   ("orb-cfd@oil",        "orbOil",    600, False),
    "smc-alert": ("smc-alert",          "smcAlert",  600, False),
    "vwap-btc":  ("vwap-scalp",         "vwapScalp", 600, False),
    "resolver":  ("signal-resolver",    None,        900, False),
}
# Dashboard stop button -> bot_state "stopped" -> the healthcheck must not page for it.
_STOPPABLE_UNITS: dict[str, str] = {
    "rsi-ema": "sean-algo", "vwap-st": "vwap-st", "macd-gold": "macd-gold", "btc-rsi-ema": "btc-rsi-ema",
    "eth-rsi-ema": "crypto-rsi-ema@eth", "sol-rsi-ema": "crypto-rsi-ema@sol", "nyorb-eth": "nyorb@eth",
    "orb-nas": "orb-cfd@nas", "orb-oil": "orb-cfd@oil", "smc-alert": "smc-alert",
    "vwap-scalp": "vwap-scalp",
}


def _bot_liveness(status: dict[str, Any], market_open: bool) -> tuple[dict[str, Any], list[str], list[str]]:
    """(heartbeats, stalled names, deliberately stopped units) for /api/health."""
    try:
        from core.heartbeat import read_all as _read_heartbeats
        hb = _read_heartbeats()
    except Exception:  # noqa: BLE001
        hb = {}
    stopped: list[str] = []
    for state_id, unit in _STOPPABLE_UNITS.items():
        try:
            if load_strategy_state(state_id) == "stopped":
                stopped.append(unit)
        except Exception:  # noqa: BLE001
            pass
    stalled: list[str] = []
    now = time.time()
    for name, (unit, skey, max_age, gold_only) in _BOT_HEARTBEATS.items():
        if unit in stopped:
            continue
        if gold_only and not market_open:
            continue
        st = (status.get(skey) or {}) if skey else {"running": True}
        if not st.get("running"):
            continue
        age = (hb.get(name) or {}).get("age_s")
        if age is None:
            # no heartbeat yet: fine during the first max_age after the bot started
            started = st.get("startedAt")
            try:
                started_age = now - pd.Timestamp(started).timestamp() if started else None
            except Exception:  # noqa: BLE001
                started_age = None
            if started_age is None or started_age > max_age:
                stalled.append(name)
        elif age > max_age:
            stalled.append(name)
    return hb, stalled, stopped


@app.get("/api/health", tags=["health"])
def api_health() -> dict[str, Any]:
    """Lightweight readiness probe. Stays fast under load — never hits OANDA."""
    engine_ready = _stream_engine is not None
    m1 = 0
    if engine_ready:
        try:
            m1 = len(_stream_engine.store.get_all("M1") or [])
        except Exception:
            m1 = 0
    mongo_ok = False
    try:
        from core.mongo_store import _get_db
        mongo_ok = _get_db() is not None
    except Exception:
        mongo_ok = False
    status = api_bot_status()  # served from the micro-cache
    running = sum(1 for k in ("rsiEma", "vwapSt", "btcRsiEma", "ethRsiEma", "solRsiEma", "nyorbEth", "macdGold", "orbNas", "orbOil", "smcAlert", "vwapScalp") if (status.get(k) or {}).get("running"))
    market_open = bool((status.get("market") or {}).get("open"))
    # Stream liveness: the OANDA price stream can die while the process stays up
    # (it did, for 57h and 33h, while this probe still said "ok"). Report the
    # thread state and the age of the newest M1 tick, and degrade on a stale feed.
    stream_status = None
    thread_alive = None
    last_tick_age = None
    if engine_ready:
        eng = _stream_engine
        stream_status = (
            getattr(eng, "stream_status", None)
            or getattr(eng, "_status", None)
            or getattr(eng, "status", None)
        )
        th = getattr(eng, "_thread", None) or getattr(eng, "_stream_thread", None)
        thread_alive = bool(th.is_alive()) if th is not None else None
        try:
            last = eng.store.get_latest("M1")
            if last and last.get("time"):
                last_tick_age = int(time.time()) - int(last["time"])
        except Exception:
            last_tick_age = None
    # Stale = no tick for >5 min while the market has ALSO been open for >5 min.
    # Right after a reopen (daily break / Sunday) the newest tick is legitimately
    # up to an hour — or a weekend — old. The reopen time comes from the
    # DST-aware calendar via the cached market status.
    feed_stale = False
    since_open = (status.get("market") or {}).get("secondsSinceOpen")
    if market_open and last_tick_age is not None:
        if since_open is None:
            feed_stale = last_tick_age > 300
        else:
            feed_stale = min(last_tick_age, since_open) > 300
    healthy = engine_ready and m1 > 0 and thread_alive is not False and not feed_stale
    try:
        heartbeats, stalled, stopped_units = _bot_liveness(status, market_open)
    except Exception:  # noqa: BLE001
        heartbeats, stalled, stopped_units = {}, [], []
    return {
        "status": "ok" if healthy else "degraded",
        "bot_heartbeats": {k: v.get("age_s") for k, v in heartbeats.items()},
        "bot_stalled": stalled,
        "stopped_units": stopped_units,
        "uptime_seconds": round(time.time() - _APP_START_TIME, 1),
        "engine_initialized": engine_ready,
        "m1_candles": m1,
        "stream_status": stream_status,
        "stream_thread_alive": thread_alive,
        "last_tick_age_s": last_tick_age,
        "mongo_available": mongo_ok,
        "strategies_running": running,
        "market_open": market_open,
        "seconds_since_open": None if since_open is None else int(since_open),
        "time": int(time.time()),
    }


@app.post("/api/bot/rsi-ema/start", tags=["bot"])
def api_rsi_start() -> dict[str, Any]:
    """Start the RSI EMA bot (alias to /bot/start)."""
    result = bot_start()
    save_strategy_state("rsi-ema", "running")
    return result


@app.post("/api/bot/rsi-ema/stop", tags=["bot"])
def api_rsi_stop() -> dict[str, Any]:
    """Stop the RSI EMA bot (alias to /bot/stop)."""
    result = bot_stop()
    save_strategy_state("rsi-ema", "stopped")
    return result


@app.post("/api/bot/vwap-st/start", tags=["bot"])
def api_vwap_st_start() -> dict[str, Any]:
    """Start the VWAP + Supertrend live signal bot (systemctl start vwap-st.service)."""
    if not SYSTEMCTL_PATH:
        raise HTTPException(status_code=500, detail="systemctl not available on this host")
    result = _run_systemctl_named(VWAP_ST_SERVICE_NAME, "start")
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip() or "systemctl start failed"
        raise HTTPException(status_code=500, detail=detail)
    save_strategy_state("vwap-st", "running")
    LOGGER.info("[BOT] vwap-st started")
    return {"status": "started", "message": "VWAP + Supertrend live bot started"}


@app.post("/api/bot/vwap-st/stop", tags=["bot"])
def api_vwap_st_stop() -> dict[str, Any]:
    """Stop the VWAP + Supertrend live signal bot (systemctl stop vwap-st.service)."""
    if not SYSTEMCTL_PATH:
        raise HTTPException(status_code=500, detail="systemctl not available on this host")
    result = _run_systemctl_named(VWAP_ST_SERVICE_NAME, "stop")
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip() or "systemctl stop failed"
        raise HTTPException(status_code=500, detail=detail)
    save_strategy_state("vwap-st", "stopped")
    LOGGER.info("[BOT] vwap-st stopped")
    return {"status": "stopped", "message": "VWAP + Supertrend live bot stopped"}


@app.get("/api/bot/log-stream", tags=["bot"])
async def api_bot_log_stream():
    """Unified SSE log stream merging RSI EMA logs + XAU Scalp decision log."""
    async def event_generator():
        # FIX: Start from end of file — only show NEW logs, not the entire history
        last_log_line = 0
        last_rsi_eth_ts = 0
        first_poll = True
        yield f"data: {_json.dumps({'type':'connected','message':'Unified log stream connected'})}\n\n"
        while True:
            events = []
            # RSI EMA logs from file — only send NEW lines since last poll
            try:
                if LOG_PATH.exists():
                    lines = LOG_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
                    if first_poll:
                        last_log_line = max(0, len(lines) - 5)
                        first_poll = False
                    for line in lines[last_log_line:]:
                        if line.strip():
                            parsed = _parse_log_line(line)
                            msg = parsed.get("message", line)
                            # Try to parse JSON from the message to extract structured fields
                            raw_data = {}
                            try:
                                import json as _jj
                                jd = _jj.loads(msg) if msg.strip().startswith("{") else None
                                if jd:
                                    # RSI EMA logs have two formats:
                                    # 1. Strategy eval: signal_score, direction, session, breakdown, regime_details
                                    # 2. Market snapshot: event_type=market_snapshot, live_price
                                    is_snapshot = jd.get("event_type") == "market_snapshot"
                                    brkdwn = jd.get("breakdown", {})
                                    regime_d = jd.get("regime_details", {})
                                    price = jd.get("live_price") or jd.get("latest_closed_entry_close_price") or jd.get("latest_closed_trend_close_price") or ""
                                    raw_data = {
                                        "decision": jd.get("decision", ""),
                                        "direction": jd.get("direction", ""),
                                        "reason": jd.get("reason", jd.get("event_type", "")),
                                        "live_price": price,
                                        "signal_score": jd.get("signal_score"),
                                        "score_threshold": jd.get("score_threshold", 80),
                                        "symbol": jd.get("symbol", "XAUUSD"),
                                        "session": jd.get("session", ""),
                                        "market_regime": jd.get("market_regime", regime_d.get("regime", "")),
                                        "strategy_behavior": jd.get("strategy_behavior", regime_d.get("strategy_behavior", "")),
                                        "event_type": jd.get("event_type", ""),
                                        "rsi_ok": jd.get("rsi_filter"),
                                        "ema_ok": jd.get("trend_alignment"),
                                        "atr_ok": jd.get("atr_expansion"),
                                        "trend_bias": regime_d.get("trend_bias", jd.get("direction", "")),
                                        "conditions": {
                                            "rsi_ok": jd.get("rsi_filter"),
                                            "trend_alignment": jd.get("trend_alignment"),
                                            "atr_expansion": jd.get("atr_expansion"),
                                            "price_trigger": jd.get("price_trigger"),
                                            "session_filter": jd.get("session_filter"),
                                            "trend_bias": regime_d.get("trend_bias", ""),
                                        },
                                    }
                                    # Build readable message
                                    if jd.get("decision") == "SIGNAL":
                                        msg = f"SIGNAL {jd.get('direction','')} @ {price}"
                                    elif is_snapshot:
                                        msg = f"@ {price}"
                                    else:
                                        score_v = jd.get("signal_score", 0)
                                        thresh = jd.get("score_threshold", 80)
                                        sess = jd.get("session", "")
                                        reason = jd.get("reason", "")
                                        msg = f"{jd.get('decision','')} @ {price} — {reason}" if reason else f"@ {price} score:{score_v}/{thresh}"
                            except Exception:
                                raw_data = {"message": msg}
                            t_str = parsed.get("timestamp", "")
                            if t_str and len(t_str) > 10:
                                t_str = t_str[11:19]  # extract HH:MM:SS
                            events.append({
                                "strategy": "RSI-EMA",
                                "level": "SIGNAL" if raw_data.get("decision") == "SIGNAL" else parsed.get("level", "INFO"),
                                "message": msg,
                                "time": t_str,
                                "raw": raw_data,
                            })
                    last_log_line = len(lines)
            except Exception:
                pass
            # RSI-ETH decision log
            try:
                if _rsi_eth is not None:
                    import datetime as _dt
                    for entry in _rsi_eth.get_decision_log(limit=5):
                        ts = entry.get("ts", 0)
                        if ts > last_rsi_eth_ts:
                            last_rsi_eth_ts = ts
                            t_str = _dt.datetime.utcfromtimestamp(ts / 1000).strftime("%H:%M:%S") if ts else ""
                            conds = entry.get("conditions", {})
                            events.append({
                                "strategy": "ETH-RSI-15",
                                "level": "SIGNAL" if entry.get("decision") == "SIGNAL" else "INFO",
                                "message": f"{entry.get('decision','')} @ {entry.get('price','')} — {entry.get('reason','')}",
                                "time": t_str,
                                "raw": {
                                    "decision": entry.get("decision", ""),
                                    "direction": entry.get("direction", ""),
                                    "reason": entry.get("reason", ""),
                                    "live_price": entry.get("price"),
                                    "signal_score": entry.get("score"),
                                    "score_threshold": 80,
                                    "symbol": "ETHUSDT",
                                    "session": "24/7",
                                    "market_regime": "",
                                    "strategy_behavior": "",
                                    "conditions": conds,
                                },
                            })
            except Exception:
                pass
            for evt in events:
                yield f"data: {_json.dumps(evt)}\n\n"
            await asyncio.sleep(3)
    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"},
    )


@app.get("/dashboard/live-bot", include_in_schema=False)
def serve_live_bot_dashboard():
    """Old pre-React page (its HTML file is gone): send the visitor to the dashboard page."""
    return RedirectResponse(url="/live-bot", status_code=307)


@app.get("/dashboard/rsi-ema", include_in_schema=False)
def serve_rsi_ema_dashboard():
    """Dedicated RSI EMA dashboard page."""
    html = (STATIC_DIR / "index.html").read_text(encoding="utf-8")

    scalp_marker = "XAU SCALP STRATEGY WORKSPACE"
    registry_marker = "Strategy Registry"
    scalp_idx = html.find(scalp_marker)
    registry_idx = html.find(registry_marker, scalp_idx if scalp_idx != -1 else 0)
    if scalp_idx != -1 and registry_idx != -1 and scalp_idx < registry_idx:
        block_start = html.rfind("/*", 0, scalp_idx)
        block_end = html.rfind("/*", 0, registry_idx)
        if block_start != -1 and block_end != -1 and block_start < block_end:
            html = html[:block_start] + html[block_end:]

    bootstrap = """
<script>
try {
  localStorage.setItem('activeStrategy', 'rsi-ema');
  if (!localStorage.getItem('strategy:rsi-ema:tab')) {
    localStorage.setItem('strategy:rsi-ema:tab', 'chart');
  }
  localStorage.removeItem('strategy:xau-scalp:tab');
} catch (e) {}
</script>
""".strip()
    html = html.replace("<body>", f"<body>\n{bootstrap}", 1)

    return HTMLResponse(
        content=html,
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate",
            "Pragma": "no-cache",
            "Expires": "0",
        },
    )


@app.get("/dashboard", include_in_schema=False)
def dashboard_redirect():
    from fastapi.responses import RedirectResponse
    return RedirectResponse(url="/dashboard/rsi-ema", status_code=307)


# ── RSI ETH Strategy API ──────────────────────────────────────────────────────

@app.get("/api/rsi-eth/status", tags=["rsi-eth"])
def rsi_eth_status() -> dict[str, Any]:
    if _rsi_eth is None:
        return {"initialized": False, "error": "RSI ETH not available"}
    return _rsi_eth.get_status()

@app.get("/api/rsi-eth/signal/latest", tags=["rsi-eth"])
def rsi_eth_latest():
    if _rsi_eth is None:
        return {"signal": None}
    return {"signal": _rsi_eth.get_latest_signal()}

@app.get("/api/rsi-eth/signals/history", tags=["rsi-eth"])
def rsi_eth_history(limit: int = 20):
    if _rsi_eth is None:
        return {"signals": []}
    return {"signals": _rsi_eth.get_signal_history(min(limit, 100))}

@app.get("/api/rsi-eth/log", tags=["rsi-eth"])
def rsi_eth_log(limit: int = 100):
    if _rsi_eth is None:
        return {"log": []}
    return {"log": _rsi_eth.get_decision_log(min(limit, 100))}

@app.post("/api/rsi-eth/start", tags=["rsi-eth"])
async def rsi_eth_start():
    if _rsi_eth is None:
        raise HTTPException(503, "RSI ETH not available")
    if _rsi_eth._initialized and not _rsi_eth._paused:
        return {"status": "already_running"}
    await _rsi_eth.resume()
    save_strategy_state("rsi-eth", "running")
    return {"status": "started"}

@app.post("/api/rsi-eth/stop", tags=["rsi-eth"])
def rsi_eth_stop():
    if _rsi_eth is None:
        raise HTTPException(503, "RSI ETH not available")
    if _rsi_eth._paused:
        return {"status": "already_stopped"}
    _rsi_eth.stop()
    save_strategy_state("rsi-eth", "stopped")
    return {"status": "stopped"}


# ── ETH Backtesting ───────────────────────────────────────────────────────────

class EthBacktestRequest(BaseModel):
    strategy: str = "rsi-eth"
    start_date: str | None = None
    end_date: str | None = None
    starting_balance: float = 10_000.0
    risk_per_trade_pct: float = 0.75

_eth_backtest_lock = threading.Lock()

@app.post("/api/eth/backtest", tags=["eth"])
def eth_backtest(req: EthBacktestRequest) -> dict[str, Any]:
    """Run RSI-ETH backtest using Binance historical data."""
    if not _eth_backtest_lock.acquire(blocking=False):
        raise HTTPException(429, "ETH backtest already running.")
    try:
        from core.binance_client import fetch_history

        now_utc = pd.Timestamp.now(tz="UTC")
        today = now_utc.normalize()

        if req.start_date:
            start_utc = pd.Timestamp(req.start_date).tz_localize("UTC")
        else:
            start_utc = today - pd.Timedelta(days=30)

        if req.end_date:
            end_utc = pd.Timestamp(req.end_date).tz_localize("UTC") + pd.Timedelta(days=1)
        else:
            end_utc = today

        if end_utc <= start_utc:
            return {"error": "End date must be after start date.", "metrics": {}, "trades": [], "equity_curve": []}

        from_ms = int(start_utc.timestamp() * 1000)
        to_ms = int(end_utc.timestamp() * 1000)
        symbol = os.getenv("ETH_SYMBOL", "ETHUSDT")

        LOGGER.info("[ETH-BT] Fetching %s M15 candles %s → %s", symbol, req.start_date, req.end_date)
        candles = fetch_history(symbol=symbol, interval="15m", from_ms=from_ms, to_ms=to_ms)

        if not candles:
            return {"error": "No candle data returned from Binance.", "metrics": {}, "trades": [], "equity_curve": []}

        risk_frac = max(0.005, min(0.05, req.risk_per_trade_pct / 100.0))

        from strategies.rsi_eth.backtester import run_backtest

        trades, metrics, equity_curve = run_backtest(
            candles=candles,
            starting_balance=req.starting_balance,
            risk_per_trade=risk_frac,
        )

        # Sanitise
        trades_out = [{k: _safe_num(v) for k, v in t.items()} for t in trades]
        metrics_out = {}
        for k, v in metrics.items():
            if isinstance(v, dict):
                metrics_out[k] = v
            else:
                metrics_out[k] = _safe_num(v)

        LOGGER.info("[ETH-BT] %s complete — %d trades, %.1f%% win rate",
                     req.strategy, metrics_out.get("totalTrades", 0), metrics_out.get("winRate", 0))

        mongo_id = save_backtest_report(
            metrics=metrics_out, trades=trades_out, equity_curve=equity_curve,
            params={"strategy": req.strategy, "start_date": req.start_date, "end_date": req.end_date,
                    "starting_balance": req.starting_balance, "risk_per_trade_pct": req.risk_per_trade_pct},
        )

        return {"metrics": metrics_out, "trades": trades_out, "equity_curve": equity_curve, "mongo_id": mongo_id}

    except Exception as exc:
        LOGGER.error("[ETH-BT] error: %s", exc, exc_info=True)
        raise HTTPException(500, str(exc)) from exc
    finally:
        _eth_backtest_lock.release()


# ── ICT Minimal Backtest ──────────────────────────────────────────────────────

_ict_backtest_lock = threading.Lock()
_ict_backtest_cache: dict[str, Any] = {}

@app.post("/api/backtest/eth-ict-minimal/run", tags=["ict-backtest"])
def ict_minimal_run(days: int = 30) -> dict[str, Any]:
    """Run all 6 ICT variants on last N days of ETH/USDT 5M data."""
    if not _ict_backtest_lock.acquire(blocking=False):
        raise HTTPException(429, "ICT backtest already running.")
    try:
        from core.binance_client import fetch_history
        from strategies.ict_eth_minimal.backtester import run_all_variants

        now_ms = int(time.time() * 1000)
        from_ms = now_ms - days * 86400 * 1000

        LOGGER.info("[ICT-BT] Fetching %d days of ETH 5M + 15M data…", days)
        m5 = fetch_history(symbol="ETHUSDT", interval="5m", from_ms=from_ms, to_ms=now_ms)
        m15 = fetch_history(symbol="ETHUSDT", interval="15m", from_ms=from_ms, to_ms=now_ms)
        LOGGER.info("[ICT-BT] Fetched %d 5M + %d 15M candles", len(m5), len(m15))

        if len(m5) < 300:
            return {"error": f"Only {len(m5)} candles — need 300+", "variants": {}, "best": None}

        result = run_all_variants(m5, m15)
        _ict_backtest_cache["last"] = result
        _ict_backtest_cache["ts"] = time.time()

        if result.get("best"):
            b = result["best"]
            LOGGER.info("[ICT-BT] Best: %s (%s) — %.1f%% WR, %.1f trades/day, PF %.2f",
                        b["id"], b["name"], b["winRate"], b["tradesPerDay"], b["profitFactor"])

        # Save to MongoDB
        try:
            save_backtest_report(
                metrics=result.get("best", {}),
                trades=result["best"]["trades"] if result.get("best") else [],
                equity_curve=result["best"]["equityCurve"] if result.get("best") else [],
                params={"strategy": "ict-eth-minimal", "days": days,
                        "bestVariant": result["best"]["id"] if result.get("best") else None},
            )
        except Exception:
            pass

        return result
    except Exception as exc:
        LOGGER.error("[ICT-BT] error: %s", exc, exc_info=True)
        raise HTTPException(500, str(exc)) from exc
    finally:
        _ict_backtest_lock.release()

@app.get("/api/backtest/eth-ict-minimal/last", tags=["ict-backtest"])
def ict_minimal_last() -> dict[str, Any]:
    """Get last cached ICT backtest result."""
    if "last" not in _ict_backtest_cache:
        return {"error": "No results yet — run a backtest first", "variants": {}, "best": None}
    return _ict_backtest_cache["last"]

@app.get("/dashboard/backtest-eth-ict", include_in_schema=False)
def serve_ict_backtest():
    """Old pre-React page (its HTML file is gone): send the visitor to the dashboard page."""
    return RedirectResponse(url="/", status_code=307)

# ── XAU ICT Minimal Backtest ──────────────────────────────────────────────────

_xau_ict_backtest_lock = threading.Lock()
_xau_ict_backtest_cache: dict[str, Any] = {}

@app.post("/api/backtest/xau-ict-minimal/run", tags=["ict-backtest"])
def xau_ict_minimal_run(days: int = 30) -> dict[str, Any]:
    """Run all 6 ICT variants on last N days of XAU/USD M5 data (OANDA)."""
    if not _xau_ict_backtest_lock.acquire(blocking=False):
        raise HTTPException(429, "XAU ICT backtest already running.")
    try:
        from strategies.ict_xau_minimal.backtester import run_xau_ict_backtest

        LOGGER.info("[XAU-ICT-BT] Running %d-day ICT backtest on XAU/USD…", days)
        result = run_xau_ict_backtest(days=days)
        _xau_ict_backtest_cache["last"] = result
        _xau_ict_backtest_cache["ts"] = time.time()

        if result.get("best"):
            b = result["best"]
            LOGGER.info("[XAU-ICT-BT] Best: %s (%s) — %.1f%% WR, %.1f trades/day",
                        b["id"], b["name"], b["winRate"], b["tradesPerDay"])

        try:
            save_backtest_report(
                metrics=result.get("best", {}),
                trades=result["best"]["trades"] if result.get("best") else [],
                equity_curve=result["best"]["equityCurve"] if result.get("best") else [],
                params={"strategy": "ict-xau-minimal", "days": days,
                        "bestVariant": result["best"]["id"] if result.get("best") else None},
            )
        except Exception:
            pass

        return result
    except Exception as exc:
        LOGGER.error("[XAU-ICT-BT] error: %s", exc, exc_info=True)
        raise HTTPException(500, str(exc)) from exc
    finally:
        _xau_ict_backtest_lock.release()

@app.get("/api/backtest/xau-ict-minimal/last", tags=["ict-backtest"])
def xau_ict_minimal_last() -> dict[str, Any]:
    """Get last cached XAU ICT backtest result."""
    if "last" not in _xau_ict_backtest_cache:
        return {"error": "No results yet — run a backtest first", "variants": {}, "best": None}
    return _xau_ict_backtest_cache["last"]

@app.get("/dashboard/backtest-xau-ict", include_in_schema=False)
def serve_xau_ict_backtest():
    """Old pre-React page (its HTML file is gone): send the visitor to the dashboard page."""
    return RedirectResponse(url="/", status_code=307)

# ── ETH / Binance API routes ──────────────────────────────────────────────────

@app.get("/api/eth/status", tags=["eth"])
def eth_status() -> dict[str, Any]:
    """ETH engine status."""
    if _binance_engine is None:
        return {"available": False, "error": "Binance engine not running"}
    return {**_binance_engine.get_status(), "available": True}


@app.get("/api/eth/price", tags=["eth"])
def eth_price() -> dict[str, Any]:
    """Current ETH price."""
    if _binance_engine is None:
        return {"price": 0, "time": 0}
    return _binance_engine.get_price()


@app.get("/api/eth/candles/{timeframe}", tags=["eth"])
def eth_candles(timeframe: str, count: int = 200) -> dict[str, Any]:
    """Get ETH candles for a specific timeframe (M1/M5/M15/H1)."""
    tf = timeframe.upper()
    if tf not in ("M1", "M5", "M15", "H1"):
        raise HTTPException(400, "Invalid timeframe. Use: M1, M5, M15, H1")
    if _binance_engine is None:
        return {"candles": [], "timeframe": tf, "error": "Binance engine not running"}
    candles = _binance_engine.store.get_all(tf)
    if count:
        candles = candles[-count:]
    return {"candles": candles, "timeframe": tf, "count": len(candles)}


@app.get("/api/eth/stream/{timeframe}", tags=["eth"])
async def eth_stream(timeframe: str):
    """SSE endpoint for real-time ETH candle updates (same pattern as OANDA stream)."""
    tf = timeframe.upper()
    if tf not in ("M1", "M5", "M15", "H1", "ALL"):
        raise HTTPException(400, "Invalid timeframe")

    if _binance_engine is None:
        async def _error_gen():
            yield f"data: {_json.dumps({'type': 'error', 'detail': 'Binance engine not running'})}\n\n"
        return StreamingResponse(_error_gen(), media_type="text/event-stream")

    sub_id, queue = _binance_engine.subscribe()

    async def event_gen():
        try:
            # Send init with all candle data
            init_payload = {
                "type": "init",
                "symbol": _binance_engine.symbol,
                "candles": {
                    t: _binance_engine.store.get_all(t)
                    for t in ("M1", "M5", "M15", "H1")
                },
            }
            yield f"data: {_json.dumps(init_payload, default=str)}\n\n"

            while True:
                try:
                    raw = await asyncio.wait_for(queue.get(), timeout=30.0)
                    evt = _json.loads(raw)
                    evt_tf = evt.get("timeframe", "")
                    # Filter by requested timeframe (or pass all if ALL)
                    if tf == "ALL" or evt_tf == tf or evt.get("type") in ("init", "status"):
                        yield f"data: {raw}\n\n"
                except asyncio.TimeoutError:
                    yield ": heartbeat\n\n"
        finally:
            _binance_engine.unsubscribe(sub_id)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"},
    )


@app.get("/dashboard/crypto", include_in_schema=False)
def serve_crypto_dashboard():
    """Old pre-React page (its HTML file is gone): send the visitor to the dashboard page."""
    return RedirectResponse(url="/charts", status_code=307)


@app.get("/", include_in_schema=False)
def serve_index():
    return FileResponse(
        str(STATIC_DIR / "index.html"),
        media_type="text/html",
        headers={"Cache-Control": "no-store, no-cache, must-revalidate", "Pragma": "no-cache"},
    )

# ── RSI ETH Optimizer (read-only parameter testing) ───────────────────────────
_optimizer_running = False
_optimizer_result = None

@app.post("/api/rsi-eth/optimizer/run")
async def rsi_eth_optimizer_run():
    """Run RSI EMA parameter optimizer on historical ETH data."""
    global _optimizer_running, _optimizer_result
    if _optimizer_running:
        return {"error": "Optimizer already running", "status": "running"}

    _optimizer_running = True
    _optimizer_result = None

    try:
        import asyncio
        loop = asyncio.get_event_loop()

        def _run():
            global _optimizer_result, _optimizer_running
            try:
                from core.binance_client import fetch_history

                LOGGER.info("[OPTIMIZER] Fetching 30 days of ETH candles...")

                now_ms = int(time.time() * 1000)
                days_30_ms = 30 * 24 * 60 * 60 * 1000
                from_ms = now_ms - days_30_ms

                candles_5m = fetch_history("ETHUSDT", "5m", from_ms, now_ms)
                candles_15m = fetch_history("ETHUSDT", "15m", from_ms, now_ms)

                LOGGER.info("[OPTIMIZER] Fetched %d 5M + %d 15M candles. Starting optimization...",
                           len(candles_5m), len(candles_15m))

                from strategies.rsi_eth.optimizer import run_optimizer
                result = run_optimizer(candles_5m, candles_15m)

                _optimizer_result = result
                LOGGER.info("[OPTIMIZER] Complete — %d combos tested in %.1fs, %d meet target",
                           result["totalCombinations"], result["elapsedSeconds"], result["meetsTarget"])
            except Exception as exc:
                LOGGER.error("[OPTIMIZER] error: %s", exc, exc_info=True)
                _optimizer_result = {"error": str(exc)}
            finally:
                _optimizer_running = False

        import threading
        t = threading.Thread(target=_run, daemon=True)
        t.start()

        return {"status": "started", "message": "Optimizer started — fetching 30 days of data..."}

    except Exception as exc:
        _optimizer_running = False
        return {"error": str(exc)}

@app.get("/api/rsi-eth/optimizer/status")
async def rsi_eth_optimizer_status():
    """Get optimizer status and results."""
    if _optimizer_running:
        return {"status": "running"}
    if _optimizer_result is not None:
        return {"status": "complete", "result": _optimizer_result}
    return {"status": "idle"}


# SEAN SCHOOL quiz bot (/api/school/*, page /school). Must be registered before the SPA catch-all.
try:
    from web.school import router as _school_router
    app.include_router(_school_router)
except Exception as _school_exc:  # noqa: BLE001
    LOGGER.warning("[SCHOOL] quiz bot not loaded: %s", _school_exc)

# NEWS page (/api/news/*, page /news): economic-calendar countdowns + live gold headlines.
try:
    from web.news import router as _news_router
    app.include_router(_news_router)
except Exception as _news_exc:  # noqa: BLE001
    LOGGER.warning("[NEWS] news page not loaded: %s", _news_exc)

# TRADE TRACKING (/api/tracking/*, page /trade-tracking): MT5 account journal synced by the SeanAlgoTracker EA.
# Page endpoints need the dashboard login; /api/tracking/sync checks the per-account sync key.
try:
    from web.tracking import router as _tracking_router
    app.include_router(_tracking_router)
except Exception as _tracking_exc:  # noqa: BLE001
    LOGGER.warning("[TRACKING] trade tracking not loaded: %s", _tracking_exc)

# Dashboard LOGIN for the domain (/login, /logout, /api/auth/*). nginx gates https://seanalgo.tech with
# auth_request -> /api/auth/check; if this router is missing that path 404s (see serve_spa), so the
# domain stays closed instead of open.
try:
    from web.auth import router as _auth_router
    app.include_router(_auth_router)
except Exception as _auth_exc:  # noqa: BLE001
    LOGGER.error("[AUTH] login not loaded (domain stays locked): %s", _auth_exc)

# Serve compiled React/Vite assets
app.mount("/assets", StaticFiles(directory=str(STATIC_DIR / "assets")), name="assets")

@app.get("/favicon.svg", include_in_schema=False)
def serve_favicon():
    return FileResponse(str(STATIC_DIR / "favicon.svg"))

# SPA catch-all - serve React index.html for every unmatched route
@app.get("/{full_path:path}", include_in_schema=False)
async def serve_spa(full_path: str):
    # Unknown API paths are a 404, never the SPA page: the nginx login gate reads any 2xx from
    # /api/auth/check as "allowed", so this must not answer 200 if web.auth failed to load.
    if full_path == "api" or full_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="Not Found")
    # Same headers as "/": a cached deep-link index.html would point at a hashed
    # bundle that no longer exists after a deploy.
    return FileResponse(
        str(STATIC_DIR / "index.html"),
        media_type="text/html",
        headers={"Cache-Control": "no-store, no-cache, must-revalidate", "Pragma": "no-cache"},
    )


# ── Entry point ───────────────────────────────────────────────────────────────
if __name__ == "__main__":
    port = int(os.getenv("PORT", "8000"))
    LOGGER.info("Starting SEAN0-ALGO dashboard on http://0.0.0.0:%s", port)
    # Loopback by default: nginx (:80) is the only public entry point, so :8000 is
    # no longer reachable from the internet. timeout_graceful_shutdown lets uvicorn
    # cancel the long-lived SSE generators on SIGTERM instead of hanging the stop.
    uvicorn.run(
        "web.web_server:app",
        host=os.getenv("BIND_HOST", "127.0.0.1"),
        port=port,
        reload=False,
        timeout_graceful_shutdown=5,
    )

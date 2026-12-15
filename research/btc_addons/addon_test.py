"""BTC RSI EMA add-on test (2026-12-15).

Question (owner): which extra setup makes the live BTC RSI EMA entry better -
  1 pullback entry (limit into the breakout candle / FVG / EMA9 instead of market)
  2 "don't trade into demand / supply" (opposite FVG in the path, premium/discount)
  3 real delta check (Binance taker buy volume)
  4 displacement check on the signal candle
  5 structure target (next liquidity pool) / skip when the pool is closer than 1R

Baseline = the LIVE bot (btc_rsi_ema_live.py): engine.evaluate_signal on BTCUSDT M5 (RSI 55/45, M15 EMA50/200,
breakout of the prior candle + the engine's filters), session 12-18 UTC, daily cap 8, cooldown 3 bars,
SL 1.5 x ATR, TP 1.5 x ATR (1:1), market entry at the next bar open, no time exit (24 h safety cap),
every fired signal is its own trade (that is how the resolver scores the live record).

Honesty rules
  * Only data up to the signal bar's close is used for every decision.
  * Stop first when a bar touches both stop and target.
  * Limit orders: valid 6 bars, cancelled if the signal's own 1R target trades first; on the fill bar only the
    stop counts.
  * Cost 0.02 % of price round trip (about the Exness BTCUSDm spread); 0.06 % reported as a stress test.
  * Pass mark (stated to the owner before the run): better total R AND smaller max drawdown than the baseline,
    better in BOTH years (2025, 2026) and in >= 4 of 6 four-month windows, keeping >= 50 % of the trades.

Usage (VPS):  cd /opt/sean0algo && PYTHONPATH=. nice -n 19 .venv/bin/python research/btc_addons/addon_test.py [--combos A,B,...]
Writes research/btc_addons/out/results_<tag>.json and prints a table.
"""
from __future__ import annotations

import argparse
import io
import json
import os
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
os.environ.setdefault("OANDA_API_KEY", "not-used-by-this-test")

from backtests import backtest_forex_engine as engine  # noqa: E402
from core.indicator_engine import IndicatorEngine  # noqa: E402

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
OUT = HERE / "out"

START = pd.Timestamp("2025-01-01", tz="UTC")
END = pd.Timestamp("2026-12-15 12:00", tz="UTC")
WARM = pd.Timedelta(days=20)
SESSION = (12, 18)
CAP, COOLDOWN = 8, 3
SL_ATR, TP_ATR = 1.5, 1.5
MAX_HOLD = 288
COST, COST_STRESS = 0.0002, 0.0006
LIMIT_BARS = 6
WINDOWS = [("2025-01-01", "2025-05-01"), ("2025-05-01", "2025-09-01"), ("2025-09-01", "2026-01-01"),
           ("2026-01-01", "2026-05-01"), ("2026-05-01", "2026-09-01"), ("2026-09-01", "2026-12-16")]
URL = "https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=5m&startTime={a}&endTime={b}&limit=1000"


# ───────────────────────────── data ─────────────────────────────
def fetch() -> pd.DataFrame:
    f = DATA / "BTCUSDT_M5.pkl"
    if f.exists():
        return pd.read_pickle(f)
    DATA.mkdir(parents=True, exist_ok=True)
    a0, b0 = int((START - WARM).timestamp() * 1000), int(END.timestamp() * 1000)
    step = 1000 * 300_000

    def chunk(a: int) -> list:
        for k in range(6):
            try:
                with urllib.request.urlopen(URL.format(a=a, b=min(a + step - 1, b0)), timeout=30) as r:
                    return json.loads(r.read())
            except Exception:  # noqa: BLE001
                time.sleep(1 + 2 * k)
        raise RuntimeError(f"chunk {a} failed")

    with ThreadPoolExecutor(6) as ex:
        parts = list(ex.map(chunk, range(a0, b0, step)))
    rows = [(k[0], float(k[1]), float(k[2]), float(k[3]), float(k[4]), float(k[5]), float(k[9])) for p in parts for k in p]
    df = pd.DataFrame(rows, columns=["t", "open", "high", "low", "close", "volume", "tb"]).drop_duplicates("t").sort_values("t")
    df["timestamp"] = pd.to_datetime(df["t"], unit="ms", utc=True)
    df = df[["timestamp", "open", "high", "low", "close", "volume", "tb"]].reset_index(drop=True)
    df.to_pickle(f)
    return df


class _Null(io.StringIO):
    def write(self, *_a, **_k):
        return 0


def build(raw: pd.DataFrame) -> tuple[pd.DataFrame, list[dict], pd.DataFrame]:
    ind = IndicatorEngine()
    base = raw[["timestamp", "open", "high", "low", "close", "volume"]].copy()
    e = ind.add_indicators(base).reset_index(drop=True)
    e["tb"] = raw["tb"].to_numpy()
    c15 = engine.resample_to_15m(base)
    t15 = engine.add_adx14(ind.add_indicators(c15))
    lookup = t15.set_index("timestamp", drop=False).sort_index()

    engine.session_allowed = lambda *_a, **_k: True       # the crypto bots bypass the gold session gate
    ts = e["timestamp"]
    c, h, l, rsi = e["close"], e["high"], e["low"], e["rsi14"]
    cand = ((c > h.shift(1)) & (rsi > engine.BUY_RSI_THRESHOLD)) | ((c < l.shift(1)) & (rsi < engine.SELL_RSI_THRESHOLD))
    idx = np.where(cand.to_numpy() & (ts >= START).to_numpy() & (ts < END).to_numpy())[0]
    null = _Null()
    sigs = []
    for i in idx:
        ev = engine.evaluate_signal(entry_df=e, trend_lookup=lookup, signal_index=int(i), start_utc=START, end_utc=END,
                                    trace_handle=null)
        s = ev["signal"]
        if s is not None:
            sigs.append({"i": int(i), "ts": ts.iloc[i], "dir": s["direction"], "atr": float(s["atr_value"])})
    return e, sigs, c15.reset_index(drop=True)


# ───────────────────────────── features ─────────────────────────────
class F:
    def __init__(self, e: pd.DataFrame, c15: pd.DataFrame):
        self.o, self.h, self.l, self.c = (e[k].to_numpy(float) for k in ("open", "high", "low", "close"))
        self.ts = e["timestamp"]
        self.n = len(e)
        self.ema9 = e["close"].ewm(span=9, adjust=False).mean().to_numpy()
        d = (2 * e["tb"] - e["volume"])
        self.delta = d.to_numpy()
        self.absmed = d.abs().rolling(20, min_periods=20).median().to_numpy()
        self.cvd6 = d.rolling(6, min_periods=6).sum().to_numpy()
        self.hh96 = e["high"].rolling(96, min_periods=96).max().to_numpy()
        self.ll96 = e["low"].rolling(96, min_periods=96).min().to_numpy()
        # M15 bars: usable at M5 bar i once the 15m bar has closed (start + 15m <= M5 close = ts_i + 5m)
        self.h15, self.l15 = c15["high"].to_numpy(float), c15["low"].to_numpy(float)
        ep = pd.Timestamp("1970-01-01", tz="UTC")
        self.t15_close = ((c15["timestamp"] + pd.Timedelta(minutes=15) - ep) // pd.Timedelta(seconds=1)).to_numpy("int64")
        self.ts_close = ((self.ts + pd.Timedelta(minutes=5) - ep) // pd.Timedelta(seconds=1)).to_numpy("int64")

    # FVGs whose 3rd candle is in [i-look, i]; kind 'bull' zone (h[k-2], l[k]) / 'bear' zone (h[k], l[k-2]); unfilled at i
    @staticmethod
    def _fvgs(h, l, last: int, look: int, kind: str):
        out = []
        for k in range(max(2, last - look), last + 1):
            if kind == "bull" and l[k] > h[k - 2]:
                lo, hi = h[k - 2], l[k]
                if k == last or l[k + 1: last + 1].min() > lo:
                    out.append((lo, hi))
            if kind == "bear" and h[k] < l[k - 2]:
                lo, hi = h[k], l[k - 2]
                if k == last or h[k + 1: last + 1].max() < hi:
                    out.append((lo, hi))
        return out

    def opposite_fvg_in_path(self, i: int, d: str, entry: float, tp: float) -> bool:
        kind = "bull" if d == "SELL" else "bear"
        zones = self._fvgs(self.h, self.l, i, 96, kind)
        j15 = int(np.searchsorted(self.t15_close, self.ts_close[i], side="right")) - 1
        if j15 >= 2:
            zones += self._fvgs(self.h15, self.l15, j15, 32, kind)
        lo_p, hi_p = (tp, entry) if d == "SELL" else (entry, tp)
        return any(z_lo < hi_p and z_hi > lo_p for z_lo, z_hi in zones)

    def range_pos(self, i: int) -> float:
        rng = self.hh96[i] - self.ll96[i]
        return (self.c[i] - self.ll96[i]) / rng if rng > 0 else 0.5

    def signal_fvg(self, i: int, d: str):
        if d == "SELL" and self.h[i] < self.l[i - 2]:
            return self.h[i], self.l[i - 2]
        if d == "BUY" and self.l[i] > self.h[i - 2]:
            return self.h[i - 2], self.l[i]
        return None

    def nearest_pool(self, i: int, d: str, entry: float):
        """Nearest unswept M5 swing (2/2 fractal, confirmed by bar i) beyond entry in the trade direction, last 288 bars."""
        best = None
        for k in range(max(2, i - 288), i - 1):
            if k + 2 > i:
                break
            if d == "SELL":
                lv = self.l[k]
                if lv == self.l[k - 2: k + 3].min() and lv < entry and self.l[k + 1: i + 1].min() > lv:
                    best = lv if best is None else max(best, lv)
            else:
                lv = self.h[k]
                if lv == self.h[k - 2: k + 3].max() and lv > entry and self.h[k + 1: i + 1].max() < lv:
                    best = lv if best is None else min(best, lv)
        return best


# ───────────────────────────── trade simulation ─────────────────────────────
def walk(f: F, d: str, start_j: int, fill: float, sl: float, tp: float, fill_bar_stop_only: bool):
    last = min(f.n - 1, start_j + MAX_HOLD)
    for j in range(start_j, last + 1):
        hit_sl = f.h[j] >= sl if d == "SELL" else f.l[j] <= sl
        hit_tp = f.l[j] <= tp if d == "SELL" else f.h[j] >= tp
        if j == start_j and fill_bar_stop_only:
            hit_tp = False
        if hit_sl:
            return sl, j
        if hit_tp:
            return tp, j
    return f.c[last], last


def r_of(d: str, fill: float, exit_p: float, sl: float, cost: float) -> float:
    risk = abs(fill - sl)
    pnl = (fill - exit_p) if d == "SELL" else (exit_p - fill)
    return (pnl - fill * cost) / risk


def trade(f: F, s: dict, spec: dict):
    """Return (R, R_stress) or None when the order never filled / the trade is skipped."""
    i, d, atr = s["i"], s["dir"], s["atr"]
    if i + 1 >= f.n:
        return None
    sgn = -1 if d == "SELL" else 1
    anchor = f.c[i]
    sig_sl, sig_tp = anchor - sgn * SL_ATR * atr, anchor + sgn * TP_ATR * atr
    entry_kind = spec.get("entry", "market")

    if entry_kind == "market":
        fill = f.o[i + 1]
        sl = fill - sgn * SL_ATR * atr
        tp_r = spec.get("tp_r_fn")
        tp = tp_r(fill, sl) if tp_r else fill + sgn * TP_ATR * atr
        exit_p, _ = walk(f, d, i + 1, fill, sl, tp, False)
        return r_of(d, fill, exit_p, sl, COST), r_of(d, fill, exit_p, sl, COST_STRESS), r_of(d, fill, exit_p, sl, 0.0)

    # limit entries
    if entry_kind == "p50":
        L = (f.h[i] + f.l[i]) / 2
    elif entry_kind == "ema9":
        L = max(f.ema9[i], anchor) if d == "SELL" else min(f.ema9[i], anchor)
    elif entry_kind == "fvg":
        z = f.signal_fvg(i, d)
        if z is None:
            return None
        L = (z[0] + z[1]) / 2
    else:
        raise ValueError(entry_kind)
    if spec.get("stops") == "anchor":
        sl, tp = sig_sl, sig_tp
        if (d == "SELL" and L >= sl) or (d == "BUY" and L <= sl):
            return None
        if abs(L - sl) < 0.5 * SL_ATR * atr:          # auto trader refuses a stop under half the signal's
            return None
    for j in range(i + 1, min(f.n, i + 1 + LIMIT_BARS)):
        touched = f.h[j] >= L if d == "SELL" else f.l[j] <= L
        if touched:
            fill = max(f.o[j], L) if d == "SELL" else min(f.o[j], L)
            if spec.get("stops") != "anchor":
                sl, tp = fill - sgn * SL_ATR * atr, fill + sgn * TP_ATR * atr
            exit_p, _ = walk(f, d, j, fill, sl, tp, True)
            return r_of(d, fill, exit_p, sl, COST), r_of(d, fill, exit_p, sl, COST_STRESS), r_of(d, fill, exit_p, sl, 0.0)
        target_first = f.l[j] <= sig_tp if d == "SELL" else f.h[j] >= sig_tp
        if target_first:
            return None
    return None


# ───────────────────────────── add-on filters ─────────────────────────────
def make_variants(f: F) -> dict[str, dict]:
    def room_fvg(s):
        i, d, atr = s["i"], s["dir"], s["atr"]
        tp = f.c[i] + (-1 if d == "SELL" else 1) * TP_ATR * atr
        return not f.opposite_fvg_in_path(i, d, f.c[i], tp)

    def pd_ok(th):
        return lambda s: (f.range_pos(s["i"]) >= th) if s["dir"] == "SELL" else (f.range_pos(s["i"]) <= 1 - th)

    def delta_sign(s):
        return (f.delta[s["i"]] < 0) if s["dir"] == "SELL" else (f.delta[s["i"]] > 0)

    def delta_strong(s):
        i = s["i"]
        return delta_sign(s) and np.isfinite(f.absmed[i]) and abs(f.delta[i]) >= f.absmed[i]

    def cvd_ok(s):
        v = f.cvd6[s["i"]]
        return np.isfinite(v) and ((v < 0) if s["dir"] == "SELL" else (v > 0))

    def disp(body_atr, outer):
        def ok(s):
            i, d, atr = s["i"], s["dir"], s["atr"]
            rng = f.h[i] - f.l[i]
            if rng <= 0:
                return False
            body = abs(f.c[i] - f.o[i])
            where = (f.c[i] - f.l[i]) / rng
            return body >= body_atr * atr and ((where <= outer) if d == "SELL" else (where >= 1 - outer))
        return ok

    def pool_far(s):
        i, d, atr = s["i"], s["dir"], s["atr"]
        p = f.nearest_pool(i, d, f.c[i])
        return p is None or abs(f.c[i] - p) >= SL_ATR * atr

    def struct_tp_fn(s):
        i, d, atr = s["i"], s["dir"], s["atr"]
        p = f.nearest_pool(i, d, f.c[i])

        def fn(fill, sl):
            risk = abs(fill - sl)
            sgn = -1 if d == "SELL" else 1
            if p is None:
                return fill + sgn * 2 * risk
            tgt = p - sgn * 0.1 * atr            # just before the pool
            dist = min(abs(tgt - fill), 3 * risk)
            return fill + sgn * dist
        return fn

    V = {
        "BASE": {"filter": None},
        "1a P50 limit 1:1": {"entry": "p50"},
        "1b P50 limit keep SL/TP": {"entry": "p50", "stops": "anchor"},
        "1c EMA9 limit 1:1": {"entry": "ema9"},
        "1d EMA9 limit keep SL/TP": {"entry": "ema9", "stops": "anchor"},
        "1e FVG limit 1:1": {"entry": "fvg"},
        "1f FVG limit keep SL/TP": {"entry": "fvg", "stops": "anchor"},
        "2a no opp FVG in path": {"filter": room_fvg},
        "2b prem/disc 0.4": {"filter": pd_ok(0.4)},
        "2b' prem/disc 0.3": {"filter": pd_ok(0.3)},
        "2c 2a + 2b": {"filter": lambda s: room_fvg(s) and pd_ok(0.4)(s)},
        "3a delta sign": {"filter": delta_sign},
        "3b delta strong": {"filter": delta_strong},
        "3c CVD 6 bars": {"filter": cvd_ok},
        "4a displacement 1.0ATR/25%": {"filter": disp(1.0, 0.25)},
        "4b displacement 0.7ATR/33%": {"filter": disp(0.7, 0.33)},
        "5a pool >= 1R (filter)": {"filter": pool_far},
        "5b pool >= 1R + pool TP": {"filter": pool_far, "tp_dyn": struct_tp_fn},
    }
    V["_fns"] = {"room_fvg": room_fvg, "pd04": pd_ok(0.4), "delta_sign": delta_sign, "delta_strong": delta_strong,
                 "cvd": cvd_ok, "disp10": disp(1.0, 0.25), "disp07": disp(0.7, 0.33), "pool_far": pool_far,
                 "struct_tp": struct_tp_fn}
    return V


def run_variant(f: F, sigs: list[dict], spec: dict) -> list[dict]:
    flt = spec.get("filter")
    day, count, last = None, 0, None
    out = []
    for s in sigs:
        ts = s["ts"]
        if not (SESSION[0] <= ts.hour < SESSION[1]):
            continue
        if flt is not None and not flt(s):
            continue
        if ts.date() != day:
            day, count = ts.date(), 0
        if count >= CAP or (last is not None and ts - last < pd.Timedelta(minutes=5 * COOLDOWN)):
            continue
        count += 1
        last = ts
        sp = dict(spec)
        if "tp_dyn" in spec:
            sp["tp_r_fn"] = spec["tp_dyn"](s)
        r = trade(f, s, sp)
        out.append({"ts": ts, "R": None if r is None else r[0], "Rs": None if r is None else r[1],
                    "R0": None if r is None else r[2]})
    return out


def metrics(rows: list[dict]) -> dict:
    t = [r for r in rows if r["R"] is not None]
    R = np.array([r["R"] for r in t]) if t else np.array([])
    Rs = np.array([r["Rs"] for r in t]) if t else np.array([])
    cum = np.cumsum(R) if len(R) else np.array([0.0])
    dd = float((cum - np.maximum.accumulate(np.concatenate([[0.0], cum]))[1:]).min()) if len(R) else 0.0
    pos, neg = R[R > 0].sum(), -R[R < 0].sum()
    m = {"orders": len(rows), "n": len(t), "win": round(100 * float((R > 0).mean()), 1) if len(R) else 0.0,
         "avgR": round(float(R.mean()), 3) if len(R) else 0.0, "totR": round(float(R.sum()), 1),
         "PF": round(float(pos / neg), 2) if neg > 0 else None, "maxDD": round(dd, 1),
         "totR_cost06": round(float(Rs.sum()), 1),
         "totR_gross": round(float(sum(r["R0"] for r in t)), 1)}
    for y in (2025, 2026):
        m[f"R{y}"] = round(float(sum(r["R"] for r in t if r["ts"].year == y)), 1)
    m["win_R"] = [round(float(sum(r["R"] for r in t if pd.Timestamp(a, tz="UTC") <= r["ts"] < pd.Timestamp(b, tz="UTC"))), 1)
                  for a, b in WINDOWS]
    return m


def verdict(m: dict, b: dict) -> str:
    better_w = sum(1 for x, y in zip(m["win_R"], b["win_R"]) if x > y)
    checks = {
        "totR": m["totR"] > b["totR"], "DD": m["maxDD"] > b["maxDD"], "2025": m["R2025"] > b["R2025"],
        "2026": m["R2026"] > b["R2026"], "windows": better_w >= 4, "trades": m["n"] >= 0.5 * b["n"],
    }
    m["better_windows"] = better_w
    m["random_skip_R"] = round(b["avgR"] * m["n"], 1)          # same trade count, trades dropped at random
    checks["beats_random"] = m["avgR"] >= b["avgR"] + 0.02
    m["checks"] = checks
    return "PASS" if all(checks.values()) else "fail (" + ", ".join(k for k, v in checks.items() if not v) + ")"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--combos", default="", help="semicolon list of '+'-joined filter fn names, e.g. room_fvg+delta_sign")
    ap.add_argument("--combo-entry", default="market", help="entry for combos: market|p50|ema9|fvg")
    ap.add_argument("--combo-stops", default="", help="'anchor' to keep the signal SL/TP on limit entries")
    args = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)

    t0 = time.time()
    cache = DATA / "signals.pkl"
    raw = fetch()
    gaps = int((raw["timestamp"].diff() > pd.Timedelta(minutes=5)).sum())
    print(f"bars {len(raw)}  {raw['timestamp'].iloc[0]} -> {raw['timestamp'].iloc[-1]}  gaps {gaps}  ({time.time()-t0:.0f}s)")
    if cache.exists():
        e, sigs, c15 = pd.read_pickle(cache)
    else:
        e, sigs, c15 = build(raw)
        pd.to_pickle((e, sigs, c15), cache)
    print(f"signals (all hours) {len(sigs)}  ({time.time()-t0:.0f}s)")
    f = F(e, c15)
    V = make_variants(f)
    fns = V.pop("_fns")

    if args.combos:
        V = {"BASE": V["BASE"]}
        for combo in args.combos.split(";"):
            parts = [p for p in combo.split("+") if p]
            filt = [fns[p] for p in parts if p != "struct_tp"]
            spec = {"filter": (lambda s, filt=filt: all(g(s) for g in filt)) if filt else None}
            if args.combo_entry != "market":
                spec["entry"] = args.combo_entry
                if args.combo_stops:
                    spec["stops"] = args.combo_stops
            if "struct_tp" in parts:
                spec["tp_dyn"] = fns["struct_tp"]
            V[f"{combo} | {args.combo_entry}{'/' + args.combo_stops if args.combo_stops else ''}"] = spec

    res = {}
    for name, spec in V.items():
        res[name] = metrics(run_variant(f, sigs, spec))
    base = res["BASE"]
    for name, m in res.items():
        m["verdict"] = "baseline" if name == "BASE" else verdict(m, base)

    hdr = f"{'variant':34s} {'orders':>6s} {'n':>5s} {'win%':>5s} {'avgR':>6s} {'totR':>7s} {'PF':>5s} {'maxDD':>6s} {'R2025':>7s} {'R2026':>7s} {'@.06%':>7s} {'gross':>7s} {'rand':>6s}  windows (4-month R)                         verdict"
    print(hdr)
    for name, m in res.items():
        print(f"{name:34s} {m['orders']:6d} {m['n']:5d} {m['win']:5.1f} {m['avgR']:6.3f} {m['totR']:7.1f} {str(m['PF']):>5s} {m['maxDD']:6.1f} "
              f"{m['R2025']:7.1f} {m['R2026']:7.1f} {m['totR_cost06']:7.1f} {m['totR_gross']:7.1f} {m.get('random_skip_R', m['totR']):6.1f}  {str(m['win_R']):44s} {m['verdict']}")
    tag = "combos" if args.combos else "single"
    (OUT / f"results_{tag}.json").write_text(json.dumps(res, indent=1, default=str))
    print(f"done in {time.time()-t0:.0f}s -> {OUT / f'results_{tag}.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

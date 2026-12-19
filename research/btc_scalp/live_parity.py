"""live_parity.py <first day> <last day>: drives the real live bot (vwap_scalp_live.check_candle) over history, one
30-minute close at a time with a fake feed, and compares its alerts with the backtest, then scores them with the live
resolver's own _resolve_one. No network, no Telegram, no Mongo."""
import asyncio, logging, os, sys, tempfile
from pathlib import Path
from unittest.mock import MagicMock
import pandas                                                              # before the stubs: it looks for pytz itself
for name in ("dotenv", "telegram", "telegram.request", "pymongo", "certifi", "requests", "requests.adapters", "urllib3", "urllib3.util.retry", "pytz"):
    try:
        __import__(name)
    except Exception:
        sys.modules[name] = MagicMock()                                    # network packages the PC lacks; never called here
REPO = Path(__file__).resolve().parents[2]; sys.path.insert(0, str(REPO))
import vwap_scalp_live as bot
import resolve_outcomes as res
from free import *
logging.disable(logging.CRITICAL)
a, z = ms(sys.argv[1]), ms(sys.argv[2])
D = load("BTCUSDT"); C1 = dict(fam="vwapx", tf="M30", x=1.0, N=0, filt="none", sess="all", sl=1.0)
ts = pd.to_datetime(D.t, unit="ms", utc=True); M5 = pd.DataFrame(dict(timestamp=ts, open=D.o, high=D.h, low=D.l, close=D.c, volume=D.v))
b = D.tf("M30"); M30 = pd.DataFrame(dict(timestamp=pd.to_datetime(b["t"], unit="ms", utc=True), open=b["o"], high=b["h"], low=b["l"], close=b["c"], volume=vol(D, "M30")))


class Feed:
    at = None
    def fetch_klines(self, tf, n, closed_only):                            # newest n candles incl. the one that just opened
        f = M5 if tf == "5m" else M30
        return f.iloc[max(0, (i := int(f["timestamp"].searchsorted(self.at, "right"))) - n):i].reset_index(drop=True)
    def fetch_live_price(self):
        return {"price": float(M5["open"].iloc[int(M5["timestamp"].searchsorted(self.at))])}


async def main():
    bot.STATE_PATH = Path(tempfile.gettempdir()) / f"parity_{os.getpid()}.json"; bot.STATE_PATH.unlink(missing_ok=True)
    feed, sent, docs = Feed(), [], []
    async def send(text): sent.append(text); return True
    t = M30["timestamp"]; bars = t[(t >= pd.Timestamp(a, unit="ms", tz="UTC")) & (t < pd.Timestamp(z, unit="ms", tz="UTC"))]
    for at in bars:
        feed.at = at
        state = bot.load_state(bot.STATE_PATH)                             # a restart before every candle
        if state.get("last_bar") != str(at)[:19]:
            await bot.check_candle(feed, state, at, send, lambda **k: docs.append(k), now=lambda: at + pd.Timedelta(seconds=4))
    bot.STATE_PATH.unlink(missing_ok=True)
    return bars, sent, docs

bars, sent, docs = asyncio.run(main())
bt = run(D, C1, 3.0, (a, z), SP["BTC"])
key = lambda t_, s, e, sl, tp: (int(t_), s, round(e, 2), round(sl, 2), round(tp, 2))
B = {key(x["t_in"], x["side"], x["entry"], x["stop"], x["target"]) for x in bt}
L = {key(pd.Timestamp(d["entry_time_utc"], tz="UTC").value // 10**6, 1 if d["direction"] == "BUY" else -1, d["entry_price"], d["stop_loss"], d["take_profit"]) for d in docs}
print(f"{sys.argv[1]} -> {sys.argv[2]}: {len(bars)} candles | backtest {len(B)} trades, bot {len(L)} alerts, {len(sent)} messages | only backtest {len(B - L)}, only bot {len(L - B)}")
for k in sorted(B ^ L)[:6]: print("  differs:", pd.Timestamp(k[0], unit="ms"), "backtest" if k in B else "bot", k[1:])
by, bad, n = {x["t_in"]: x for x in bt}, 0, 0
for d in docs:
    x = by.get(pd.Timestamp(d["entry_time_utc"], tz="UTC").value // 10**6)
    if not x: continue
    i = int(np.searchsorted(D.t, x["t_in"])); w = M5.iloc[max(0, i - 5):i + 160].reset_index(drop=True); n += 1
    r = res._resolve_one({**d, "sent_at": d["entry_time_utc"]}, w)
    sd = x["side"]; g = x["gross"] * abs(x["entry"] - x["stop"])
    want = {"target": "WIN", "stop": "LOSS"}.get(x["why"]) or ("WIN" if g - x["entry"] * d["cost_pct"] > 0 else "LOSS")
    ok = r and r[0] == want and (x["why"] == "stop" or abs(sd * (r[1] - x["entry"]) - g) < 0.02)
    bad += not ok
    if not ok and bad < 5: print("  scored differently:", pd.Timestamp(x["t_in"], unit="ms"), x["why"], round(x["gross"], 2), r)
print(f"resolver scoring: {n} signals, {bad} differ")
if sent: print("\n" + sent[-1])

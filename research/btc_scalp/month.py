"""month.py [days]: the BTC VWAP-cross scalp (C1, 3R) over the last N days -> out/month.json + text. Dhaka days.
Needs data/BTC_RECENT_M5.npz: ../btc_swing/fetch_data.py BTCUSDT 2026-09-01 now BTC_RECENT"""
from free import *
C1 = dict(fam="vwapx", tf="M30", x=1.0, N=0, filt="none", sess="all", sl=1.0); H6 = 6 * 3_600_000
D = load("BTC_RECENT"); days = int(sys.argv[1]) if len(sys.argv) > 1 else 30
end = int(D.t[-1] + 5 * MIN); t0 = ((end + H6) // 86_400_000 - days) * 86_400_000 - H6; sp = (t0, end)
iso = lambda t: pd.Timestamp(int(t) + H6, unit="ms")
def split(tr):                                                 # a trade still running at the last candle is not a result
    op = [x for x in tr if x["t_out"] == D.t[-1] and x["why"] == "time" and x["hours"] < 12]; return [x for x in tr if x not in op], op
def s2(tr): f, n = stats([{"r": q["gross"]} for q in tr]), stats(tr); return f, n
tr, op = split(run(D, C1, 3.0, sp, SP["BTC"])); f, n = s2(tr)
print("period (Dhaka)", iso(t0), "->", iso(end), "| BTC", D.c[np.searchsorted(D.t, t0)], "->", D.c[-1])
fm = lambda lab, q: print(f"{lab:16s} n{len(q):3d} win {s2(q)[0]['win']:.0f}% TP {sum(x['why']=='target' for x in q)} SL {sum(x['why']=='stop' for x in q)} time {sum(x['why']=='time' for x in q)} | before {s2(q)[0]['net']:+.1f}R PF {s2(q)[0]['pf']:.2f} DD {s2(q)[0]['dd']:.1f} | after {s2(q)[1]['net']:+.1f}R PF {s2(q)[1]['pf']:.2f} DD {s2(q)[1]['dd']:.1f}")
fm("ALL 3R", tr); fm("buys", [x for x in tr if x["side"] == 1]); fm("sells", [x for x in tr if x["side"] == -1]); print("open now:", [(str(iso(x["t_in"])), x["side"], x["entry"], round(x["stop"]), round(x["target"])) for x in op])
for rr in (2.0, 2.5, 4.0): fm(f"target {rr}R", split(run(D, C1, rr, sp, SP["BTC"]))[0])
df = pd.DataFrame(tr); df["d"] = [iso(t) for t in df.t_in]; wk = ((df.t_in - t0) // (7 * 86_400_000)).astype(int)
for w, g_ in df.groupby(wk): fm(f"{iso(t0 + w * 7 * 86_400_000):%d %b} week", g_.to_dict("records"))
for a, b, l in ((0, 6, "00-06"), (6, 12, "06-12"), (12, 18, "12-18"), (18, 24, "18-24")): fm(f"Dhaka {l}", [x for x in tr if a <= iso(x["t_in"]).hour < b])
dd = df.groupby(df.d.dt.date).agg(n=("r", "size"), r=("r", "sum")); alld = pd.date_range(iso(t0).date(), iso(end).date()).date; dd = dd.reindex(alld, fill_value=0)
print("per day", dd.n.value_counts().sort_index().to_dict(), "best", dd.r.idxmax(), round(dd.r.max(), 1), "worst", dd.r.idxmin(), round(dd.r.min(), 1), "up days", int((dd.r > 0).sum()), "down", int((dd.r < 0).sum()))
k = b = 0
for x in tr: k = k + 1 if x["r"] < 0 else 0; b = max(b, k)
print("losing streak", b, "| stop $ median", round(np.median([abs(x["entry"] - x["stop"]) for x in tr])), "| cost per trade R", round(np.mean([x["gross"] - x["r"] for x in tr]), 3), "| TP hours", round(np.median([x["hours"] for x in tr if x["why"] == "target"] or [0]), 1))
F = load("BTCUSDT"); fu = [x for x in run(F, C1, 3.0, sp, SP["BTC"]) if x["t_out"] < F.t[-1] - 13 * 3_600_000]; same = {(x["t_in"], round(x["r"], 6)) for x in fu} - {(x["t_in"], round(x["r"], 6)) for x in tr}
print("check against the 7-year file:", len(fu), "trades,", len(same), "differ")
L = [run(F, C1, 3.0, (TEST[0] + i * 86_400_000, TEST[0] + (i + 30) * 86_400_000), SP["BTC"]) for i in range(0, 700, 10)]; z = np.array([[sum(x["gross"] for x in q), sum(x["r"] for x in q)] for q in L])
print("30-day windows last 2y: before costs median %+.1f, middle 80%% %+.1f..%+.1f | after median %+.1f, %+.1f..%+.1f, up %.0f%%" % (np.median(z[:, 0]), *np.percentile(z[:, 0], (10, 90)), np.median(z[:, 1]), *np.percentile(z[:, 1], (10, 90)), 100 * (z[:, 1] > 0).mean()), "| this month better than", round(100 * (z[:, 1] < n["net"]).mean()), "%")
import run3, confirm2
Lk, _ = confirm2.locked(); q = run3.sig3(D, "H2", *[Lk[k_] for k_ in confirm2.K[1:]]); print("2-hour breakout same month:", [(str(iso(x["t_in"])), x["side"], x["why"], round(x["r"], 2)) for x in simulate(D, "H2", q, 2.0, sp)])
(OUT / "month.json").write_text(json.dumps(dict(t0=t0, end=end, trades=tr, open=op, free=f, net=n, px=[[int(a), float(c)] for a, c in zip(D.t[::6], D.c[::6]) if a >= t0]), default=float))

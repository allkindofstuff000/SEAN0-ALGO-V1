"""verify2.py look | random | detail | pooled : checks on the locked 2-hour breakout + thrust (confirm2.locked)."""
import copy, json, sys
from confirm2 import *
L, _ = locked(); tf = "H2"; args = [L[k] for k in K[1:]]
what = sys.argv[1]
iso = lambda t: str(pd.Timestamp(int(t), unit="ms"))[:16]
if what == "look":
    D = load("BTCUSDT"); tot = bad = 0
    key = lambda X, s: (int(X.tf(tf)["t"][s[0]]), s[1], round(float(s[4]), 6))
    full = [key(D, s) for s in sig3(D, tf, *args)]
    for cut in ("2022-05-12 07:35", "2024-03-05 19:10", "2025-10-10 21:20", "2026-06-02 03:55", "2026-12-01 13:05"):
        C = copy.copy(D); n = int(np.searchsorted(D.t, ms(cut))); C._tf, C._cache = {}, {}
        for f in "tohlcv": setattr(C, f, getattr(D, f)[:n])
        a = [key(C, s) for s in sig3(C, tf, *args)]; b = [k for k in full if k[0] <= C.tf(tf)["t"][-1]]
        tot += len(b); bad += len(set(a) ^ set(b))
    print(f"look-ahead: {tot} signals compared, {bad} differences")
    tr = simulate(D, tf, sig3(D, tf, *args), RR, TEST); miss = 0
    for x in tr:                                              # every last-2-year trade again with a plain loop
        i = int(np.searchsorted(D.t, x["t_in"])); sd, why = x["side"], "time"
        for k in range(i, min(len(D.t), i + model.HOLD[tf] * 24)):
            if (D.l[k] <= x["stop"]) if sd == 1 else (D.h[k] >= x["stop"]): why = "stop"; break
            if (D.h[k] >= x["target"]) if sd == 1 else (D.l[k] <= x["target"]): why = "target"; break
        miss += why != x["why"] or int(D.t[k]) != x["t_out"]
    print(f"plain-loop replay of {len(tr)} trades: {miss} differ")
    b = D.tf(tf); s = sig3(D, tf, *args)[-1]; i = s[0]
    print(f"newest signal: {'BUY' if s[1] == 1 else 'SELL'} closed {iso(b['t'][i] + 120 * MIN)} UTC at {b['c'][i]:.0f}, ATR now {b['atr'][-1]:.0f}, BTC {D.c[-1]:.0f}")
    print(f"50-bar range now: {b['l'][-50:].min():.0f} - {b['h'][-50:].max():.0f}")
    for x in tr[-4:]: print("  ", "BUY " if x["side"] == 1 else "SELL", iso(x["t_in"]), f"{x['entry']:.0f} SL {x['stop']:.0f} TP {x['target']:.0f}", x["why"], iso(x["t_out"]), f"{x['r']:+.2f}R")
if what == "random":
    rng = np.random.default_rng(11)
    for name, sp, lab in (("BTCUSDT", TEST, "BTC last 2y"), ("BTCUSDT_OLD", (ms("2018-03-01"), ms("2021-01-01")), "BTC 2018-20"), ("ETHUSDT", TEST, "ETH last 2y")):
        D = load(name); tr = simulate(D, tf, sig3(D, tf, *args), RR, sp); me = stats(tr); b = D.tf(tf)
        bars = np.flatnonzero((b["t"] >= sp[0]) & (b["t"] < sp[1] - 110 * 120 * MIN) & (np.arange(len(b["t"])) > 210)); av, wr = [], []
        for _ in range(1000):
            s = stats(simulate(D, tf, [(i, x["side"], np.nan, np.nan, L["sl"] * b["atr"][i]) for i, x in zip(rng.choice(bars, len(tr)), tr)], RR, sp, one_at_a_time=False)); av.append(s["avg"]); wr.append(s["win"])
        print(f"{lab}: ours win {me['win']:.1f}% avg {me['avg']:+.3f} | random win {np.mean(wr):.1f}% avg {np.mean(av):+.3f} | random as good in {np.mean(np.array(av) >= me['avg']):.1%}")
if what == "detail":
    D = load("BTCUSDT"); S = sig3(D, tf, *args); tr = simulate(D, tf, S, RR, TEST); g1 = lambda z: g(stats(z))
    y1 = ms("2025-12-19"); print("last 2y ", g1(tr)); print("last 1y ", g1([x for x in tr if x["t_in"] >= y1]))
    print("buys    ", g1([x for x in tr if x["side"] == 1])); print("sells   ", g1([x for x in tr if x["side"] == -1]))
    hy = [ms(x) for x in ("2024-12-19", "2025-06-19", "2025-12-19", "2026-06-19", "2026-12-19")]
    print("half-years R", [round(float(sum(x["r"] for x in tr if hy[k] <= x["t_in"] < hy[k + 1])), 1) for k in range(4)])
    for w in ("target", "stop", "time"):
        h = [x["hours"] for x in tr if x["why"] == w]
        if h: print(f"{w:6s} {len(h)} ({len(h) / len(tr):.0%}) hours median {np.median(h):.1f} middle half {np.percentile(h, 25):.1f}-{np.percentile(h, 75):.1f} 90% {np.percentile(h, 90):.1f}")
    run = best = 0
    for x in tr: run = run + 1 if x["r"] < 0 else 0; best = max(best, run)
    rp = np.median([x["risk_pct"] for x in tr]); print(f"longest losing streak {best} | stop {rp:.2f}% target {2 * rp:.2f}% | trades a month {len(tr) / 24:.1f}")
if what == "pooled":
    P = []; parts = [("BTCUSDT_OLD", "2018-20"), ("ETHUSDT", "last 2y")] + [(c + "USDT", s) for c in ("BNB", "SOL", "XRP", "LTC") for s in ("2021-24", "last 2y")]
    for nm, sp in parts: P += json.loads((out / f"c2_{nm}_H2_0.json").read_text())[sp]["trades"]
    def line(lab, Q):
        r = np.array([q[1] for q in Q]); m = np.array([q[0] // (30 * 86_400_000) for q in Q]); u = np.unique(m); rng = np.random.default_rng(5)
        sm = np.array([r[m == k].sum() for k in u]); cn = np.array([(m == k).sum() for k in u]); ix = rng.integers(0, len(u), (20000, len(u)))
        bs = sm[ix].sum(1) / cn[ix].sum(1)
        print(f"{lab}: n{len(r)} win {(r > 0).mean():.1%} {r.sum():+.1f}R avg {r.mean():+.3f} 90% range {np.percentile(bs, 5):+.3f}..{np.percentile(bs, 95):+.3f} chance avg<=0 {np.mean(bs <= 0):.1%}")
    line("all data that did not choose it (BTC 18-20, ETH last 2y, 4 coins)", P)
    J = lambda nm, sp: json.loads((out / f"c2_{nm}_H2_0.json").read_text())[sp]["trades"]
    line("BTC only: 2018-20 + last 2y", J("BTCUSDT_OLD", "2018-20") + J("BTCUSDT", "last 2y"))
    line("4 other coins", [q for c in ("BNB", "SOL", "XRP", "LTC") for s in ("2021-24", "last 2y") for q in J(c + "USDT", s)])

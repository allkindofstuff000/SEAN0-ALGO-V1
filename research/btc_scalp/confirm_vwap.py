"""confirm_vwap.py data <NAME> | rr | look | random | detail : the M30 VWAP-cross scalp, locked as
C1 = all hours, 1 ATR on the other side (2.4 a day); C2 = rule pick, 12-21 UTC, 0.5 ATR. Stop 1 ATR, target 3R, 12 h limit."""
import copy
from free import *
C1 = dict(fam="vwapx", tf="M30", x=1.0, N=0, filt="none", sess="all", sl=1.0); C2 = dict(C1, x=0.5, sess="12-21")
w = sys.argv[1]; B = SP["BTC"]
def line(lab, tr, days):
    f, n = stats([{"r": q["gross"]} for q in tr]), stats(tr)
    return f"{lab:24s} n{f['n']:5d} {f['n'] / days:.1f}/day win {f['win']:.1f}% PF {f['pf']:.2f} before costs {f['net']:+5.0f}R t{f['t']:+.1f} | after costs PF {n['pf']:.2f} {n['net']:+5.0f}R DD {n['dd']:.0f}"
if w == "data":
    nm = sys.argv[2]; g_ = nm == "XAU"; D = loadg() if g_ else load(nm); c = SP["XAU"] if g_ else B
    spans = {"2018-20": OLD} if nm == "BTCUSDT_OLD" else {"2019-24": GP, "last 2y": GT} if g_ else {"2021-24": PICK, "last 2y": TEST}
    for lab, sp in spans.items():
        for cn, p in (("C1", C1), ("C2", C2)): print(line(f"{nm[:8]} {lab} {cn}", run(D, p, 3.0, sp, c), DAYS(sp) * c["wd"]))
if w == "rr":
    D, O_ = load("BTCUSDT"), load("BTCUSDT_OLD")
    for rr in (1.5, 2.0, 2.5, 3.0, 4.0):
        for lab, d, sp in (("2018-20", O_, OLD), ("2021-24", D, PICK), ("last 2y", D, TEST)): print(line(f"BTC C1 {rr}R {lab}", run(d, C1, rr, sp, B), DAYS(sp)))
if w == "look":
    D = load("BTCUSDT"); key = lambda X, s: (int(X.tf("M30")["t"][s[0]]), s[1], round(float(s[4]), 6)); full = [key(D, s) for s in sigs(D, C1)]; tot = bad = 0
    for cut in ("2022-05-12 07:35", "2024-03-05 19:10", "2025-10-10 21:20", "2026-12-01 13:05"):
        C = copy.copy(D); n = int(np.searchsorted(D.t, ms(cut))); C._tf, C._cache = {}, {}
        for f in "tohlcv": setattr(C, f, getattr(D, f)[:n])
        a = [key(C, s) for s in sigs(C, C1)]; b = [k for k in full if k[0] <= C.tf("M30")["t"][-1]]; tot += len(b); bad += len(set(a) ^ set(b))
    tr = run(D, C1, 3.0, TEST, B); miss = 0
    for x in tr:
        i = int(np.searchsorted(D.t, x["t_in"])); sd, why = x["side"], "time"
        for k in range(i, min(len(D.t), i + 144)):
            if (D.l[k] <= x["stop"]) if sd == 1 else (D.h[k] >= x["stop"]): why = "stop"; break
            if (D.h[k] >= x["target"]) if sd == 1 else (D.l[k] <= x["target"]): why = "target"; break
        miss += why != x["why"] or int(D.t[k]) != x["t_out"]
    print(f"look-ahead: {tot} signals, {bad} differences | plain replay of {len(tr)} trades: {miss} differ")
if w == "random":
    rng = np.random.default_rng(3)
    for lab, nm, sp in (("last 2y", "BTCUSDT", TEST), ("2018-20", "BTCUSDT_OLD", OLD)):
        D = load(nm); tr = run(D, C1, 3.0, sp, B); b = D.tf("M30"); me = np.mean([q["gross"] for q in tr]); av = []
        bars = np.flatnonzero((b["t"] >= sp[0]) & (b["t"] < sp[1] - 86_400_000) & (np.arange(len(b["t"])) > 210))
        for _ in range(120): av.append(np.mean([q["gross"] for q in simulate(D, "M30", [(i, x["side"], np.nan, np.nan, b["atr"][i]) for i, x in zip(rng.choice(bars, len(tr)), tr)], 3.0, sp, one_at_a_time=False)]))
        print(f"random entries {lab}: ours {me:+.3f}R before costs, random {np.mean(av):+.3f}R (best of 120 {max(av):+.3f}), as good in {np.mean(np.array(av) >= me):.0%}")
if w == "detail":
    D = load("BTCUSDT"); tr = run(D, C1, 3.0, TEST, B); y1 = ms("2025-12-19"); print(line("last 1 year", [x for x in tr if x["t_in"] >= y1], 365))
    for s, l in ((1, "buys"), (-1, "sells")): print(line("last 2y " + l, [x for x in tr if x["side"] == s], 730))
    m = pd.DataFrame(dict(d=pd.to_datetime([x["t_in"] for x in tr], unit="ms") + pd.Timedelta(hours=6), g=[x["gross"] for x in tr], r=[x["r"] for x in tr]))
    mo = m.groupby(m.d.dt.strftime("%Y-%m"))[["g", "r"]].sum(); pd_ = m.groupby(m.d.dt.date).size().reindex(pd.date_range("2024-12-20", "2026-12-18").date, fill_value=0)
    print("trades per day:", (pd_.value_counts(normalize=True).sort_index() * 100).round().to_dict(), "| losing months before costs", int((mo.g < 0).sum()), "after", int((mo.r < 0).sum()), "of", len(mo))
    for y in ("target", "stop", "time"):
        z = [x for x in tr if x["why"] == y]; print(f"{y} {len(z) / len(tr):.0%} median {np.median([x['hours'] for x in z]):.1f} h, avg {np.mean([x['gross'] for x in z]):+.2f}R")
    k = best = 0
    for x in tr: k = k + 1 if x["gross"] < 0 else 0; best = max(best, k)
    rp = np.median([x["risk_pct"] for x in tr]); print(f"losing streak {best} | stop {rp:.2f}% target {3 * rp:.2f}% | cost per trade {np.mean([x['gross'] - x['r'] for x in tr]):.3f}R | BTC {D.c[-1]:.0f} ATR now {D.tf('M30')['atr'][-1]:.0f}")
    e = np.cumsum([x["gross"] for x in tr]); print(f"max drop before costs {np.max(np.maximum.accumulate(np.r_[0, e]) - np.r_[0, e]):.0f}R")

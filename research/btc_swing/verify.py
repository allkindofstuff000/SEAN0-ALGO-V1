"""Engine checks: (1) no look-ahead: signals from data cut at T must equal the full-data signals before T;
(2) two trades replayed bar by bar with plain loops; (3) pooled fresh-data result; (4) newest signal of each candidate."""
import copy, json, re
from model import *
src = open(Path(__file__).with_name("confirm.py"), encoding="utf-8").read()
CAND = eval(re.search(r"CAND = (\{.*?\n\})", src, re.S).group(1))
D = Data(); out = Path(__file__).with_name("out")

bad = tot = 0
for cut in ("2023-03-10 13:35", "2025-08-21 06:10", "2026-11-03 21:50"):
    T = ms(cut); C = copy.copy(D); n = int(np.searchsorted(D.t, T))
    C.t, C.o, C.h, C.l, C.c = (x[:n] for x in (D.t, D.o, D.h, D.l, D.c)); C._tf, C._cache = {}, {}
    for nm, (fam, p, rr) in CAND.items():
        key = lambda X, s: (int(X.tf(p["tf"])["t"][s[0]]), s[1], *(None if np.isnan(v) else round(float(v), 4) for v in s[2:]))
        lim = C.tf(p["tf"])["t"][-1]
        a = [key(C, s) for s in signals(C, fam, p)]; b = [k for k in (key(D, s) for s in signals(D, fam, p)) if k[0] <= lim]
        tot += len(b); d = set(a) ^ set(b)
        if d: bad += len(d); print("DIFF", nm, cut, sorted(d)[-3:])
print(f"look-ahead check: {tot} signals compared, {bad} differences")

for nm in ("sweep_h4", "macd_h1"):
    j = json.loads((out / f"confirm_{nm}.json").read_text()); x = j["trades"][-3]; sd = x["side"]
    i = int(np.searchsorted(D.t, x["t_in"])); why = None
    assert abs(D.o[i] - x["entry"]) < 1e-9
    for k in range(i, len(D.t)):
        if (D.l[k] <= x["stop"]) if sd == 1 else (D.h[k] >= x["stop"]): why = "stop"; break
        if (D.h[k] >= x["target"]) if sd == 1 else (D.l[k] <= x["target"]): why = "target"; break
    iso = lambda t: str(pd.Timestamp(t, unit="ms"))[:16]
    print(f"hand check {nm}: {'BUY' if sd == 1 else 'SELL'} {iso(x['t_in'])} at {x['entry']:.0f} SL {x['stop']:.0f} TP {x['target']:.0f} -> loop {why} {iso(D.t[k])} | engine {x['why']} {iso(x['t_out'])} {x['r']:+.2f}R")

print("\npooled FRESH data (BTC 2018-20, BTC last 2y, ETH 2021-26):")
for nm, (fam, p, rr) in CAND.items():
    r = []
    for d, spans in ((Data("BTCUSDT_OLD"), [(ms("2018-03-01"), ms("2021-01-01"))]), (D, [TEST]), (Data("ETHUSDT"), [PICK, TEST])):
        s = signals(d, fam, p)
        for sp in spans: r += simulate(d, p["tf"], s, rr, sp)
    s = stats(r); print(f"  {nm:13s} n{s['n']:5d} win {s['win']:.0f}% PF {s['pf']:.2f} {s['net']:+.1f}R avg {s['avg']:+.3f} t {s['t']:+.2f}")

print(f"\nnow: BTC {D.c[-1]:.0f} at {pd.Timestamp(D.t[-1], unit='ms')} UTC")
for nm, (fam, p, rr) in CAND.items():
    b = D.tf(p["tf"]); s = signals(D, fam, p)[-1]; tr = simulate(D, p["tf"], signals(D, fam, p), rr, (TEST[0], D.t[-1] + 1))[-1]
    print(f"  {nm:13s} ATR {b['atr'][-1]:.0f} | newest signal {'BUY' if s[1] == 1 else 'SELL'} closed {pd.Timestamp(b['t'][s[0]] + TFS[p['tf']] * MIN, unit='ms')} | last trade in {pd.Timestamp(tr['t_in'], unit='ms')} out {pd.Timestamp(tr['t_out'], unit='ms')} {tr['why']} entry {tr['entry']:.0f} SL {tr['stop']:.0f} TP {tr['target']:.0f}")

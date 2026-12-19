"""run2.py <family>: every setting on BTC + ETH 2021-24 (PICK). TEST is stored, pick2.py only chooses on PICK."""
import json, sys
from model2 import *
fam = sys.argv[1]; B, E = load("BTCUSDT"), load("ETHUSDT"); rows = []
Y = [ms(f"{y}-01-01") for y in range(2021, 2025)] + [PICK[1]]
for tf in TF2:
    for x in GRID2[fam]:
        for f in FILT:
            for sl in SLS:
                sb, se = signals2(B, fam, tf, x, f, sl), signals2(E, fam, tf, x, f, sl)
                a, e = simulate(B, tf, sb, RR, PICK), simulate(E, tf, se, RR, PICK)
                rows.append(dict(fam=fam, tf=tf, x=x, filt=f, sl=sl, btc=stats(a), eth=stats(e), both=stats(a + e),
                    years=[sum(q["r"] for q in a if Y[k] <= q["t_in"] < Y[k + 1]) for k in range(4)], test=stats(simulate(B, tf, sb, RR, TEST))))
Path(__file__).with_name("out").joinpath(f"g2_{fam}.json").write_text(json.dumps(rows)); print(fam, len(rows))

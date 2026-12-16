"""Are liquidity pools magnets? How often price reaches each pool vs a plain level at the same distance.

For each pool and its window (Asia high/low from 07:00 to 21:00 UTC, London high/low from 12:00 to 21:00 UTC,
PDH/PDL during the day, PWH/PWL during the week, PMH/PML during the month):
  dist = how far the pool is from the price at the window start, in ATR of that frame;
  hit  = the window trades through the pool.
Baseline = the chance that the window's own move from its start reaches that same distance, taken from ALL windows
of that frame (up-moves for pools above, down-moves for pools below). If pools are magnets, hit% > baseline%.
Also prints the with-trend / against-trend split of the sweep fades from study.py (daily close vs EMA50).
"""
import os

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "..", "crt", "data")


def load(tf):
    return pd.read_pickle(os.path.join(DATA, f"XAU_USD_{tf}.pkl.gz")).sort_values("time").reset_index(drop=True)


def atr(df, n=14):
    pc = df["c"].shift(1)
    tr = np.maximum(df["h"] - df["l"], np.maximum((df["h"] - pc).abs(), (df["l"] - pc).abs()))
    return tr.rolling(n, min_periods=n).mean().shift(1)  # known at the window start


def frame_test(df, name):
    a = atr(df)
    rows = []
    for i in range(15, len(df)):
        o, h, l = df["o"].iat[i], df["h"].iat[i], df["l"].iat[i]
        ph, pl = df["h"].iat[i - 1], df["l"].iat[i - 1]
        if not np.isfinite(a.iat[i]) or a.iat[i] <= 0:
            continue
        rows.append(dict(up=(h - o) / a.iat[i], dn=(o - l) / a.iat[i],
                         dh=(ph - o) / a.iat[i], dl=(o - pl) / a.iat[i], hit_h=h >= ph, hit_l=l <= pl))
    r = pd.DataFrame(rows)
    up_sorted, dn_sorted = np.sort(r["up"].to_numpy()), np.sort(r["dn"].to_numpy())
    exc = np.concatenate([up_sorted, dn_sorted])
    exc.sort()

    def base(d):
        return 1 - np.searchsorted(exc, d, "left") / len(exc)

    out = []
    for side, dcol, hcol in (("high", "dh", "hit_h"), ("low", "dl", "hit_l")):
        s = r[r[dcol] > 0]
        for lo_, hi_ in ((0, 0.5), (0.5, 1.0), (1.0, 2.0), (2.0, 99)):
            b = s[(s[dcol] > lo_) & (s[dcol] <= hi_)]
            if len(b) < 20:
                continue
            out.append(dict(frame=name, pool=side, dist_atr=f"{lo_}-{hi_}", n=len(b), hit=100 * b[hcol].mean(),
                            base=100 * np.mean([base(d) for d in b[dcol]])))
        out.append(dict(frame=name, pool=side, dist_atr="all", n=len(s), hit=100 * s[hcol].mean(),
                        base=100 * np.mean([base(d) for d in s[dcol]])))
    return out


def session_test(m5):
    m5 = m5.set_index("time")
    res = {"Asia": [], "London": []}
    days = m5.index.normalize().unique()
    # ATR proxy: median 5-minute range * sqrt-free scale -> use the previous 20 days' mean of the 07-21 range
    win_ranges = []
    for day in days:
        if day.weekday() >= 5:
            continue
        asia = m5.loc[day - pd.Timedelta(hours=1): day + pd.Timedelta(hours=6, minutes=55)]
        lon = m5.loc[day + pd.Timedelta(hours=7): day + pd.Timedelta(hours=11, minutes=55)]
        rest_a = m5.loc[day + pd.Timedelta(hours=7): day + pd.Timedelta(hours=20, minutes=55)]
        rest_l = m5.loc[day + pd.Timedelta(hours=12): day + pd.Timedelta(hours=20, minutes=55)]
        if len(asia) < 48 or len(lon) < 48 or len(rest_a) < 100 or len(rest_l) < 60:
            continue
        win_ranges.append((day, asia, lon, rest_a, rest_l))
    scale = pd.Series([w[3]["h"].max() - w[3]["l"].min() for w in win_ranges]).rolling(20, min_periods=20).mean().shift(1)
    rows = {"Asia": [], "London": []}
    for idx, (day, asia, lon, rest_a, rest_l) in enumerate(win_ranges):
        sc = scale.iat[idx]
        if not np.isfinite(sc) or sc <= 0:
            continue
        for name, rng, rest in (("Asia", asia, rest_a), ("London", lon, rest_l)):
            o = rest["o"].iat[0]
            rows[name].append(dict(up=(rest["h"].max() - o) / sc, dn=(o - rest["l"].min()) / sc,
                                   dh=(rng["h"].max() - o) / sc, dl=(o - rng["l"].min()) / sc,
                                   hit_h=rest["h"].max() > rng["h"].max(), hit_l=rest["l"].min() < rng["l"].min(),
                                   both=(rest["h"].max() > rng["h"].max()) and (rest["l"].min() < rng["l"].min())))
    out = []
    for name, rr in rows.items():
        r = pd.DataFrame(rr)
        exc = np.sort(np.concatenate([r["up"].to_numpy(), r["dn"].to_numpy()]))
        base = lambda d: 1 - np.searchsorted(exc, d, "left") / len(exc)
        for side, dcol, hcol in (("high", "dh", "hit_h"), ("low", "dl", "hit_l")):
            s = r[r[dcol] > 0]
            for lo_, hi_ in ((0, 0.1), (0.1, 0.25), (0.25, 0.5), (0.5, 99)):
                b = s[(s[dcol] > lo_) & (s[dcol] <= hi_)]
                if len(b) < 20:
                    continue
                out.append(dict(frame=name, pool=side, dist_atr=f"{lo_}-{hi_} rng", n=len(b), hit=100 * b[hcol].mean(),
                                base=100 * np.mean([base(d) for d in b[dcol]])))
            out.append(dict(frame=name, pool=side, dist_atr="all", n=len(s), hit=100 * s[hcol].mean(),
                            base=100 * np.mean([base(d) for d in s[dcol]])))
        print(f"{name}: days {len(r)}, either side taken {100 * (r['hit_h'] | r['hit_l']).mean():.1f}%, "
              f"both {100 * r['both'].mean():.1f}%")
    return out


def trend_split():
    ev = pd.read_pickle(os.path.join(HERE, "out", "events.pkl"))
    D = load("D")
    ema = D["c"].ewm(span=50, adjust=False).mean()
    up = (D["c"] > ema) & (ema > ema.shift(5))
    dn = (D["c"] < ema) & (ema < ema.shift(5))
    Dt = D["time"].to_numpy()
    s = ev[ev["sweep"]].copy()
    di = np.searchsorted(Dt, s["time"].to_numpy(), "right") - 2  # last completed day
    s["trend"] = np.where(up.to_numpy()[di], "up", np.where(dn.to_numpy()[di], "down", "flat"))
    s["with"] = np.where(((s["side"] == "SSL") & (s["trend"] == "up")) | ((s["side"] == "BSL") & (s["trend"] == "down")),
                         "WITH", np.where(s["trend"] == "flat", "flat", "AGAINST"))
    order = ["M15 swing", "H1 swing", "Asia", "London", "Day", "Week", "Month"]
    for w in ("WITH", "AGAINST", "flat"):
        sub = s[s["with"] == w]
        g = sub.groupby("kind").agg(n=("r3_72", "size"), p1=("mfe24", lambda x: 100 * (x >= 1).mean()),
                                    p3=("mfe72", lambda x: 100 * (x >= 3).mean()), e1=("r1_24", "mean"),
                                    e3=("r3_72", "mean"), e5=("r5_72", "mean"))
        print(f"\n--- sweep fades {w} the daily trend ---")
        print(g.reindex([o for o in order if o in g.index]).round(2))
        for half, cond in (("<=2021", sub["year"] <= 2021), (">=2022", sub["year"] >= 2022)):
            hh = sub[cond & sub["kind"].isin(["Day", "Week", "Month", "London", "Asia"])]
            print(f"   session+HTF pools {half}: n={len(hh)} e3={hh['r3_72'].mean():.2f} e1={hh['r1_24'].mean():.2f}")


if __name__ == "__main__":
    pd.set_option("display.width", 200)
    out = []
    out += frame_test(load("D"), "Day")
    out += frame_test(load("W"), "Week")
    out += frame_test(load("M"), "Month")
    out += session_test(load("M5"))
    t = pd.DataFrame(out).round(1)
    t["edge"] = (t["hit"] - t["base"]).round(1)
    print(t.to_string(index=False))
    trend_split()

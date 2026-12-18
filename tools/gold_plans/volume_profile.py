"""Volume profile for the gold plans (the numbers behind the TradingView FRVP on SEAN 7).

Same input as structure.py: the GC1! bars dumped from TradingView by tools/gold_plans/dump_gc_bars.js
(the 5-min bars cover about 1.5-2 days; 15-min bars are used when a window needs more).

Each bar's volume is spread evenly over its high-low range, then:
- POC and value area on TradingView's FRVP default rows (24 rows from the window's low, row height rounded up to
  0.1), so they are the numbers the FRVP drawing shows: POC = the row with the most volume; value area = the POC
  plus the bigger neighbouring row, again and again, until 70% of the volume (VAH / VAL);
- HVN / LVN on fine rows of --row points (default 1.0):
- HVN (thick) = a real volume peak (>= 25% of the biggest, split from its neighbour by a clear dip) and the
  rows around it at >= 60% of the peak;
- LVN (thin) = the dip BETWEEN two HVNs when it falls to half the smaller peak or less (the thin ends of the
  profile are tails, not LVNs).
Checked 18 Dec 2026 against TradingView's own FRVP on SEAN 2 and SEAN 7: the row volumes agree within 0.5% (15-min
bars are fine for a 2-day window) and HVN / LVN zones within 1-2 points. POC and value edges agree within a row on a
one-peak profile; on a MULTI-PEAK profile the 70% edges hang on single rows and can differ by 10+ points (flagged).

Windows (CME gold day = 18:00 to 17:00 New York, i.e. 05:00 to 04:00 Dhaka in winter):
- Yesterday = the last full CME day: POC / VAH / VAL, and whether its POC was traded again ("naked" if not);
- Today = the CME day so far (developing);
- Session map = yesterday + today: POC, value area, HVN and LVN zones (the SVP side: context and targets);
- Swing FRVP = the last impulse leg on H1 and on M15 (swing high -> swing low, school 3-candle swings, see find_leg):
  its POC and thick / thin zones and where the pullback is now (the entry side). The H1 leg is the FRVP drawn on SEAN 7;
- or your own window with --from / --to (UTC, e.g. 2026-12-18T01:45).

Usage: python tools/gold_plans/volume_profile.py <bars.json> [--row 1.0] [--from ISO --to ISO]
Copy the lines you need into the plan's "Volume profile" section (METHOD.md step 3b).
Volume = GC futures volume from TradingView: it says WHERE trading happened, not who was aggressive
(that is CVD / bubbles on Bookmap).
"""
import argparse
import json
import math
from datetime import datetime, timedelta, timezone

DHAKA = timezone(timedelta(hours=6))
VA_SHARE = 0.70
PEAK_MIN = 0.25   # a volume peak counts when it reaches 25% of the biggest one
MERGE = 0.70      # ...and is split from its neighbour by a dip below 70% of the smaller peak
HVN_EDGE = 0.60   # HVN zone = rows at >= 60% of its peak
LVN_DIP = 0.50    # LVN = a dip to <= 50% of the smaller neighbouring peak


def ny_offset_h(utc: datetime) -> int:
    """New York UTC offset (-4 summer / -5 winter): DST from the 2nd Sunday of March 07:00 UTC
    to the 1st Sunday of November 06:00 UTC."""
    y = utc.year
    mar = datetime(y, 3, 8, tzinfo=timezone.utc)
    start = mar + timedelta(days=(6 - mar.weekday()) % 7, hours=7)
    nov = datetime(y, 11, 1, tzinfo=timezone.utc)
    end = nov + timedelta(days=(6 - nov.weekday()) % 7, hours=6)
    return -4 if start <= utc < end else -5


def cme_day(t: int) -> str:
    """CME gold trading day of a bar (the day starts 18:00 New York)."""
    u = datetime.fromtimestamp(t, timezone.utc)
    ny = u + timedelta(hours=ny_offset_h(u))
    return (ny + timedelta(hours=6)).date().isoformat()


def dk(t: int) -> str:
    return datetime.fromtimestamp(t, DHAKA).strftime("%d %b %H:%M")


def load(path):
    d = json.load(open(path, encoding="utf-8"))
    out = {}
    for k in ("5", "15"):
        v = d.get(k)
        if v and v.get("bars"):
            out[k] = [{"t": int(b[0]), "o": b[1], "h": b[2], "l": b[3], "c": b[4], "v": float(b[5] or 0)} for b in v["bars"]]
    return out


def pick(src, t0, t1):
    """Bars inside [t0, t1): 5-min when they reach back to t0, else 15-min."""
    for k in ("5", "15"):
        B = src.get(k)
        if B and B[0]["t"] <= t0:
            return k, [b for b in B if t0 <= b["t"] < t1]
    k = "15" if "15" in src else "5"
    return k + " (short)", [b for b in src[k] if t0 <= b["t"] < t1]


def tv_row(lo, hi, rows=24, tick=0.1):
    """TradingView FRVP default "Number Of Rows" 24: row height = range / 24 rounded UP to the tick."""
    return math.ceil(round((hi - lo) / rows / tick, 6)) * tick


def profile(B, row, base=None):
    lo = min(b["l"] for b in B)
    hi = max(b["h"] for b in B)
    if base is None:
        base = (lo // row) * row
    n = max(1, int(math.ceil(round((hi - base) / row, 6))))
    vol = [0.0] * n
    for b in B:
        if b["h"] <= b["l"]:
            vol[min(n - 1, int((b["l"] - base) // row))] += b["v"]
            continue
        for i in range(min(n - 1, int((b["l"] - base) // row)), min(n - 1, int((b["h"] - base) // row)) + 1):
            ov = min(b["h"], base + (i + 1) * row) - max(b["l"], base + i * row)
            if ov > 0:
                vol[i] += b["v"] * ov / (b["h"] - b["l"])
    return base, vol, lo, hi


def value_area(vol):
    poc = max(range(len(vol)), key=lambda i: vol[i])
    total, got, a, z = sum(vol), vol[poc], poc, poc
    while got < VA_SHARE * total and (a > 0 or z < len(vol) - 1):
        up = vol[z + 1] if z + 1 < len(vol) else -1
        dn = vol[a - 1] if a > 0 else -1
        if up >= dn:
            z += 1
            got += up
        else:
            a -= 1
            got += dn
    return poc, a, z


def smooth_w(vol):
    """Smoothing window in rows: about 1/40 of the profile, odd, at least 3."""
    return max(3, int(round(len(vol) / 40)) | 1)


def smooth(vol, w):
    h = w // 2
    return [sum(vol[max(0, i - h):i + h + 1]) / len(vol[max(0, i - h):i + h + 1]) for i in range(len(vol))]


def runs(flags):
    out, s = [], None
    for i, f in enumerate(flags + [False]):
        if f and s is None:
            s = i
        if not f and s is not None:
            out.append((s, i - 1))
            s = None
    return out


def nodes(vol, row):
    """HVN and LVN zones as (start row, end row, peak / thinnest row), read like the eye reads the histogram:
    peaks of the smoothed profile that reach PEAK_MIN of the biggest one; two peaks with no real dip between
    them (valley above MERGE x the smaller peak) count as one; an HVN = the rows around a peak at >= HVN_EDGE
    of it; an LVN = the dip between two HVNs when it falls to <= LVN_DIP of the smaller peak."""
    sm = smooth(vol, smooth_w(vol))
    top = max(sm)
    pk = [i for i in range(len(sm))
          if sm[i] >= PEAK_MIN * top and (i == 0 or sm[i] >= sm[i - 1]) and (i == len(sm) - 1 or sm[i] > sm[i + 1])]
    changed = True
    while changed and len(pk) > 1:
        changed = False
        for j in range(len(pk) - 1):
            p, q = pk[j], pk[j + 1]
            if min(sm[p:q + 1]) > MERGE * min(sm[p], sm[q]):
                pk.pop(j + 1 if sm[p] >= sm[q] else j)
                changed = True
                break
    bounds = [0] + [min(range(p, q + 1), key=lambda i: sm[i]) for p, q in zip(pk, pk[1:])] + [len(sm) - 1]
    hvn = []
    for j, p in enumerate(pk):
        a = z = p
        while a > bounds[j] and sm[a - 1] >= HVN_EDGE * sm[p]:
            a -= 1
        while z < bounds[j + 1] and sm[z + 1] >= HVN_EDGE * sm[p]:
            z += 1
        hvn.append((a, z, p))
    lvn = []
    for (a1, z1, p), (a2, z2, q) in zip(hvn, hvn[1:]):
        v = min(range(p, q + 1), key=lambda i: sm[i])
        small = min(sm[p], sm[q])
        if sm[v] <= LVN_DIP * small:
            thr = sm[v] + 0.25 * (small - sm[v])
            a = z = v
            while a > z1 + 1 and sm[a - 1] <= thr:
                a -= 1
            while z < a2 - 1 and sm[z + 1] <= thr:
                z += 1
            lvn.append((a, z, v))
    return hvn, lvn


def find_leg(raw, key):
    """The last impulse leg on one timeframe, with the school 3-candle swings of structure.py:
    - newest swing = a HIGH: if price has since traded below the last swing LOW, the leg is that high -> the lowest
      low since (the move that broke structure, DOWN); else it is the low -> high move (UP) and price is pulling back
      inside it;
    - newest swing = a LOW: the mirror.
    Returns (direction, t_start, p_start, t_end, p_end, note) or None. t_end = the end of the extreme candle."""
    from structure import swings  # noqa: PLC0415  (same folder)
    v = raw.get(key)
    if not v or not v.get("bars"):
        return None
    step = {"60": 3600, "15": 900, "5": 300}[key]
    full = [{"t": int(r[0]), "h": r[2], "l": r[3], "c": r[4]} for r in v["bars"]]
    sw = swings(full[:-1])
    hs = [x for x in sw if x["side"] == "high"]
    ls = [x for x in sw if x["side"] == "low"]
    if not hs or not ls:
        return None
    h, l = hs[-1], ls[-1]
    if h["i"] > l["i"]:
        after = full[h["i"] + 1:]
        ext = min(after, key=lambda b: b["l"]) if after else None
        if ext and ext["l"] < l["price"]:
            return ("DOWN", full[h["i"]]["t"], h["price"], ext["t"] + step, ext["l"], f"broke below the {l['price']:.1f} swing low")
        return ("UP", full[l["i"]]["t"], l["price"], full[h["i"]]["t"] + step, h["price"], "price is pulling back inside it")
    after = full[l["i"] + 1:]
    ext = max(after, key=lambda b: b["h"]) if after else None
    if ext and ext["h"] > h["price"]:
        return ("UP", full[l["i"]]["t"], l["price"], ext["t"] + step, ext["h"], f"broke above the {h['price']:.1f} swing high")
    return ("DOWN", full[h["i"]]["t"], h["price"], full[l["i"]]["t"] + step, l["price"], "price is pulling back inside it")


def leg_read(price, res, direction):
    """Where the pullback is on the leg's own profile."""
    thick = [z for z in res["hvn"] if z[0] <= price <= z[1]]
    thin = [z for z in res["lvn"] if z[0] <= price <= z[1]]
    if thick:
        return f"price {price:.1f} is IN the leg's thick zone {thick[0][0]:.1f}-{thick[0][1]:.1f} = chop, wait for its edge"
    if thin:
        return f"price {price:.1f} is IN the leg's thin zone {thin[0][0]:.1f}-{thin[0][1]:.1f} = fast lane to the next thick zone"
    end = res["lo"] if direction == "DOWN" else res["hi"]
    if price < res["lo"] or price > res["hi"] or abs(price - end) <= 0.1 * (res["hi"] - res["lo"]):
        return f"price {price:.1f} is at / past the leg's end {end:.1f} = the leg is still running, no pullback to sell / buy yet"
    return f"price {price:.1f} is between zones"


def px(base, row, i):
    return base + i * row


def fmt_zone(base, row, z, key):
    a, e, m = z
    return f"{px(base, row, a):.1f}-{px(base, row, e) + row:.1f} ({key} {px(base, row, m) + row / 2:.1f})"


def describe(name, B, row, src_key, with_nodes):
    step = (15 if src_key.startswith("15") else 5) * 60
    lo0 = min(b["l"] for b in B)
    hi0 = max(b["h"] for b in B)
    vrow = tv_row(lo0, hi0)
    vbase, vvol, _, _ = profile(B, vrow, base=lo0)  # POC / value area on TradingView's own 24 rows
    poc, a, z = value_area(vvol)
    pocp = px(vbase, vrow, poc) + vrow / 2
    vah, val = px(vbase, vrow, z) + vrow, px(vbase, vrow, a)
    base, vol, lo, hi = profile(B, row)
    print(f"{name}: {dk(B[0]['t'])} - {dk(B[-1]['t'] + step)} Dhaka, {len(B)} bars ({src_key}m)")
    print(f"  POC {pocp:.1f} (row {pocp - vrow / 2:.1f}-{pocp + vrow / 2:.1f}) | VAH {vah:.1f} | VAL {val:.1f} | "
          f"range {lo:.1f}-{hi:.1f} | volume {sum(vol):,.0f}")
    hvn, lvn = nodes(vol, row)
    if len(hvn) >= 2 and lvn:
        # Two thick zones with a thin gap between: the 70% edges then hang on single fringe rows, so
        # TradingView's FRVP can show them a row or more away (18 Dec: 3666-3717 here vs 3681.5-3728 on TV).
        print(f"  MULTI-PEAK profile ({len(hvn)} thick zones split by thin gaps): the value edges are fragile, the FRVP"
              " may show them a row or more away. Read the HVN / LVN zones first.")
    res = {"poc": pocp, "vah": vah, "val": val, "lo": lo, "hi": hi}
    if with_nodes:
        res["hvn"] = [(px(base, row, s), px(base, row, e) + row) for s, e, _ in hvn]
        res["lvn"] = [(px(base, row, s), px(base, row, e) + row) for s, e, _ in lvn]
        print("  HVN (thick, price slows): " + (" | ".join(fmt_zone(base, row, h, "peak") for h in hvn) or "none"))
        print("  LVN (thin, price runs):   " + (" | ".join(fmt_zone(base, row, l, "thinnest") for l in lvn) or "none"))
    return res


def where(price, res):
    if price > res["vah"]:
        pos = f"ABOVE value (VAH {res['vah']:.1f})"
    elif price < res["val"]:
        pos = f"BELOW value (VAL {res['val']:.1f})"
    else:
        pos = f"INSIDE value ({res['val']:.1f}-{res['vah']:.1f}, POC {res['poc']:.1f})"
    return pos


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("bars")
    ap.add_argument("--row", type=float, default=1.0, help="row height in points (default 1.0)")
    ap.add_argument("--from", dest="t_from", help="custom window start, UTC ISO")
    ap.add_argument("--to", dest="t_to", help="custom window end, UTC ISO (default: last bar)")
    a = ap.parse_args()
    src = load(a.bars)
    last = src["5"][-1] if "5" in src else src["15"][-1]
    price = last["c"]
    print(f"Volume profile  GC1!, last price {price:.1f} ({dk(last['t'])} Dhaka). POC / value area ({VA_SHARE:.0%}) on "
          f"TradingView's 24 rows (= the FRVP drawing); HVN / LVN on {a.row:g}-pt rows")

    if a.t_from:
        t0 = int(datetime.fromisoformat(a.t_from).replace(tzinfo=timezone.utc).timestamp())
        t1 = int(datetime.fromisoformat(a.t_to).replace(tzinfo=timezone.utc).timestamp()) if a.t_to else last["t"] + 1
        k, B = pick(src, t0, t1)
        res = describe("Window", B, a.row, k, True)
        print("  Now: " + where(price, res))
        return

    B5 = src.get("5") or src["15"]
    today = cme_day(last["t"])
    t_today = min(b["t"] for b in B5 if cme_day(b["t"]) == today)
    days15 = src.get("15") or B5
    prev_days = sorted({cme_day(b["t"]) for b in days15 if cme_day(b["t"]) < today})
    if not prev_days:
        print("not enough bars for yesterday")
        return
    yday = prev_days[-1]
    y_all = [b for b in days15 if cme_day(b["t"]) == yday]
    t_y = y_all[0]["t"]
    k, Y = pick(src, t_y, t_today)
    y = describe(f"Yesterday (CME day {yday})", Y, a.row, k, False)
    after = [b for b in B5 if b["t"] >= t_today]
    touched = any(b["l"] <= y["poc"] <= b["h"] for b in after)
    print(f"  Yesterday's POC {y['poc']:.1f}: " + ("traded again today" if touched else "NAKED (not traded since) = a magnet, list it in the liquidity map"))
    k, T = pick(src, t_today, last["t"] + 1)
    t = describe(f"Today so far (CME day {today})", T, a.row, k, False)
    k, C = pick(src, t_y, last["t"] + 1)
    c = describe("Session map (yesterday + today)", C, a.row, k, True)
    raw = json.load(open(a.bars, encoding="utf-8"))
    for key, name in (("60", "H1"), ("15", "M15")):
        lg = find_leg(raw, key)
        if not lg:
            continue
        d, t0, p0, t1, p1, note = lg
        t1 = min(t1, last["t"] + 300)
        k, L = pick(src, t0, t1)
        if len(L) < 6:
            continue
        print(f"Swing FRVP, last {name} leg {d}: {p0:.1f} ({dk(t0)}) -> {p1:.1f} ({dk(t1)}), {note}")
        print(f"  draw it: FRVP from {datetime.fromtimestamp(t0, timezone.utc):%Y-%m-%dT%H:%MZ} to "
              f"{datetime.fromtimestamp(t1, timezone.utc):%Y-%m-%dT%H:%MZ}")
        r = describe("  leg profile", L, a.row, k, True)
        print("  pullback: " + leg_read(price, r, d))
    print("Now:")
    print(f"  vs yesterday: {where(price, y)}")
    print(f"  vs today:     {where(price, t)}")
    above = [z for z in c["hvn"] if z[0] > price]
    below = [z for z in c["hvn"] if z[1] < price]
    inside = [z for z in c["hvn"] if z[0] <= price <= z[1]]
    thin = [z for z in c["lvn"] if z[0] <= price <= z[1]]
    if inside:
        print(f"  in an HVN {inside[0][0]:.1f}-{inside[0][1]:.1f} = chop zone, wait for an edge")
    if thin:
        print(f"  in an LVN {thin[0][0]:.1f}-{thin[0][1]:.1f} = fast lane, price tends to run to the next HVN")
    if above:
        print(f"  next HVN above {above[0][0]:.1f}-{above[0][1]:.1f}: a buy target stops a little under {above[0][0]:.1f}")
    if below:
        print(f"  next HVN below {below[-1][0]:.1f}-{below[-1][1]:.1f}: a sell target stops a little above {below[-1][1]:.1f}")
    if not below:
        print("  no HVN below inside the profile: under the low = no volume map, use the liquidity pools")


if __name__ == "__main__":
    main()

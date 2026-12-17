"""Structure line for the gold plans: label the swings on each timeframe with the SEAN SCHOOL rule.

Rule (same as the school's "Do the Task Now" drawing levels, SEAN-SCHOOL tools/draw_build.py):
- swing high = its wick is above the 3 candles before it and not below the 3 after it (swing low = the mirror);
- the first swing on each side is SH / SL, then each one is compared with the last swing on the same side:
  HH / LH for highs, HL / LL for lows; within 0.1 ATR(14) of it = about equal (marked "=").

Input = the GC1! bars dumped from TradingView (tools/gold_plans/dump_gc_bars.js, keys "1D" "240" "60" "15" "5",
each {"bars": [[t, o, h, l, c, v], ...]}). The last bar is still forming, so it never confirms a swing; a
swing among the last 3 candles is printed as "forming".

Usage: python tools/gold_plans/structure.py <bars.json> [--last 6]
Prints per timeframe: the last swings with labels and Dhaka times, the read (up / down / squeeze / widening),
and the two swings that matter now (the last swing high = what a sell hides behind and a buy must break; the
last swing low = the mirror). Copy the lines you need into the plan's "Structure" section.
"""
import argparse
import json
from datetime import datetime, timedelta, timezone

K = 3
EQ_ATR = 0.10
DHAKA = timezone(timedelta(hours=6))
TF_ORDER = [("1D", "Daily"), ("240", "H4"), ("60", "H1"), ("15", "M15"), ("5", "M5")]


def atr(B, n=14):
    out, a = [], None
    for i, b in enumerate(B):
        tr = b["h"] - b["l"] if i == 0 else max(b["h"] - b["l"], abs(b["h"] - B[i - 1]["c"]), abs(b["l"] - B[i - 1]["c"]))
        a = tr if a is None else (a * (n - 1) + tr) / n
        out.append(a)
    return out


def swings(B):
    out = []
    for i in range(K, len(B) - K):
        h, l = B[i]["h"], B[i]["l"]
        if all(h > B[j]["h"] for j in range(i - K, i)) and all(h >= B[j]["h"] for j in range(i + 1, i + K + 1)):
            out.append({"side": "high", "i": i, "price": h})
        if all(l < B[j]["l"] for j in range(i - K, i)) and all(l <= B[j]["l"] for j in range(i + 1, i + K + 1)):
            out.append({"side": "low", "i": i, "price": l})
    return out


def label(B, sw, A):
    last = {"high": None, "low": None}
    for s in sorted(sw, key=lambda x: x["i"]):
        prev = last[s["side"]]
        if prev is None:
            s["lab"] = "SH" if s["side"] == "high" else "SL"
        else:
            up = s["price"] > prev["price"]
            s["lab"] = ("HH" if up else "LH") if s["side"] == "high" else ("HL" if up else "LL")
            s["eq"] = abs(s["price"] - prev["price"]) <= EQ_ATR * A[s["i"]]
        last[s["side"]] = s
    return sw


def when(t, tf):
    d = datetime.fromtimestamp(t, DHAKA)
    return d.strftime("%d %b") if tf == "1D" else d.strftime("%d %b %H:%M")


def read(hi, lo):
    if not hi or not lo:
        return "not enough swings"
    h, l = hi[-1]["lab"], lo[-1]["lab"]
    if h == "HH" and l == "HL":
        return "UP (higher highs + higher lows): buy pullbacks, sells are counter-trend"
    if h == "LH" and l == "LL":
        return "DOWN (lower highs + lower lows): sell rallies, buys are counter-trend"
    if h == "LH" and l == "HL":
        return "SQUEEZE (lower highs + higher lows) = range: fade the edges, wait for the break"
    if h == "HH" and l == "LL":
        return "WIDENING (higher high + lower low) = both sides swept: no clean trend"
    return "first swings only: no trend read yet"


def pending(B, sw):
    """A swing that is not confirmed yet: one of the last K bars (forming bar included) beats the K bars before it."""
    out = []
    for side in ("high", "low"):
        f = (lambda b: b["h"]) if side == "high" else (lambda b: -b["l"])
        start = max(K, len(B) - 1 - K)  # B here = all bars incl. the forming one; swings() stops K before the last closed bar
        best = max(range(start, len(B)), key=lambda i: f(B[i]), default=None)
        if best is None or not all(f(B[best]) > f(B[j]) for j in range(best - K, best)):
            continue
        if any(f(B[j]) > f(B[best]) for j in range(best + 1, len(B))):
            continue
        prev = [s for s in sw if s["side"] == side]
        price = B[best]["h"] if side == "high" else B[best]["l"]
        lab = ""
        if prev:
            up = price > prev[-1]["price"]
            lab = ("HH" if up else "LH") if side == "high" else ("HL" if up else "LL")
        out.append((side, best, price, lab))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("bars")
    ap.add_argument("--last", type=int, default=6, help="swings to show per timeframe")
    a = ap.parse_args()
    data = json.load(open(a.bars, encoding="utf-8"))
    for key, name in TF_ORDER:
        if key not in data or not data[key] or not data[key].get("bars"):
            continue
        full = [{"t": r[0], "o": r[1], "h": r[2], "l": r[3], "c": r[4]} for r in data[key]["bars"]]
        B = full[:-1]  # the last bar is still forming: it never confirms a swing
        if len(B) < 2 * K + 2:
            continue
        A = atr(B)
        sw = label(B, swings(B), A)
        hi = [s for s in sw if s["side"] == "high"]
        lo = [s for s in sw if s["side"] == "low"]
        tail = sorted(sw, key=lambda x: x["i"])[-a.last:]
        fmt = lambda s: f"{s['lab']}{'=' if s.get('eq') else ''} {s['price']:.1f} ({when(B[s['i']]['t'], key)})"  # noqa: E731
        print(f"{name}: " + " -> ".join(fmt(s) for s in tail))
        print(f"   read: {read(hi, lo)}")
        if hi and lo:
            h, l = hi[-1], lo[-1]
            note_h = "CLOSED ABOVE it" if any(b["c"] > h["price"] for b in B[h["i"] + 1:]) else "not broken"
            note_l = "CLOSED BELOW it" if any(b["c"] < l["price"] for b in B[l["i"] + 1:]) else "not broken"
            print(f"   last swing high {h['price']:.1f} ({h['lab']}, {note_h}) / last swing low {l['price']:.1f} "
                  f"({l['lab']}, {note_l}) / now {full[-1]['c']:.1f}")
        for side, i, price, lab in pending(full, sw):
            print(f"   forming swing {side} {price:.1f} ({when(full[i]['t'], key)}) = {lab or side} if it holds "
                  f"(not confirmed: needs {K} closed candles after it)")


if __name__ == "__main__":
    main()

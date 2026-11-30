# Scalping research — LTC, crude oil, NASDAQ (2026-12-01)

Data: 1 year of M5 (Nov 2025 – Nov 2026). NASDAQ = Exness USTECm, oil = Exness USOILm, LTC = Binance LTCUSDT.
Method: ~600 settings per market across 6 families (EMA+RSI, VWAP+Supertrend, opening-range breakout, RSI(2) mean
reversion, Donchian breakout, EMA/VWAP pullback). Entry next bar open, stop-first when both levels are in one bar,
costs on every trade (NASDAQ 2.0 pts, oil 0.03, LTC 0.12% round trip). Picked on Dec–Jul only, judged on Aug–Nov.

| Market | Best robust setup | Year | Train (Dec–Jul) | Test (Aug–Nov) | Verdict |
|---|---|---|---|---|---|
| NASDAQ | ORB 09:30 NY, 60-min range, stop far side, 1R, flat 15:30 NY | 215 tr, 51% win, PF 1.26, +12.4R, DD 10R | +6.5R PF 1.20 | +5.9R PF 1.38 | thin but real; holds at 3.0-pt cost |
| Oil | ORB 03:00 NY (London), 60-min range, stop mid, 2R | 249 tr, 43% win, PF 1.13, +19.8R, DD 17.5R | +13.8R | +6.1R | fragile: neighbours lose, cost 0.05 → ~0 |
| Oil (long only) | same, buys only | 127 tr, 47% win, PF 1.35, +25R, DD 10R | +11.4R | +13.6R | best numbers but may be a one-year up-bias |
| LTC | none | — | — | — | no setting survives any cost ≥ 0.08%; Exness spread 1.80 (~4%) |

M15 versions: train winners mostly fail on test (~37% stay positive) → no extra robust setups.
Scripts: fetch_data.py, engine.py, strategies.py, run_search.py, stress.py, m15.py. Data in data/ (git-ignored).

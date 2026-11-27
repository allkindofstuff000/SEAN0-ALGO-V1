# SEAN ALGO MT5 auto trader (all strategies)

Runs on the PC next to MetaTrader 5. The SEAN ALGO engine is not changed: this program reads the
engine's signals from the dashboard API and places the orders in MT5.

Strategies: Gold RSI EMA, Gold VWAP+ST, Gold MACD (XAUUSDm), BTC RSI EMA (BTCUSDm),
ETH RSI EMA and ETH NY Open Range (ETHUSDm), SOL RSI EMA (SOLUSDm, disabled by the broker on this account).

## Start / stop
- Start: double-click `START_AUTOTRADER.bat` (MT5 open and logged in, Algo Trading button ON).
- Stop: close that window. No program running = no orders, whatever the switches say.

## Switches and risk (per strategy)
- Dashboard, on each strategy page: "Turn auto trading ON / OFF" and "Risk per order" ($10 / $20 / $30 / $40 or any amount).
  Turning ON or raising the risk asks for the PIN.
- Telegram group (admins only): `/autotrade` shows a panel with an ON/OFF button per strategy,
  `/autotrade_off` switches every strategy OFF at once.

## On a signal
- Strategy ON: the order is placed at once and reported in the group.
- Strategy OFF: the signal is posted in the group with two buttons (admins only, valid 15 min):
  "Order automatically" places it now, "Order manually" posts the ticket to type into MT5.

## Order rules
- The signal's exact stop and target. The lot size makes a stop-out lose your chosen risk.
- If even the smallest lot risks more than 1.25 x your risk, the order is skipped (raise the risk to take it).
- One open trade per strategy. Skipped if price already passed stop/target or reward is under 1 x risk.
- Closed at the signal's flat time if still open (ETH NY range 21:00 UTC, Gold MACD after 24 h).
- Server unreachable = no automatic orders.

Settings and keys: `autotrader.local.json` (private, not in git). Log: `logs/autotrader.log`.

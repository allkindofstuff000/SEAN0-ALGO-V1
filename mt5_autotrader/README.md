# SEAN ALGO MT5 auto trader (ETH NY Open Range)

Runs on the PC next to MetaTrader 5. The SEAN ALGO engine on the server is not changed: this
program reads the engine's signals from the dashboard API and places the orders in MT5.

## Start / stop
- Start: double-click `START_AUTOTRADER.bat` (MT5 must be open and logged in, Algo Trading button ON).
- Stop: close that window. No program running = no orders, whatever the switch says.

## Switch it ON / OFF
- Telegram group (admins only): `/autotrade_on`, `/autotrade_off`, `/autotrade` for status.
- Dashboard: ETH NY Range page, "Turn auto trading ON / OFF" (ON asks for the PIN).

## What happens on a signal
- Auto trading ON: the order is placed at once and reported in the group.
- Auto trading OFF: the signal is posted in the group with two buttons (admins only, valid 15 min):
  "Order automatically" places it now, "Order manually" posts the ticket to type into MT5.

## Order rules
- Risk 20 USD per order from the signal's stop (settings: `risk_usd`), the signal's stop and target.
- One open trade at a time. Skipped if price already passed stop/target or reward is under 1 x risk.
- Closed at the signal's flat time (21:00 UTC) if still open. This also runs while the switch is OFF.
- Server unreachable = no automatic orders.

Settings and keys: `autotrader.local.json` (private, not in git). Log: `logs/autotrader.log`.

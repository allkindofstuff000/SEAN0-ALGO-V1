@echo off
title SEAN ALGO MT5 auto trader
cd /d "%~dp0"
rem Opens MetaTrader 5 if it is not running, then runs the auto trader and restarts it if it ever stops.
tasklist /FI "IMAGENAME eq terminal64.exe" | find /I "terminal64.exe" >nul
if errorlevel 1 (
  echo Starting MetaTrader 5...
  start "" "C:\Program Files\MetaTrader 5\terminal64.exe"
  timeout /t 45 /nobreak >nul
)
:loop
"%~dp0..\.venv-mt5\Scripts\python.exe" autotrader.py
if %errorlevel%==3 exit /b
echo Auto trader stopped. Restarting in 30 seconds. Close this window to stop it for good.
timeout /t 30 /nobreak >nul
goto loop

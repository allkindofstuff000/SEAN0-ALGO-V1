@echo off
title SEAN ALGO MT5 auto trader
cd /d "%~dp0"
"%~dp0..\.venv-mt5\Scripts\python.exe" autotrader.py
pause

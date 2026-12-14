#!/usr/bin/env bash
# Trade Tracking password sync: one-time VPS setup (Ubuntu 26.04 "resolute"), as root. Rebuilds what runs since 2026-12-14.
#
#   bash deploy/tracking_mt5/setup_vps.sh /path/to/SeanTrackerDump.ex5 /path/to/servers.dat
#
# - SeanTrackerDump.ex5 = deploy/tracking_mt5/SeanTrackerDump.mq5 compiled with MetaEditor on the PC (0 errors).
# - servers.dat = the broker server list from the owner's MT5 (...\Terminal\<id>\config\servers.dat), so the VPS terminal
#   knows Exness-MT5Real18 and the other servers. Without it only MetaQuotes-Demo is known.
#
# Why WineHQ Wine 12 (not Ubuntu's wine 10.0): MT5's anti-tamper check stops the terminal under Wine 10.0 with
# "A debugger has been found running in your system" (Wine bugs 57950 / 58043, fixed in Wine 11.6). wine-devel 12.0~rc2
# works; it is held so an apt upgrade cannot change it without a test.
set -euo pipefail
EX5=${1:?SeanTrackerDump.ex5}
SERVERS=${2:?servers.dat}
export DEBIAN_FRONTEND=noninteractive

# 1. Wine from WineHQ + a hidden X screen
mkdir -pm755 /etc/apt/keyrings
curl -fsSL https://dl.winehq.org/wine-builds/winehq.key | gpg --dearmor --yes -o /etc/apt/keyrings/winehq-archive.key
curl -fsSL -o /etc/apt/sources.list.d/winehq-resolute.sources \
  https://dl.winehq.org/wine-builds/ubuntu/dists/resolute/winehq-resolute.sources
apt-get update -q
apt-get remove -y -q wine wine64 || true
apt-get install -y -q --no-install-recommends winehq-devel=12.0~rc2~resolute-1 wine-devel=12.0~rc2~resolute-1 \
  xvfb xauth x11-apps netpbm xdotool
apt-mark hold winehq-devel wine-devel

# 2. unprivileged user + Wine prefix (Windows 11) + MT5
id seanmt5 >/dev/null 2>&1 || useradd --system --create-home --home-dir /opt/sean-mt5 --shell /usr/sbin/nologin seanmt5
chmod 750 /opt/sean-mt5
cd /opt/sean-mt5
[ -f mt5setup.exe ] || curl -sSfL -o mt5setup.exe https://download.mql5.com/cdn/web/metaquotes.software.corp/mt5/mt5setup.exe
cat > winenv.sh <<'EOT'
export WINEPREFIX=/opt/sean-mt5/prefix WINEARCH=win64 WINEDEBUG=-all DISPLAY=:97 HOME=/opt/sean-mt5
EOT
chown -R seanmt5: /opt/sean-mt5
pgrep -u seanmt5 -f "Xvfb :97" >/dev/null || \
  setsid nohup runuser -u seanmt5 -- Xvfb :97 -screen 0 1024x768x16 -nolisten tcp >/dev/null 2>&1 < /dev/null &
sleep 2
runuser -u seanmt5 -- bash -c '. /opt/sean-mt5/winenv.sh; cd /opt/sean-mt5; wineboot --init; winecfg /v win11;
  timeout 900 wine mt5setup.exe /auto; wineserver -k' || true
T="/opt/sean-mt5/prefix/drive_c/Program Files/MetaTrader 5"
test -f "$T/terminal64.exe"

# 3. broker list + the read-only dump script
install -o seanmt5 -g seanmt5 -m 640 "$SERVERS" "$T/Config/servers.dat"
install -o seanmt5 -g seanmt5 -m 640 "$EX5" "$T/MQL5/Scripts/SeanTrackerDump.ex5"

# 4. the worker service (tracking_mt5_worker.py must already be in /opt/sean0algo)
install -m 644 /opt/sean0algo/deploy/systemd/tracking-mt5.service /etc/systemd/system/tracking-mt5.service 2>/dev/null || true
systemctl daemon-reload
systemctl enable --now tracking-mt5
echo "done: tail -f /var/log/tracking-mt5.log"

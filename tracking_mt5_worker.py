r"""Trade Tracking password sync (service tracking-mt5): TradeZella-style "login + server + investor password" accounts.

How one sync works (the official MetaTrader 5 terminal under WineHQ Wine 12 on the VPS, run as the unprivileged user
`seanmt5`, display = Xvfb :97):
1. the worker writes a start config R:\acc.ini (R: = /dev/shm/sean-mt5, RAM only, mode 600) with Login / Password /
   Server, KeepPrivate=0 (the terminal does not save the password), algo trading OFF, and
   [StartUp] Script=SeanTrackerDump + ShutdownTerminal=1;
2. `terminal64.exe /portable /config:R:\acc.ini` logs in and runs the read-only script deploy/tracking_mt5/SeanTrackerDump.mq5,
   which writes the account, open positions and deal history to MQL5\Files\sean_dump.json and closes the terminal;
3. the worker deletes the config as soon as the terminal has logged in (or ended), reads the dump and stores it with
   web.tracking.ingest(), exactly like the EA sync.
The MetaTrader5 Python package cannot be used here: its IPC link does not answer under Wine.

Rules:
- the password is decrypted only in memory and written only to the RAM-only config for the few seconds of a login; it
  is never logged or put on a command line;
- a login the broker rejects ("authorization ... failed" in the terminal journal) is NOT retried (sync_hold = 1) until
  the owner enters the password again, so a wrong password can never get the account or the server IP blocked;
- the main (trading) password is refused: the script sees trading allowed, reads nothing, and the worker wipes the stored
  password and asks for the investor password;
- other failures (network, terminal) retry after RETRY_S.
The broker must be in the terminal's Config\servers.dat (copied from the owner's MT5; Exness is there).
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from web import tracking as T  # noqa: E402

MT5_USER = "seanmt5"
MT5_HOME = Path("/opt/sean-mt5")
PREFIX = MT5_HOME / "prefix"
TERM_DIR = PREFIX / "drive_c" / "Program Files" / "MetaTrader 5"
FILES = TERM_DIR / "MQL5" / "Files"
SHM = Path("/dev/shm/sean-mt5")
DISPLAY = ":97"
INTERVAL_S = int(os.getenv("TRACKING_MT5_INTERVAL_S", "180"))   # each account every 3 minutes
RETRY_S = 600                                                     # after a network / terminal error
TICK_S = 10
RUN_TIMEOUT_S = 240

LOG = logging.getLogger("tracking-mt5")
WINE_ENV = {
    "PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": str(MT5_HOME), "WINEPREFIX": str(PREFIX), "WINEARCH": "win64",
    "WINEDEBUG": "-all", "DISPLAY": DISPLAY,
}


def _as_user(*cmd: str) -> list[str]:
    return ["runuser", "-u", MT5_USER, "--", "env", "-i", *[f"{k}={v}" for k, v in WINE_ENV.items()], *cmd]


def _epoch(iso: str | None) -> float:
    if not iso:
        return 0.0
    try:
        return dt.datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def _chown(path: Path, mode: int) -> None:
    import pwd

    pw = pwd.getpwnam(MT5_USER)
    os.chown(path, pw.pw_uid, pw.pw_gid)
    os.chmod(path, mode)


def _write_private(path: Path, text: str, mode: int = 0o600) -> None:
    old = os.umask(0o077)
    try:
        with open(path, "w", encoding="ascii", newline="") as f:
            f.write(text)
    finally:
        os.umask(old)
    _chown(path, mode)


def _kill_terminal() -> None:
    subprocess.run(_as_user("wineserver", "-k"), timeout=60, check=False,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def setup() -> None:
    SHM.mkdir(mode=0o700, exist_ok=True)
    _chown(SHM, 0o700)
    link = PREFIX / "dosdevices" / "r:"
    if not link.is_symlink() or os.readlink(link) != str(SHM):
        if link.is_symlink() or link.exists():
            link.unlink()
        link.symlink_to(SHM)
    if subprocess.run(["pgrep", "-u", MT5_USER, "-f", f"Xvfb {DISPLAY}"], stdout=subprocess.DEVNULL).returncode != 0:
        subprocess.Popen(_as_user("Xvfb", DISPLAY, "-screen", "0", "1024x768x16", "-nolisten", "tcp"),
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         start_new_session=True)
        time.sleep(2)


class Journal:
    """Reads the new lines of the terminal's journal (UTF-16 files logs/YYYYMMDD.log) during one run."""

    def __init__(self) -> None:
        self.pos: dict[Path, int] = {}
        for p in self._files():
            self.pos[p] = p.stat().st_size

    @staticmethod
    def _files() -> list[Path]:
        today = dt.datetime.now(dt.timezone.utc)
        names = {(today - dt.timedelta(days=1)).strftime("%Y%m%d"), today.strftime("%Y%m%d")}
        return [p for p in (TERM_DIR / "logs" / f"{n}.log" for n in names) if p.exists()]

    def new_text(self) -> str:
        out = []
        for p in self._files():
            start = self.pos.get(p, 0)
            size = p.stat().st_size
            if size <= start:
                continue
            with open(p, "rb") as f:
                f.seek(start - start % 2)
                data = f.read(size - start + start % 2)
            self.pos[p] = size
            out.append(data.decode("utf-16-le", errors="ignore").lstrip("\ufeff"))
        return "".join(out)


def _ini_value(v: str) -> str:
    if any(c in v for c in "\r\n\x00"):
        raise ValueError("line break in a login field")
    return v


def chart_symbol(server: str, login: int) -> str | None:
    """A symbol this account really has, read from the terminal's Market Watch list of an earlier login
    (Bases/<server>/symbols/selected-<login>.dat). The startup script runs on a chart, and MT5 never starts a script
    whose chart symbol the account does not have (Exness uses EURUSDm, not the default profile's EURUSD)."""
    f = TERM_DIR / "Bases" / server / "symbols" / f"selected-{login}.dat"
    try:
        data = f.read_bytes()
    except OSError:
        return None
    names: list[str] = []
    for m in re.finditer(rb"(?:[A-Za-z0-9._#+\-]\x00){6,24}", data):
        name = m.group().decode("utf-16-le")
        if sum(c.isupper() for c in name) >= 3 and not name.isdigit() and name not in names:
            names.append(name)
    for want in ("EURUSD", "XAUUSD", "BTCUSD", "USD"):
        for name in names:
            if want in name:
                return name
    return names[0] if names else None


def run_account(login: int, password: str, server: str, since: int) -> dict[str, Any]:
    """One login + read. The first run of a new account may stall on a chart symbol the account lacks: then the
    symbol list it just downloaded gives a real one and the run is repeated once."""
    sym = chart_symbol(server, login)
    res = _run_once(login, password, server, since, sym)
    if res.get("code") == -302 and sym is None:
        sym = chart_symbol(server, login)
        if sym:
            LOG.info("login %s: chart symbol %s, running again", login, sym)
            res = _run_once(login, password, server, since, sym)
    return res


def _run_once(login: int, password: str, server: str, since: int, symbol: str | None) -> dict[str, Any]:
    """One login + read with the official terminal. Returns the script's dump, or an error dict with a code."""
    setup()
    _kill_terminal()
    dump, req, ini, mark = FILES / "sean_dump.json", FILES / "sean_req.txt", SHM / "acc.ini", FILES / "sean_mark.txt"
    for p in (dump, dump.with_suffix(".json.tmp"), mark):
        p.unlink(missing_ok=True)
    _write_private(req, f"{login};{since}")
    startup = ["[StartUp]", "Script=SeanTrackerDump"]
    if symbol:
        startup += [f"Symbol={_ini_value(symbol)}", "Period=H1"]
    _write_private(ini, "\r\n".join([
        "[Common]", f"Login={login}", f"Password={_ini_value(password)}", f"Server={_ini_value(server)}",
        "KeepPrivate=0", "NewsEnable=0", "CertInstall=0",
        "[Experts]", "AllowLiveTrading=0", "AllowDllImport=0", "Enabled=0", "Account=0", "Profile=0",
        *startup, "ShutdownTerminal=1", "",
    ]))
    journal = Journal()
    proc = subprocess.Popen(_as_user("wine", r"C:\Program Files\MetaTrader 5\terminal64.exe", "/portable",
                                     r"/config:R:\acc.ini"),
                            cwd=str(MT5_HOME), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, start_new_session=True)
    end, text = time.time() + RUN_TIMEOUT_S, ""

    def refused(log: str) -> str | None:
        for line in log.splitlines():
            if f"'{login}': authorization on" in line and "failed" in line:
                return line.split("failed", 1)[1].strip(" ()") or "refused"
        return None

    def main_pw(log: str) -> bool:
        # an investor login says "trading has been disabled - investor mode"
        return f"'{login}': trading has been enabled" in log

    auth_failed, is_main, synced_at, stalled = None, False, None, False
    try:
        while proc.poll() is None and time.time() < end:
            time.sleep(2)
            text += journal.new_text()
            if ini.exists() and ("authorized on" in text or "authorization on" in text):
                ini.unlink(missing_ok=True)          # the terminal has read it: the password leaves the disk at once
            auth_failed, is_main = refused(text), main_pw(text)
            if auth_failed or is_main:
                break                                # finally: the terminal is closed at once
            if synced_at is None and f"'{login}': terminal synchronized" in text:
                synced_at = time.time()
            if synced_at and not mark.exists() and time.time() - synced_at > 40:
                stalled = True                       # logged in, but the script never started
                break
    finally:
        ini.unlink(missing_ok=True)
        if proc.poll() is None:
            _kill_terminal()
            try:
                proc.wait(timeout=30)
            except subprocess.TimeoutExpired:
                proc.kill()
        req.unlink(missing_ok=True)
        mark.unlink(missing_ok=True)
    # MT5 writes its journal late (often only at exit): read it once more, so a refused or main password is never
    # taken for a network problem (that would retry it every 10 minutes)
    time.sleep(1)
    text += journal.new_text()
    auth_failed, is_main = auth_failed or refused(text), is_main or main_pw(text)
    if auth_failed:
        dump.unlink(missing_ok=True)
        return {"ok": False, "code": -6, "error": f"authorization failed ({auth_failed})"}
    if is_main:
        dump.unlink(missing_ok=True)
        return {"ok": False, "code": -200, "error": "main password (trading enabled)"}
    try:
        res = json.loads(dump.read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError):
        if stalled:
            return {"ok": False, "code": -302, "error": "the read-only script did not start"}
        return {"ok": False, "code": -300, "error": "no answer from the MT5 terminal"}
    finally:
        dump.unlink(missing_ok=True)
    if res.get("code") == "main_password":
        res["code"] = -200
    elif not res.get("ok"):
        res["code"] = -301
    return res


def _friendly(res: dict[str, Any]) -> tuple[str, bool]:
    """Error text for the page, and whether to hold retries until the password changes."""
    code, err = res.get("code"), str(res.get("error") or "")
    if code == -6:
        return ("The broker refused the login. Check the account number, the server name and the investor password, "
                "then enter the password again."), True
    if "could not connect" in err:
        return ("Could not reach the broker server. Check the server name (as MT5 shows it, e.g. Exness-MT5Real18). "
                "The server tries again in 10 minutes."), False
    return f"Could not sync yet ({err or code}). The server tries again in 10 minutes.", False


def due_accounts() -> list[Any]:
    with T._LOCK:
        rows = T._db().execute(
            "SELECT id, login, server, secret, last_sync_at, sync_tried_at, sync_requested_at, sync_error, sync_hold "
            "FROM accounts WHERE mode='password' AND secret IS NOT NULL ORDER BY id").fetchall()
    now, out = time.time(), []
    for r in rows:
        tried, asked = _epoch(r["sync_tried_at"]), _epoch(r["sync_requested_at"])
        if asked > tried:
            out.append(r)                               # new account, new password or "sync now"
        elif r["sync_hold"]:
            continue                                    # the broker refused this password: wait for a new one
        elif now - tried >= (RETRY_S if r["sync_error"] else INTERVAL_S):
            out.append(r)
    return out


def sync_one(r: Any) -> None:
    try:
        password = T.decrypt_secret(r["secret"])
    except Exception:  # noqa: BLE001
        with T._LOCK:
            T._db().execute("UPDATE accounts SET secret=NULL, sync_error=?, sync_hold=1, sync_tried_at=? "
                            "WHERE id=? AND secret=?",
                            ("The saved password could not be read. Enter it again.", T._now_iso(), r["id"], r["secret"]))
            T.scrub(T._db())
        return
    since = max(0, int(_epoch(r["last_sync_at"]) - 3 * 86400)) if r["last_sync_at"] else 0
    t0 = time.time()
    try:
        res = run_account(int(r["login"]), password, r["server"], since)
    except ValueError as exc:
        res = {"ok": False, "code": -6, "error": str(exc)}
    finally:
        del password
    now = T._now_iso()
    with T._LOCK:
        db = T._db()
        if res.get("ok"):
            acc = res.get("account") or {}
            stored = T.ingest(db, r["id"], res.get("deals") or [], res.get("positions") or [], acc.get("balance"),
                              acc.get("equity"), {"via": "password", "server": acc.get("server"), "company": acc.get("company"),
                                                  "offset": res.get("offset")}, currency=acc.get("currency"))
            db.execute("UPDATE accounts SET sync_error=NULL, sync_hold=0, sync_tried_at=?, "
                       "broker=COALESCE(NULLIF(broker,''), ?) WHERE id=?", (now, acc.get("company") or "", r["id"]))
            LOG.info("account %s (%s) synced: %d rows, %d positions, history %s, %.0fs", r["id"], r["login"], stored,
                     len(res.get("positions") or []), res.get("history_total"), time.time() - t0)
        elif res.get("code") == -200:
            # "AND secret=?": only wipe the password this run used. If the owner saved a new one while
            # the terminal was running, that one is kept and tried on the next pass.
            db.execute("UPDATE accounts SET secret=NULL, sync_hold=1, sync_tried_at=?, sync_error=? "
                       "WHERE id=? AND secret=?", (
                now, "That is the MAIN (trading) password, so it was deleted at once. For safety only the INVESTOR "
                     "(read-only) password is accepted. In MT5: right-click the account in Navigator > Change password "
                     "> Change investor (read only) password.", r["id"], r["secret"]))
            T.scrub(db)
            LOG.warning("account %s (%s): main password refused and wiped", r["id"], r["login"])
        else:
            text, hold = _friendly(res)
            db.execute("UPDATE accounts SET sync_error=?, sync_hold=?, sync_tried_at=? WHERE id=? AND secret=?",
                       (text, 1 if hold else 0, now, r["id"], r["secret"]))
            LOG.warning("account %s (%s): %s (code %s, %.0fs)", r["id"], r["login"], res.get("error"), res.get("code"),
                        time.time() - t0)


def _safe_due() -> list[Any]:
    try:
        return due_accounts()
    except Exception:  # noqa: BLE001
        LOG.exception("could not read the accounts")
        time.sleep(30)
        return []


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if os.geteuid() != 0:
        sys.exit("run as root (it starts MT5 as the user seanmt5)")
    LOG.info("tracking-mt5 worker started (every %ss)", INTERVAL_S)
    while True:
        for r in _safe_due():
            try:
                sync_one(r)
            except Exception:  # noqa: BLE001
                LOG.exception("account %s: sync failed", r["id"])
                _kill_terminal()
                try:                                    # don't retry every few seconds: wait the normal 10 min
                    with T._LOCK:
                        T._db().execute("UPDATE accounts SET sync_tried_at=?, sync_error=COALESCE(sync_error, ?) "
                                        "WHERE id=?", (T._now_iso(), "Could not sync yet (server error). The server "
                                                       "tries again in 10 minutes.", r["id"]))
                except Exception:  # noqa: BLE001
                    LOG.exception("could not record the failure")
                time.sleep(30)
        time.sleep(TICK_S)


if __name__ == "__main__":
    main()

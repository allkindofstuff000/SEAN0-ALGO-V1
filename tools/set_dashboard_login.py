"""Set (or change) the login for https://seanalgo.tech.

Run it on the PC (it uses the VPS ssh key):

    python tools/set_dashboard_login.py

It asks for a username and a password (typed twice, never shown, never printed, never saved on the PC).
Only a PBKDF2-SHA256 hash + a new random cookie key are written to /opt/sean0algo/dash_auth.json (chmod 600)
on the VPS. Changing the password logs out every open session. The server picks the file up at once
(web/auth.py re-reads it when it changes), no restart needed.
"""
from __future__ import annotations

import getpass
import hashlib
import json
import secrets
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

HOST = "root@179.66.144.239"
KEY = str(Path.home() / ".ssh" / "sean_vps_key")
REMOTE = "/opt/sean0algo/dash_auth.json"
ITERATIONS = 600_000
MIN_LEN = 10


def main() -> int:
    print("SEAN ALGO - set the dashboard login for https://seanalgo.tech\n")
    user = input("Username [sean]: ").strip() or "sean"
    if not user.replace("_", "").replace("-", "").replace(".", "").isalnum() or len(user) > 40:
        print("Use letters, numbers, - _ . only (max 40).")
        return 1
    while True:
        pw = getpass.getpass(f"New password (at least {MIN_LEN} characters, hidden while you type): ")
        if len(pw) < MIN_LEN:
            print(f"Too short: use at least {MIN_LEN} characters.\n")
            continue
        if getpass.getpass("Type it again: ") != pw:
            print("The two passwords are not the same. Try again.\n")
            continue
        break

    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8"), salt, ITERATIONS)
    del pw
    doc = {
        "user": user,
        "salt": salt.hex(),
        "iterations": ITERATIONS,
        "hash": digest.hex(),
        "secret": secrets.token_hex(32),
        "set_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    remote_cmd = (
        f"umask 077 && cat > {REMOTE}.tmp && chmod 600 {REMOTE}.tmp && mv -f {REMOTE}.tmp {REMOTE} "
        f"&& echo saved"
    )
    print("\nSaving on the server...")
    r = subprocess.run(
        ["ssh", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "ConnectTimeout=20", "-i", KEY,
         HOST, remote_cmd],
        input=json.dumps(doc), text=True, capture_output=True,
    )
    if r.returncode != 0 or "saved" not in r.stdout:
        print("FAILED to save on the server:", (r.stderr or r.stdout).strip()[:300])
        return 1
    print(f"Done. Log in at https://seanalgo.tech with username '{user}' and your new password.")
    print("Every device that was logged in before now has to log in again.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (KeyboardInterrupt, EOFError):
        print("\nCancelled, nothing changed.")
        sys.exit(1)

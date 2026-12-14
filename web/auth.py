"""Dashboard login for the public domain (https://seanalgo.tech, added 2026-12-11).

How the lock works
- nginx (site ``seanalgo-domain``) asks ``GET /api/auth/check`` (``auth_request``) before every request on the
  domain: 204 = logged in, 401 = not. Pages then go to ``/login``, API calls get a 401. Because nginx does the
  gate, a crashed or missing backend means "no entry" (fail closed), never "open".
- The ``:8080`` site and localhost are NOT gated: the MT5 auto trader, quizbot and report tools call the API there
  (browser page visits on :8080 are already sent to the domain by nginx).

Credentials
- ``/opt/sean0algo/dash_auth.json`` (chmod 600), written ONLY by ``tools/set_dashboard_login.py`` on the PC:
  ``{"user", "salt", "iterations", "hash", "secret", "set_at"}``. ``hash`` = PBKDF2-SHA256 of the password,
  ``secret`` = the cookie signing key. The password itself is never stored.
- A new password comes with a new secret, so every open session is logged out.
- No file = nobody can log in (the login page says the login is not set up yet).

Sessions
- Cookie ``sean_session`` = base64url(JSON {u, exp, n}) + "." + HMAC-SHA256 (HttpOnly, SameSite=Lax, Secure on
  https). "Keep me logged in" = 30 days, otherwise 12 hours (browser-session cookie).
- Wrong logins: 5 per IP in 15 minutes, then that IP waits.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import html
import json
import os
import secrets
import threading
import time
from pathlib import Path
from urllib.parse import parse_qs, quote

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response

AUTH_FILE = Path(os.getenv("DASH_AUTH_FILE", "/opt/sean0algo/dash_auth.json"))
COOKIE = "sean_session"
LONG_S = 30 * 86400
SHORT_S = 12 * 3600
FAIL_MAX = 5
FAIL_WINDOW_S = 15 * 60

router = APIRouter()

_lock = threading.Lock()
_cache: dict = {"mtime": None, "data": None}
_fails: dict[str, list[float]] = {}
_HASH_SLOTS = asyncio.Semaphore(2)   # concurrent password hashes (600k rounds each)


# ── credentials file ─────────────────────────────────────────────────────────
def _creds() -> dict | None:
    """The current login (re-read when the file changes). None = not set up / unreadable."""
    try:
        mtime = AUTH_FILE.stat().st_mtime
    except OSError:
        with _lock:
            _cache.update(mtime=None, data=None)
        return None
    with _lock:
        if _cache["mtime"] == mtime:
            return _cache["data"]
    try:
        data = json.loads(AUTH_FILE.read_text(encoding="utf-8"))
        ok = all(isinstance(data.get(k), str) and data.get(k) for k in ("user", "salt", "hash", "secret"))
        ok = ok and int(data.get("iterations") or 0) >= 100_000
        data = data if ok else None
    except Exception:  # noqa: BLE001
        data = None
    with _lock:
        _cache.update(mtime=mtime, data=data)
    return data


def _password_ok(c: dict, user: str, password: str) -> bool:
    calc = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(c["salt"]), int(c["iterations"]))
    user_ok = hmac.compare_digest(user.strip().lower().encode(), c["user"].strip().lower().encode())
    pass_ok = hmac.compare_digest(calc.hex(), c["hash"])
    return user_ok and pass_ok


# ── session cookie ───────────────────────────────────────────────────────────
def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def _sign(c: dict, payload: str) -> str:
    return hmac.new(bytes.fromhex(c["secret"]), payload.encode(), hashlib.sha256).hexdigest()


def _make_token(c: dict, ttl_s: int) -> str:
    body = _b64(json.dumps({"u": c["user"], "exp": int(time.time()) + ttl_s, "n": secrets.token_hex(8)},
                           separators=(",", ":")).encode())
    return f"{body}.{_sign(c, body)}"


def _session_user(request: Request) -> str | None:
    """The logged-in user name, or None."""
    c = _creds()
    tok = request.cookies.get(COOKIE) or ""
    if not c or "." not in tok:
        return None
    body, sig = tok.rsplit(".", 1)
    try:
        if not hmac.compare_digest(sig, _sign(c, body)):
            return None
        data = json.loads(_unb64(body))
    except Exception:  # noqa: BLE001
        return None
    if int(data.get("exp") or 0) < time.time() or data.get("u") != c["user"]:
        return None
    return c["user"]


# ── helpers ──────────────────────────────────────────────────────────────────
def _client_ip(request: Request) -> str:
    return request.headers.get("x-real-ip") or (request.client.host if request.client else "?")


def _is_https(request: Request) -> bool:
    return request.headers.get("x-forwarded-proto", "").lower() == "https"


def _safe_next(nxt: str | None) -> str:
    n = (nxt or "/").strip()
    if not n.startswith("/") or n.startswith("//") or n.startswith("/\\") or n.startswith("/login") \
            or n.startswith("/logout") or n.startswith("/api/"):
        return "/"
    return n[:500]


def _too_many(ip: str) -> bool:
    now = time.time()
    with _lock:
        recent = [t for t in _fails.get(ip, []) if now - t < FAIL_WINDOW_S]
        _fails[ip] = recent
        return len(recent) >= FAIL_MAX


def _add_fail(ip: str) -> None:
    with _lock:
        _fails.setdefault(ip, []).append(time.time())
        if len(_fails) > 5000:  # never grow without bound
            for k in list(_fails)[:2500]:
                _fails.pop(k, None)


_NO_STORE = {"Cache-Control": "no-store, no-cache, must-revalidate", "Pragma": "no-cache"}


# ── routes ───────────────────────────────────────────────────────────────────
@router.get("/api/auth/check", include_in_schema=False)
def auth_check(request: Request):
    """nginx auth_request target: 204 = let the request through, 401 = not logged in."""
    return Response(status_code=204 if _session_user(request) else 401, headers=_NO_STORE)


@router.get("/api/auth/me", include_in_schema=False)
def auth_me(request: Request):
    user = _session_user(request)
    return JSONResponse({"logged_in": bool(user), "user": user, "set_up": _creds() is not None}, headers=_NO_STORE)


@router.post("/api/auth/login", include_in_schema=False)
async def auth_login(request: Request):
    raw = (await request.body())[:8192].decode("utf-8", "replace")
    form = {k: v[0] for k, v in parse_qs(raw, keep_blank_values=True).items()}
    nxt = _safe_next(form.get("next"))
    back = lambda code: RedirectResponse(f"/login?e={code}&next={quote(nxt)}", status_code=303, headers=_NO_STORE)  # noqa: E731

    c = _creds()
    if not c:
        return back(3)
    ip = _client_ip(request)
    if _too_many(ip):
        return back(2)
    user, password = form.get("username", ""), form.get("password", "")
    if not user or not password or len(password) > 512:
        return back(1)
    # Count the try BEFORE the slow hash, so a burst of parallel logins from one IP can't all
    # pass the limit check; a right password clears the IP's record below. Only two hashes run
    # at once, so a flood can't fill the worker pool the chart streams use.
    _add_fail(ip)
    async with _HASH_SLOTS:
        ok = await asyncio.to_thread(_password_ok, c, user, password)
    if not ok:
        return back(2 if _too_many(ip) else 1)

    with _lock:
        _fails.pop(ip, None)
    remember = form.get("remember") in ("1", "on", "true")
    resp = RedirectResponse(nxt, status_code=303, headers=_NO_STORE)
    resp.set_cookie(COOKIE, _make_token(c, LONG_S if remember else SHORT_S),
                    max_age=LONG_S if remember else None, httponly=True, samesite="lax",
                    secure=_is_https(request), path="/")
    return resp


@router.get("/logout", include_in_schema=False)
def logout(request: Request):
    resp = RedirectResponse("/login?o=1", status_code=303, headers=_NO_STORE)
    resp.delete_cookie(COOKIE, path="/", secure=_is_https(request), httponly=True, samesite="lax")
    return resp


@router.get("/login", include_in_schema=False)
def login_page(request: Request, next: str = "/", e: int = 0, o: int = 0):  # noqa: A002
    nxt = _safe_next(next)
    if _session_user(request):
        return RedirectResponse(nxt, status_code=303, headers=_NO_STORE)
    msg, kind = "", ""
    if _creds() is None:
        msg, kind = "The login is not set up yet. Run the set-password tool on the PC first.", "err"
    elif e == 1:
        msg, kind = "Wrong username or password.", "err"
    elif e == 2:
        msg, kind = "Too many wrong tries. Wait 15 minutes, then try again.", "err"
    elif o == 1:
        msg, kind = "You are logged out.", "ok"
    page = _PAGE.replace("{{NEXT}}", html.escape(nxt, quote=True)).replace(
        "{{MSG}}", f'<p class="msg {kind}" role="alert">{html.escape(msg)}</p>' if msg else "")
    return HTMLResponse(page, headers={**_NO_STORE, "X-Frame-Options": "DENY", "X-Robots-Tag": "noindex, nofollow"})


_PAGE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>SEAN ALGO · Log in</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg?v=2">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;700&display=swap" rel="stylesheet">
<style>
  :root {
    --bg: hsl(220 27% 7%); --card: hsl(224 24% 11%); --line: hsl(224 22% 18%); --line-2: hsl(224 20% 26%);
    --text: hsl(215 20% 92%); --muted: hsl(218 14% 55%); --gold: hsl(39 95% 49%); --gold-dim: hsl(39 80% 40%);
    --red: hsl(352 90% 62%); --green: hsl(152 60% 48%);
    --sans: "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    --mono: "JetBrains Mono", ui-monospace, "Cascadia Mono", Consolas, monospace;
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0; background: var(--bg); color: var(--text); font-family: var(--sans);
    display: grid; place-items: center; padding: 24px;
    background-image:
      linear-gradient(hsl(224 22% 18% / .35) 1px, transparent 1px),
      linear-gradient(90deg, hsl(224 22% 18% / .35) 1px, transparent 1px);
    background-size: 44px 44px; background-position: center center;
  }
  .wrap { width: 100%; max-width: 380px; display: grid; gap: 18px; }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; letter-spacing: .02em; font-size: 20px; }
  .brand svg { color: var(--gold); }
  .card {
    background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 26px 24px 22px;
    box-shadow: 0 24px 60px -30px rgb(0 0 0 / .8);
  }
  .eyebrow { font-family: var(--mono); font-size: 11px; letter-spacing: .14em; color: var(--gold); text-transform: uppercase; }
  h1 { margin: 6px 0 4px; font-size: 22px; font-weight: 600; text-wrap: balance; }
  .sub { margin: 0 0 20px; color: var(--muted); font-size: 13.5px; line-height: 1.5; }
  form { display: grid; gap: 14px; }
  label { display: grid; gap: 6px; font-size: 12px; font-family: var(--mono); letter-spacing: .06em; color: var(--muted); text-transform: uppercase; }
  .field { position: relative; }
  input[type=text], input[type=password] {
    width: 100%; background: var(--bg); color: var(--text); border: 1px solid var(--line-2); border-radius: 8px;
    padding: 11px 12px; font: 500 15px var(--sans); outline: none; transition: border-color .15s, box-shadow .15s;
  }
  input[type=password] { padding-right: 64px; }
  input:focus { border-color: var(--gold); box-shadow: 0 0 0 3px hsl(39 95% 49% / .18); }
  .show {
    position: absolute; right: 6px; top: 50%; transform: translateY(-50%); background: none; border: 0;
    color: var(--muted); font: 600 11px var(--mono); letter-spacing: .06em; padding: 6px 8px; cursor: pointer; border-radius: 6px;
  }
  .show:hover, .show:focus-visible { color: var(--text); outline: none; background: hsl(224 22% 18%); }
  .remember { display: flex; align-items: center; gap: 9px; font: 13px var(--sans); color: var(--muted); text-transform: none; letter-spacing: 0; cursor: pointer; }
  .remember input { width: 16px; height: 16px; accent-color: var(--gold); margin: 0; }
  button[type=submit] {
    margin-top: 4px; background: var(--gold); color: hsl(220 27% 7%); border: 0; border-radius: 8px; padding: 12px;
    font: 700 14px var(--sans); letter-spacing: .04em; text-transform: uppercase; cursor: pointer; transition: background .15s;
  }
  button[type=submit]:hover { background: hsl(39 95% 55%); }
  button[type=submit]:focus-visible { outline: 2px solid var(--text); outline-offset: 2px; }
  button[type=submit][disabled] { opacity: .7; cursor: wait; }
  .msg { margin: 0 0 16px; padding: 10px 12px; border-radius: 8px; font-size: 13.5px; line-height: 1.45; border: 1px solid; }
  .msg.err { color: var(--red); border-color: hsl(352 90% 62% / .35); background: hsl(352 90% 62% / .08); }
  .msg.ok { color: var(--green); border-color: hsl(152 60% 48% / .35); background: hsl(152 60% 48% / .08); }
  .foot { text-align: center; font: 11px var(--mono); letter-spacing: .08em; color: var(--muted); }
  .foot .dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--gold); margin-right: 6px; vertical-align: 1px; }
  @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
</style>
</head>
<body>
<main class="wrap">
  <div class="brand">
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>
    SEAN ALGO
  </div>
  <section class="card">
    <div class="eyebrow">Private dashboard</div>
    <h1>Log in to continue</h1>
    <p class="sub">Signals, live bots and plans are for the owner only.</p>
    {{MSG}}
    <form method="post" action="/api/auth/login" autocomplete="on" id="f">
      <input type="hidden" name="next" value="{{NEXT}}">
      <label>Username
        <input type="text" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus>
      </label>
      <label>Password
        <span class="field">
          <input type="password" name="password" id="pw" autocomplete="current-password" required>
          <button type="button" class="show" id="show" aria-controls="pw" aria-pressed="false">SHOW</button>
        </span>
      </label>
      <label class="remember"><input type="checkbox" name="remember" value="1" checked> Keep me logged in for 30 days</label>
      <button type="submit" id="go">Log in</button>
    </form>
  </section>
  <div class="foot"><span class="dot"></span>XAUUSD SIGNAL ENGINE</div>
</main>
<script>
  (function () {
    var pw = document.getElementById("pw"), b = document.getElementById("show");
    b.addEventListener("click", function () {
      var on = pw.type === "password"; pw.type = on ? "text" : "password";
      b.textContent = on ? "HIDE" : "SHOW"; b.setAttribute("aria-pressed", on ? "true" : "false"); pw.focus();
    });
    var g = document.getElementById("go");
    document.getElementById("f").addEventListener("submit", function () { g.disabled = true; g.textContent = "Checking..."; });
    window.addEventListener("pageshow", function () { g.disabled = false; g.textContent = "Log in"; });
  })();
</script>
</body>
</html>
"""

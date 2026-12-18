"""SEAN-ALGO web package.

`app` is loaded lazily. A plain `from web import tracking` (the Trade Tracking worker, tracking_mt5_worker.py) used
to import the whole dashboard through this file, which started a second news warm-up thread in that process: every
Forex Factory / Nasdaq / Google News request went out twice, and Google News answered 429 from 2026-12-17.
The dashboard itself is started with uvicorn "web.web_server:app" and never used this attribute.
"""


def __getattr__(name: str):
    if name == "app":
        from .web_server import app
        return app
    raise AttributeError(f"module 'web' has no attribute {name!r}")


__all__ = ["app"]

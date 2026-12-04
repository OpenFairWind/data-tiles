"""Public pages: map browser, API guide, PWA manifest and service worker, health probes."""
from __future__ import annotations

import json
from pathlib import Path

import requests
from flask import Blueprint, Response, abort, current_app, jsonify, render_template, send_file, session
from sqlalchemy import text

from . import settings as cfg
from .db import get_db
from .services import logo_path

bp = Blueprint("public", __name__)
STATIC = Path(__file__).with_name("static")


@bp.get("/")
def index():
    # Marks this browser as a portal UI client for the gateway's UI rate class.
    session["ui"] = True
    session.permanent = True
    return render_template("index.html")


@bp.get("/api-guide")
def api_guide():
    session["ui"] = True
    return render_template("api_guide.html")


@bp.get("/about")
def about():
    return render_template("about.html")


@bp.get("/branding/logo.png")
def logo():
    path = logo_path()
    if not path.is_file():
        abort(404)
    return send_file(path, mimetype="image/png", max_age=300)


@bp.get("/js/datatiles-client.js")
def datatiles_client():
    """The shared DNT1 decoder from ``plugins/common`` (copied into the image at build time)."""
    for candidate in (STATIC / "datatiles-client.js",
                      Path(__file__).resolve().parents[2] / "plugins" / "common" / "datatiles-client.js"):
        if candidate.is_file():
            return send_file(candidate, mimetype="text/javascript", max_age=3600)
    abort(404)


@bp.get("/manifest.webmanifest")
def manifest():
    values = cfg.all_values(get_db())
    body = {
        "name": values["site.name"], "short_name": values["site.name"][:12], "description": values["site.tagline"],
        "start_url": "/", "scope": "/", "display": "standalone", "orientation": "any",
        "background_color": values["theme.body_bg"], "theme_color": values["theme.primary"],
        "icons": [{"src": "/static/icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"},
                  {"src": "/static/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any"},
                  {"src": "/static/icons/maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"}],
    }
    return Response(json.dumps(body), mimetype="application/manifest+json")


@bp.get("/service-worker.js")
def service_worker():
    response = send_file(STATIC / "service-worker.js", mimetype="text/javascript", max_age=0)
    response.headers["Service-Worker-Allowed"] = "/"
    response.headers["Cache-Control"] = "no-cache"
    return response


@bp.get("/offline")
def offline():
    return render_template("offline.html")


@bp.get("/healthz")
def healthz():
    return jsonify({"status": "ok"})


@bp.get("/readyz")
def readyz():
    problems = {}
    try:
        get_db().execute(text("SELECT 1"))
    except Exception as exc:  # noqa: BLE001
        problems["database"] = type(exc).__name__
    try:
        response = requests.get(current_app.config["UPSTREAM_URL"].rstrip("/") + "/readyz", timeout=3)
        if not response.ok:
            problems["upstream"] = response.status_code
    except requests.RequestException as exc:
        problems["upstream"] = type(exc).__name__
    return jsonify({"status": "ready" if not problems else "degraded", "problems": problems}), 200 if not problems else 503

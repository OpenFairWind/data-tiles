"""Authenticating, rate-limiting, logging reverse proxy in front of the Online Delivery server.

The gateway forwards read-only requests unchanged; response bodies (DNT1 numeric
tiles, JSON, derived portrayals) are passed through byte-for-byte.
"""
from __future__ import annotations

import json
import threading
import time
from dataclasses import dataclass

import requests
from flask import Blueprint, Response, current_app, request, session
from flask_login import current_user
from sqlalchemy import select

from . import settings as cfg
from . import telemetry
from .db import get_db
from .models import ApiKey
from .services import KEY_PREFIX, client_ip, key_digest, request_origin

bp = Blueprint("gateway", __name__)

FORWARDED_REQUEST_HEADERS = ("Accept", "If-None-Match", "If-Modified-Since")
FORWARDED_RESPONSE_HEADERS = ("Content-Type", "ETag", "Cache-Control", "Last-Modified", "Retry-After",
                              "DataTiles-Source-CRS", "DataTiles-Output-CRS", "DataTiles-Algorithm", "DataTiles-Nodata-Rule",
                              "Access-Control-Expose-Headers")
CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "X-API-Key, X-App-Id, Authorization, If-None-Match, Accept",
    "Access-Control-Max-Age": "600",
}


class RateLimiter:
    """Fixed one-minute windows per identity; process-local by design (see README)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._counts: dict[tuple[str, int], int] = {}
        self._minute = 0

    def allow(self, identity: str, limit: int, now: float | None = None) -> tuple[bool, int]:
        if limit <= 0:
            return True, 0
        minute = int((now or time.time()) // 60)
        with self._lock:
            if minute != self._minute:
                self._counts = {k: v for k, v in self._counts.items() if k[1] >= minute}
                self._minute = minute
            count = self._counts.get((identity, minute), 0) + 1
            self._counts[(identity, minute)] = count
        return count <= limit, max(0, limit - count)


limiter = RateLimiter()


@dataclass(frozen=True)
class KeyInfo:
    id: int
    user_id: int
    usable: bool
    rate: int | None
    origin: str | None = None
    app_id: str | None = None


_key_cache: dict[str, tuple[float, KeyInfo | None]] = {}
_key_cache_lock = threading.Lock()
KEY_CACHE_SECONDS = 15.0


def forget_keys() -> None:
    with _key_cache_lock:
        _key_cache.clear()


def lookup_key(secret: str) -> KeyInfo | None:
    digest = key_digest(secret)
    now = time.monotonic()
    with _key_cache_lock:
        cached = _key_cache.get(digest)
    if cached and now - cached[0] < KEY_CACHE_SECONDS:
        return cached[1]
    key = get_db().scalar(select(ApiKey).where(ApiKey.key_hash == digest))
    info = KeyInfo(key.id, key.user_id, key.usable(), key.rate_limit, key.allowed_origin, key.app_id) if key else None
    with _key_cache_lock:
        if len(_key_cache) > 10_000:
            _key_cache.clear()
        _key_cache[digest] = (now, info)
    return info


def binding_error(info: KeyInfo) -> str | None:
    """Why the request may not use this key, or ``None``.

    The key owner, signed in to the portal, may test any of their keys (the playground).
    Origin and application bindings rely on headers that browsers set and page scripts
    cannot forge, but that non-browser clients can; see README "Key bindings".
    """
    if current_user.is_authenticated and current_user.id == info.user_id:
        return None
    if info.origin and request_origin() != info.origin:
        return f"This key may be used only by pages served from {info.origin}."
    if info.app_id and request.headers.get("X-App-Id", "").strip() != info.app_id:
        return "This key may be used only by its registered application (X-App-Id header)."
    return None


def presented_key() -> str | None:
    value = request.headers.get("X-API-Key", "").strip()
    if not value:
        auth = request.headers.get("Authorization", "")
        if auth.startswith("Bearer ") and auth[7:].strip().startswith(KEY_PREFIX):
            value = auth[7:].strip()
    if not value:
        value = request.args.get("api_key", "").strip()
    return value or None


def classify(path: str) -> tuple[str, str]:
    parts = [p for p in path.split("/") if p]
    if "tiles" in parts or (parts[:1] == ["maps"] and len(parts) >= 5):
        kind = "tile"
    elif parts[-1:] in (["frames"], ["netcdf"], ["datasets"], ["maps"], ["tilejson.json"], ["dimensions"], ["times"]):
        kind = "discovery"
    elif parts[:1] in (["docs"], ["openapi.json"]):
        kind = "docs"
    else:
        kind = "other"
    product = parts[2] if parts[:2] == ["api", "netcdf"] and len(parts) > 2 else ""
    if parts[:2] == ["api", "datasets"] and len(parts) > 2:
        product = parts[2]
    if parts[:1] == ["maps"] and len(parts) > 1:
        product = parts[1]
    return kind, product[:64]


def _deny(status: int, error: str, message: str, extra: dict | None = None) -> Response:
    response = current_app.response_class(
        json.dumps({"error": error, "detail": message}), status=status, mimetype="application/json")
    response.headers.update(CORS_HEADERS)
    for name, value in (extra or {}).items():
        response.headers[name] = value
    return response


def _session() -> requests.Session:
    upstream = current_app.extensions.get("portal_upstream_session")
    if upstream is None:
        upstream = requests.Session()
        adapter = requests.adapters.HTTPAdapter(pool_connections=4, pool_maxsize=64, max_retries=0)
        upstream.mount("http://", adapter)
        upstream.mount("https://", adapter)
        current_app.extensions["portal_upstream_session"] = upstream
    return upstream


# Each default-only rule has its own endpoint: rules that share an endpoint and identical
# defaults make Werkzeug redirect all of them to one URL (/maps and /openapi.json to /docs).
@bp.route("/api/<path:subpath>", methods=["GET", "HEAD", "OPTIONS"])
@bp.route("/maps/<path:subpath>", methods=["GET", "HEAD", "OPTIONS"])
@bp.route("/maps", defaults={"subpath": ""}, methods=["GET", "HEAD", "OPTIONS"], strict_slashes=False, endpoint="proxy_maps")
@bp.route("/openapi.json", defaults={"subpath": ""}, methods=["GET", "HEAD", "OPTIONS"], endpoint="proxy_openapi")
@bp.route("/docs", defaults={"subpath": ""}, methods=["GET", "HEAD", "OPTIONS"], endpoint="proxy_docs")
def proxy(subpath: str):
    started = time.perf_counter()
    if request.method == "OPTIONS":
        return Response(status=204, headers=CORS_HEADERS)
    db = get_db()
    telemetry.ensure_writer(current_app._get_current_object())
    ip = client_ip(db)
    kind, product = classify(request.path)
    user_id = current_user.id if current_user.is_authenticated else None
    key_id = None
    access = "anonymous"
    secret = presented_key()
    status = 500
    bytes_out = 0
    upstream_ms = 0.0
    try:
        if secret:
            info = lookup_key(secret)
            if info is None or not info.usable:
                status = 401
                return _deny(401, "invalid_api_key", "The API key is unknown, pending, expired, rejected, or revoked.")
            refusal = binding_error(info)
            if refusal:
                status = 403
                return _deny(403, "api_key_binding", refusal)
            key_id, user_id, access = info.id, info.user_id, "key"
            limit = info.rate if info.rate is not None else cfg.get_int(db, "api.key.rate")
            identity = f"key:{info.id}"
        elif session.get("ui"):
            access = "ui"
            limit = cfg.get_int(db, "api.ui.rate")
            identity = f"ui:{ip}"
        else:
            if not cfg.get_bool(db, "api.anonymous.enabled"):
                status = 401
                return _deny(401, "api_key_required", "Present an active API key in the X-API-Key header.")
            limit = cfg.get_int(db, "api.anonymous.rate")
            identity = f"ip:{ip}"
        allowed, remaining = limiter.allow(identity, limit)
        if not allowed:
            status = 429
            return _deny(429, "rate_limited", f"More than {limit} requests per minute.",
                         {"Retry-After": str(60 - int(time.time()) % 60), "X-RateLimit-Limit": str(limit)})
        params = [(k, v) for k, v in request.args.items(multi=True) if k != "api_key"]
        headers = {name: request.headers[name] for name in FORWARDED_REQUEST_HEADERS if name in request.headers}
        url = current_app.config["UPSTREAM_URL"].rstrip("/") + request.path
        upstream_started = time.perf_counter()
        try:
            upstream = _session().request(request.method, url, params=params, headers=headers,
                                          timeout=(5, current_app.config["UPSTREAM_TIMEOUT"]), allow_redirects=False)
        except requests.RequestException:
            status = 502
            return _deny(502, "upstream_unavailable", "The DataTiles server did not respond.")
        upstream_ms = (time.perf_counter() - upstream_started) * 1000
        status = upstream.status_code
        body = upstream.content
        bytes_out = len(body)
        response = Response(body, status=status)
        for name in FORWARDED_RESPONSE_HEADERS:
            if name in upstream.headers:
                response.headers[name] = upstream.headers[name]
        response.headers.update(CORS_HEADERS)
        if limit > 0:
            response.headers["X-RateLimit-Limit"] = str(limit)
            response.headers["X-RateLimit-Remaining"] = str(remaining)
        if not cfg.get_bool(db, "api.anonymous.enabled") and "Cache-Control" in response.headers:
            response.headers["Cache-Control"] = response.headers["Cache-Control"].replace("public", "private")
        return response
    finally:
        telemetry.record({
            "ts": time.time(), "method": request.method, "path": request.path[:512],
            "query": "&".join(f"{k}={v}" for k, v in request.args.items(multi=True) if k != "api_key")[:1024],
            "kind": kind, "product": product, "variable": request.args.get("variable", "")[:64],
            "status": status, "duration_ms": round((time.perf_counter() - started) * 1000, 2),
            "upstream_ms": round(upstream_ms, 2), "bytes_out": bytes_out, "client_ip": ip,
            "user_id": user_id, "key_id": key_id, "access": access,
            "user_agent": request.headers.get("User-Agent", "")[:256] if cfg.get_bool(db, "logs.store_user_agent") else "",
        })
        if current_app.config.get("TELEMETRY_SYNC"):
            telemetry.flush(current_app._get_current_object())

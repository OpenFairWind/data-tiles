"""DataTiles Portal: public PWA, accounts, API keys, and administration for the Online Delivery server."""
from __future__ import annotations

import logging
import os
import secrets
from datetime import datetime, timedelta, timezone
from pathlib import Path

from flask import Flask, g, render_template, request
from flask_login import LoginManager, current_user
from flask_wtf.csrf import CSRFProtect

__version__ = "0.2.0"
LOG = logging.getLogger(__name__)


def _secret_key(state_dir: Path) -> str:
    configured = os.environ.get("PORTAL_SECRET_KEY", "")
    if configured:
        return configured
    path = state_dir / "secret-key"
    if not path.exists():
        state_dir.mkdir(parents=True, exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(secrets.token_urlsafe(48))
    return path.read_text(encoding="utf-8").strip()


def create_app(overrides: dict | None = None) -> Flask:
    app = Flask(__name__)
    state = Path(os.environ.get("PORTAL_STATE_DIR", "/data/state"))
    app.config.update(
        STATE_DIR=str(state),
        DATABASE_URL=os.environ.get("PORTAL_DATABASE_URL", f"sqlite:///{state / 'portal.db'}"),
        CONFIG_DIR=os.environ.get("PORTAL_CONFIG_DIR", "/config"),
        SEED_DIR=os.environ.get("PORTAL_SEED_DIR", ""),
        UPSTREAM_URL=os.environ.get("PORTAL_UPSTREAM_URL", "http://datatiles-server:8080"),
        UPSTREAM_TIMEOUT=float(os.environ.get("PORTAL_UPSTREAM_TIMEOUT", "120")),
        ADMIN_PASSWORD=os.environ.get("PORTAL_ADMIN_PASSWORD", ""),
        KEY_ENCRYPTION_KEY=os.environ.get("PORTAL_KEY_ENCRYPTION_KEY", ""),
        SESSION_COOKIE_SECURE=os.environ.get("PORTAL_SESSION_COOKIE_SECURE", "0") == "1",
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        REMEMBER_COOKIE_HTTPONLY=True,
        PERMANENT_SESSION_LIFETIME=timedelta(days=14),
        MAX_CONTENT_LENGTH=4 * 1024 * 1024,
        WTF_CSRF_TIME_LIMIT=None,
        TELEMETRY_SYNC=False,
    )
    if overrides:
        app.config.update(overrides)
    state = Path(app.config["STATE_DIR"])
    state.mkdir(parents=True, exist_ok=True)
    app.config.setdefault("SECRET_KEY", None)
    if not app.config.get("SECRET_KEY"):
        app.config["SECRET_KEY"] = _secret_key(state)
    from .services import load_key_encryption_key
    app.config["KEY_ENCRYPTION_KEY"] = load_key_encryption_key(state, app.config.get("KEY_ENCRYPTION_KEY") or "")

    from . import settings as cfg
    from .account import bp as account_bp
    from .admin import bp as admin_bp
    from .auth import bp as auth_bp, oauth, sso_providers
    from .db import bootstrap, get_db, init_engine, seed_configuration
    from .gateway import bp as gateway_bp
    from .models import User
    from .public import bp as public_bp
    from .services import impersonator, logo_path, theme

    init_engine(app)
    bootstrap(app)
    seed_configuration(app)
    csrf = CSRFProtect(app)
    csrf.exempt(gateway_bp)
    oauth.init_app(app)

    login = LoginManager(app)
    login.login_view = "auth.login"
    login.login_message_category = "info"

    @login.user_loader
    def _load(user_id: str):
        user = get_db().get(User, int(user_id))
        return user if user and user.active else None

    app.jinja_env.filters["utc"] = lambda ts: datetime.fromtimestamp(float(ts), timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

    for blueprint in (public_bp, auth_bp, account_bp, admin_bp, gateway_bp):
        app.register_blueprint(blueprint)

    from .cli import portal
    app.cli.add_command(portal)

    @app.context_processor
    def _inject():
        if "portal_values" not in g:
            g.portal_values = cfg.all_values(get_db())
        values = g.portal_values
        return {"site": values, "theme": theme(values), "has_logo": logo_path().is_file(),
                "can": lambda permission: current_user.is_authenticated and current_user.can(permission),
                "settings_pages": cfg.PAGES, "sso_providers": sso_providers, "portal_version": __version__,
                "impersonator": impersonator(),
                "registration_open": cfg.get_bool(get_db(), "auth.registration.enabled")
                and cfg.get_bool(get_db(), "auth.local.enabled")}

    @app.after_request
    def _security_headers(response):
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        if response.mimetype == "text/html" and not request.path.startswith("/docs"):
            response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
        return response

    for code in (400, 403, 404, 410, 429, 500, 503):
        @app.errorhandler(code)
        def _error(exc, code=code):
            description = getattr(exc, "description", "") or ""
            if request.path.startswith(("/api/", "/maps/")) or request.accept_mimetypes.best == "application/json":
                return {"error": code, "detail": description}, code
            return render_template("error.html", code=code, description=description), code

    return app

"""Sign-in, e-mail-only registration with verification, password reset, and single sign-on."""
from __future__ import annotations

import hashlib
import re
import threading
import time
from urllib.parse import urljoin

from authlib.integrations.flask_client import OAuth
from flask import Blueprint, abort, current_app, flash, redirect, render_template, request, session, url_for
from flask_login import current_user, login_required, login_user, logout_user
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from sqlalchemy import func, select
from werkzeug.security import check_password_hash, generate_password_hash

from . import settings as cfg
from .db import get_db
from .models import Role, User, utcnow
from .services import IMPERSONATOR, audit, client_ip, impersonator, safe_next, send_mail

bp = Blueprint("auth", __name__)
EMAIL = re.compile(r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$")
MIN_PASSWORD = 12
oauth = OAuth()

_failures: dict[str, list[float]] = {}
_failures_lock = threading.Lock()


def _throttled(identity: str) -> bool:
    now = time.time()
    with _failures_lock:
        recent = [t for t in _failures.get(identity, []) if now - t < 900]
        _failures[identity] = recent
        return len(recent) >= 10


def _failed(identity: str) -> None:
    with _failures_lock:
        _failures.setdefault(identity, []).append(time.time())


def _serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(current_app.config["SECRET_KEY"], salt="datatiles-portal-account-v1")


def _fingerprint(user: User) -> str:
    """Changes whenever the password changes, so links are single-use."""
    return hashlib.sha256((user.password_hash or "").encode()).hexdigest()[:16]


def account_link(user: User, purpose: str) -> str:
    token = _serializer().dumps({"u": user.id, "e": user.email, "p": purpose, "f": _fingerprint(user)})
    base = cfg.get(get_db(), "site.public_base_url").rstrip("/") or request.url_root.rstrip("/")
    return urljoin(base + "/", url_for("auth.set_password", token=token).lstrip("/"))


def _load_token(token: str) -> tuple[User, str]:
    db = get_db()
    hours = cfg.get_int(db, "auth.verification.hours")
    try:
        data = _serializer().loads(token, max_age=hours * 3600)
    except SignatureExpired:
        abort(410, "This link has expired. Request a new one.")
    except BadSignature:
        abort(400, "This link is invalid.")
    user = db.get(User, int(data.get("u", 0)))
    if user is None or user.email != data.get("e") or _fingerprint(user) != data.get("f"):
        abort(400, "This link is invalid or has already been used.")
    return user, data.get("p", "verify")


def _domain_allowed(email: str, setting: str) -> bool:
    allowed = [d.strip().lower() for d in cfg.get(get_db(), setting).split(",") if d.strip()]
    return not allowed or email.rsplit("@", 1)[-1] in allowed


def _user_role():
    return get_db().scalar(select(Role).where(Role.name == "user"))


def sso_providers() -> list[dict]:
    db = get_db()
    providers = []
    if cfg.get_bool(db, "auth.google.enabled"):
        providers.append({"id": "google", "label": "Google"})
    if cfg.get_bool(db, "auth.microsoft.enabled"):
        providers.append({"id": "microsoft", "label": "Microsoft"})
    if cfg.get_bool(db, "auth.oidc.enabled"):
        providers.append({"id": "oidc", "label": cfg.get(db, "auth.oidc.name")})
    return providers


@bp.route("/login", methods=["GET", "POST"])
def login():
    db = get_db()
    target = safe_next(request.values.get("next")) or url_for("public.index")
    if current_user.is_authenticated:
        return redirect(target)
    if request.method == "POST":
        if not cfg.get_bool(db, "auth.local.enabled"):
            abort(403)
        name = request.form.get("username", "").strip().lower()
        ip = client_ip(db)
        if _throttled(ip) or _throttled(name):
            flash("Too many failed attempts. Try again in a few minutes.", "danger")
            return render_template("login.html", next=target, providers=sso_providers()), 429
        user = db.scalar(select(User).where(func.lower(User.username) == name))
        if user and user.active and user.password_hash and check_password_hash(user.password_hash, request.form.get("password", "")):
            session.pop(IMPERSONATOR, None)
            login_user(user, remember=request.form.get("remember") == "1")
            user.last_login_at = utcnow()
            audit(db, "login", user.username)
            db.commit()
            return redirect(target)
        _failed(ip)
        _failed(name)
        audit(db, "login_failed", name)
        db.commit()
        flash("Unknown user name or wrong password, or the account is not active.", "danger")
    return render_template("login.html", next=target, providers=sso_providers())


@bp.post("/logout")
@login_required
def logout():
    db = get_db()
    audit(db, "logout", current_user.username)
    db.commit()
    session.pop(IMPERSONATOR, None)
    logout_user()
    return redirect(url_for("public.index"))


@bp.post("/impersonation/stop")
@login_required
def impersonation_stop():
    """End impersonation and sign the administrator back in, like leaving ``sudo``.

    If the administrator's account was meanwhile disabled, deleted, or lost the
    permission, the session is closed instead.
    """
    db = get_db()
    real = impersonator()
    if real is None:
        return redirect(url_for("public.index"))
    target = current_user.username
    audit(db, "impersonation_ended", target)
    db.commit()
    session.pop(IMPERSONATOR, None)
    admin = db.get(User, int(real.get("id", 0)))
    if admin is None or not admin.active or not admin.can("users.impersonate"):
        logout_user()
        flash("Impersonation ended; sign in again.", "info")
        return redirect(url_for(".login"))
    login_user(admin, remember=False, fresh=False)
    flash(f"You are signed in as {admin.username} again.", "success")
    acted_on = db.scalar(select(User).where(User.username == target))
    return redirect(url_for("admin.user_edit", user_id=acted_on.id) if acted_on and admin.can("users.manage")
                    else url_for("public.index"))


@bp.route("/register", methods=["GET", "POST"])
def register():
    db = get_db()
    if not (cfg.get_bool(db, "auth.registration.enabled") and cfg.get_bool(db, "auth.local.enabled")):
        abort(404)
    if request.method == "POST":
        email = request.form.get("email", "").strip().lower()
        if not EMAIL.fullmatch(email) or len(email) > 320:
            flash("Enter a valid e-mail address.", "danger")
            return render_template("register.html", email=email), 400
        if not _domain_allowed(email, "auth.registration.allowed_domains"):
            flash("Registration is not open to this e-mail domain.", "danger")
            return render_template("register.html", email=email), 403
        if _throttled(f"register:{client_ip(db)}"):
            abort(429)
        _failed(f"register:{client_ip(db)}")  # counts registrations, not only failures
        user = db.scalar(select(User).where(User.email == email))
        if user is None:
            user = User(username=email, email=email, email_verified=False, active=False, password_hash=None)
            role = _user_role()
            if role:
                user.roles.append(role)
            db.add(user)
            db.flush()
            audit(db, "register", email)
        purpose = "reset" if user.email_verified else "verify"
        link = account_link(user, purpose)
        name = cfg.get(db, "site.name")
        send_mail(db, email, f"{name}: confirm your e-mail address",
                  f"Someone, hopefully you, asked to use this address with {name}.\n\n"
                  f"Open the following link within {cfg.get_int(db, 'auth.verification.hours')} hours to confirm it "
                  f"and choose your password:\n\n{link}\n\nIf you did not ask for this, ignore this message.\n")
        db.commit()
        return render_template("register_sent.html", email=email)
    return render_template("register.html", email="")


@bp.route("/forgot", methods=["GET", "POST"])
def forgot():
    db = get_db()
    if request.method == "POST":
        email = request.form.get("email", "").strip().lower()
        if _throttled(f"forgot:{client_ip(db)}"):
            abort(429)
        _failed(f"forgot:{client_ip(db)}")
        user = db.scalar(select(User).where(User.email == email)) if EMAIL.fullmatch(email) else None
        if user is not None:
            purpose = "reset" if user.email_verified else "verify"
            send_mail(db, email, f"{cfg.get(db, 'site.name')}: reset your password",
                      f"Open the following link to choose a new password:\n\n{account_link(user, purpose)}\n\n"
                      "If you did not ask for this, ignore this message.\n")
            audit(db, "password_reset_requested", email)
            db.commit()
        return render_template("register_sent.html", email=email, reset=True)
    return render_template("forgot.html")


@bp.route("/account/password/<token>", methods=["GET", "POST"])
def set_password(token: str):
    user, purpose = _load_token(token)
    if request.method == "POST":
        password = request.form.get("password", "")
        if len(password) < MIN_PASSWORD or password != request.form.get("confirm", ""):
            flash(f"Passwords must match and contain at least {MIN_PASSWORD} characters.", "danger")
            return render_template("set_password.html", user=user, purpose=purpose), 400
        db = get_db()
        user.password_hash = generate_password_hash(password)
        if purpose == "verify":
            # First verification activates the account; a reset never re-enables a disabled one.
            user.email_verified = True
            user.active = True
        audit(db, "email_verified" if purpose == "verify" else "password_reset", user.username)
        db.commit()
        if not user.active:
            flash("Your password was changed, but the account is disabled. Contact an administrator.", "warning")
            return redirect(url_for("auth.login"))
        session.pop(IMPERSONATOR, None)
        login_user(user)
        flash("Your password is set and you are signed in.", "success")
        return redirect(url_for("account.keys"))
    return render_template("set_password.html", user=user, purpose=purpose)


# --------------------------------------------------------------------------- SSO
def _provider(name: str):
    db = get_db()
    if name == "google" and cfg.get_bool(db, "auth.google.enabled"):
        metadata = "https://accounts.google.com/.well-known/openid-configuration"
        client_id, secret, scope = cfg.get(db, "auth.google.client_id"), cfg.get(db, "auth.google.client_secret"), "openid email profile"
    elif name == "microsoft" and cfg.get_bool(db, "auth.microsoft.enabled"):
        tenant = cfg.get(db, "auth.microsoft.tenant") or "common"
        metadata = f"https://login.microsoftonline.com/{tenant}/v2.0/.well-known/openid-configuration"
        client_id, secret, scope = cfg.get(db, "auth.microsoft.client_id"), cfg.get(db, "auth.microsoft.client_secret"), "openid email profile"
    elif name == "oidc" and cfg.get_bool(db, "auth.oidc.enabled"):
        metadata = cfg.get(db, "auth.oidc.metadata_url")
        client_id, secret, scope = cfg.get(db, "auth.oidc.client_id"), cfg.get(db, "auth.oidc.client_secret"), cfg.get(db, "auth.oidc.scopes")
    else:
        abort(404)
    if not (metadata and client_id):
        abort(503, "This sign-in provider is not completely configured.")
    oauth._clients.pop(name, None)  # honour live administrator changes
    oauth._registry.pop(name, None)
    return oauth.register(name, server_metadata_url=metadata, client_id=client_id, client_secret=secret,
                          client_kwargs={"scope": scope})


def _callback_url(name: str) -> str:
    base = cfg.get(get_db(), "site.public_base_url").rstrip("/") or request.url_root.rstrip("/")
    return urljoin(base + "/", url_for("auth.sso_callback", provider=name).lstrip("/"))


@bp.get("/sso/<provider>")
def sso_start(provider: str):
    return _provider(provider).authorize_redirect(_callback_url(provider))


@bp.get("/sso/<provider>/callback")
def sso_callback(provider: str):
    db = get_db()
    client = _provider(provider)
    token = client.authorize_access_token()
    info = token.get("userinfo") or client.userinfo(token=token)
    email = str(info.get("email") or info.get("preferred_username") or "").strip().lower()
    if not EMAIL.fullmatch(email) or info.get("email_verified") is False:
        abort(403, "The identity provider did not supply a verified e-mail address.")
    if provider == "google" and not _domain_allowed(email, "auth.google.allowed_domains"):
        abort(403, "This Google Workspace domain is not allowed.")
    user = db.scalar(select(User).where(User.email == email))
    if user is None:
        if not cfg.get_bool(db, "auth.sso.auto_provision"):
            abort(403, "No account exists for this identity; ask an administrator.")
        user = User(username=email, email=email, email_verified=True, active=True, password_hash=None,
                    display_name=str(info.get("name") or "")[:128])
        role = _user_role()
        if role:
            user.roles.append(role)
        db.add(user)
        audit(db, "register_sso", email, provider)
    if not user.active and user.email_verified:
        abort(403, "This account is disabled.")
    user.email_verified = True
    user.active = True
    user.last_login_at = utcnow()
    db.commit()
    session.pop(IMPERSONATOR, None)
    login_user(user)
    audit(db, "login_sso", email, provider)
    db.commit()
    return redirect(url_for("public.index"))

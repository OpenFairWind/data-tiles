"""Registered-user area: profile, API-key requests (CRUD), and the API playground."""
from __future__ import annotations

from datetime import timedelta

from flask import Blueprint, abort, flash, redirect, render_template, request, url_for
from flask_login import current_user, login_required
from sqlalchemy import select
from werkzeug.security import check_password_hash, generate_password_hash

from . import settings as cfg
from .auth import MIN_PASSWORD
from .db import get_db
from .gateway import forget_keys
from .models import ApiKey, User, utcnow
from .services import (audit, check_app_id, impersonator, new_api_key, normalise_origin, permission_required, seal_secret,
                       send_mail)

bp = Blueprint("account", __name__, url_prefix="/account")


def _own_key(key_id: int) -> ApiKey:
    key = get_db().get(ApiKey, key_id)
    if key is None or key.user_id != current_user.id:
        abort(404)
    return key


def read_binding(form) -> tuple[str | None, str | None]:
    """Return ``(allowed_origin, app_id)`` from a key form; exactly one must be given."""
    kind = form.get("binding", "")
    value = form.get("binding_value", "").strip()
    if kind == "origin":
        return normalise_origin(value), None
    if kind == "app":
        return None, check_app_id(value)
    raise ValueError("Choose whether the key is for a website or a mobile application.")


def issue_key(db, user: User, name: str, reason: str, origin: str | None, app_id: str | None) -> tuple[ApiKey, str]:
    """Record a key request for ``user`` (approved at once if the policy says so); return it and its secret."""
    secret, prefix, digest = new_api_key()
    days = cfg.get_int(db, "api.keys.default_days")
    auto = cfg.get_bool(db, "api.keys.auto_approve")
    key = ApiKey(user_id=user.id, name=name, reason=reason[:4000], prefix=prefix, key_hash=digest,
                 secret_encrypted=seal_secret(secret),
                 status="active" if auto else "pending", allowed_origin=origin, app_id=app_id,
                 expires_at=utcnow() + timedelta(days=days) if days else None)
    if auto:
        key.review_note = "approved automatically by policy"
        key.reviewed_at = utcnow()
    db.add(key)
    db.flush()
    db.refresh(key)
    audit(db, "key_requested", f"{prefix}… ({user.username})", f"{key.binding}: {reason[:500]}")
    if not auto:
        for admin in _admins(db):
            send_mail(db, admin.email, f"{cfg.get(db, 'site.name')}: API key request from {user.username}",
                      f"{user.username} requested the API key '{name}' for {key.binding}.\n\nMotivation:\n{reason}\n\n"
                      f"Review it under Administration ▸ API keys.\n")
    return key, secret


def _admins(db) -> list[User]:
    return [user for user in db.scalars(select(User).where(User.active.is_(True))) if user.can("keys.manage") and user.email]


@bp.route("/", methods=["GET", "POST"])
@login_required
def profile():
    db = get_db()
    if request.method == "POST":
        user = db.get(User, current_user.id)
        user.display_name = request.form.get("display_name", "").strip()[:128]
        new = request.form.get("new_password", "")
        if new and impersonator():
            flash("Passwords cannot be changed while acting as another user.", "danger")
            return redirect(url_for(".profile"))
        if new:
            if user.password_hash and not check_password_hash(user.password_hash, request.form.get("current_password", "")):
                flash("The current password is wrong.", "danger")
                return redirect(url_for(".profile"))
            if len(new) < MIN_PASSWORD or new != request.form.get("confirm_password", ""):
                flash(f"New passwords must match and contain at least {MIN_PASSWORD} characters.", "danger")
                return redirect(url_for(".profile"))
            user.password_hash = generate_password_hash(new)
            audit(db, "password_changed", user.username)
        db.commit()
        flash("Profile saved.", "success")
        return redirect(url_for(".profile"))
    return render_template("profile.html")


@bp.get("/keys")
@permission_required("keys.own")
def keys():
    db = get_db()
    return render_template("keys.html", keys=current_user.api_keys, settings=cfg.all_values(db),
                           secret=None, new_key=None)


@bp.post("/keys")
@permission_required("keys.own")
def create_key():
    db = get_db()
    name = request.form.get("name", "").strip()[:128]
    reason = request.form.get("reason", "").strip()
    minimum = cfg.get_int(db, "api.keys.min_reason")
    live = [k for k in current_user.api_keys if k.status in {"pending", "active"}]
    try:
        origin, app_id = read_binding(request.form)
    except ValueError as exc:
        flash(str(exc), "danger")
        return redirect(url_for(".keys"))
    if not name:
        flash("Give the key a name.", "danger")
    elif len(reason) < minimum:
        flash(f"Explain the intended use in at least {minimum} characters.", "danger")
    elif len(live) >= cfg.get_int(db, "api.keys.max_per_user"):
        flash("You have reached the maximum number of pending or active keys. Revoke one first.", "danger")
    else:
        key, secret = issue_key(db, db.get(User, current_user.id), name, reason, origin, app_id)
        db.commit()
        db.refresh(current_user)
        return render_template("keys.html", keys=current_user.api_keys, settings=cfg.all_values(db),
                               secret=secret, new_key=key)
    return redirect(url_for(".keys"))


@bp.post("/keys/<int:key_id>")
@permission_required("keys.own")
def update_key(key_id: int):
    db = get_db()
    key = _own_key(key_id)
    key.name = request.form.get("name", key.name).strip()[:128] or key.name
    if key.status == "pending":
        reason = request.form.get("reason", key.reason).strip()
        if len(reason) < cfg.get_int(db, "api.keys.min_reason"):
            flash("The motivation is too short.", "danger")
            return redirect(url_for(".keys"))
        key.reason = reason[:4000]
        if request.form.get("binding"):
            try:
                key.allowed_origin, key.app_id = read_binding(request.form)
            except ValueError as exc:
                flash(str(exc), "danger")
                return redirect(url_for(".keys"))
    audit(db, "key_updated", f"{key.prefix}…", key.binding)
    db.commit()
    flash("Key updated.", "success")
    return redirect(url_for(".keys"))


@bp.post("/keys/<int:key_id>/revoke")
@permission_required("keys.own")
def revoke_key(key_id: int):
    db = get_db()
    key = _own_key(key_id)
    if key.status in {"pending", "active"}:
        key.status = "revoked"
        key.reviewed_at = utcnow()
        audit(db, "key_revoked", f"{key.prefix}…")
        db.commit()
        forget_keys()
        flash("Key revoked. It no longer authenticates requests.", "success")
    return redirect(url_for(".keys"))


@bp.post("/keys/<int:key_id>/delete")
@permission_required("keys.own")
def delete_key(key_id: int):
    db = get_db()
    key = _own_key(key_id)
    if key.status == "active":
        flash("Revoke an active key before deleting it.", "warning")
        return redirect(url_for(".keys"))
    audit(db, "key_deleted", f"{key.prefix}…")
    db.delete(key)
    db.commit()
    forget_keys()
    flash("Key deleted.", "success")
    return redirect(url_for(".keys"))


@bp.get("/playground")
@permission_required("keys.own")
def playground():
    active = [key for key in current_user.api_keys if key.usable()]
    return render_template("playground.html", keys=active)

"""Administration: dashboard, users (CRUD), API-key review, logs, and grouped settings pages."""
from __future__ import annotations

import csv
import io
import json
import os
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile

import requests
from flask import Blueprint, Response, abort, current_app, flash, jsonify, redirect, render_template, request, url_for
from flask_login import current_user
from sqlalchemy import func, or_, select
from werkzeug.security import generate_password_hash

from . import settings as cfg
from . import telemetry
from .auth import EMAIL, account_link
from .db import get_db
from .gateway import forget_keys
from .models import KEY_STATUSES, PERMISSIONS, ApiKey, AuditEvent, OutboxMessage, RequestLog, Role, User, utcnow
from .services import audit, deliver_smtp, permission_required, save_logo, send_mail, logo_path

bp = Blueprint("admin", __name__, url_prefix="/admin")
WINDOWS = {"900": "15 minutes", "3600": "1 hour", "21600": "6 hours", "86400": "24 hours", "604800": "7 days"}
PAGE_SIZE = 100


# --------------------------------------------------------------------------- dashboard
@bp.get("/")
@permission_required("logs.view")
def dashboard():
    return render_template("admin/dashboard.html", windows=WINDOWS)


def _upstream_status() -> dict:
    base = current_app.config["UPSTREAM_URL"].rstrip("/")
    out: dict = {"url": base}
    for name, path in (("health", "/healthz"), ("ready", "/readyz"), ("landing", "/")):
        started = time.perf_counter()
        try:
            response = requests.get(base + path, headers={"Accept": "application/json"}, timeout=5)
            out[name] = {"status": response.status_code, "ms": round((time.perf_counter() - started) * 1000, 1)}
            if name == "landing" and response.ok:
                body = response.json()
                out["version"] = body.get("version")
                out["render_threads_per_worker"] = body.get("render_threads_per_worker")
                out["max_inflight_renders_per_worker"] = body.get("max_inflight_renders_per_worker")
        except (requests.RequestException, ValueError) as exc:
            out[name] = {"status": None, "error": type(exc).__name__}
    try:
        response = requests.get(base + "/metrics", timeout=5)
        out["metrics"] = telemetry.parse_prometheus(response.text) if response.ok else {}
    except requests.RequestException:
        out["metrics"] = {}
    return out


@bp.get("/stats.json")
@permission_required("logs.view")
def stats():
    db = get_db()
    window = int(request.args.get("window", "3600"))
    if str(window) not in WINDOWS:
        abort(400)
    telemetry.flush(current_app._get_current_object())
    paths = {"state": current_app.config["STATE_DIR"], "netcdf": cfg.get(db, "paths.netcdf_root")}
    return jsonify({"generated_at": time.time(), "requests": telemetry.request_stats(db, window),
                    "accounts": telemetry.account_stats(db), "host": telemetry.host_stats(paths),
                    "upstream": _upstream_status()})


# --------------------------------------------------------------------------- users
@bp.get("/users")
@permission_required("users.manage")
def users():
    db = get_db()
    q = request.args.get("q", "").strip()
    query = select(User).order_by(User.id)
    if q:
        query = query.where(or_(User.username.ilike(f"%{q}%"), User.display_name.ilike(f"%{q}%")))
    return render_template("admin/users.html", users=db.scalars(query).all(), q=q)


def _apply_user_form(db, user: User, creating: bool) -> str | None:
    username = request.form.get("username", "").strip().lower()
    if creating or username != user.username:
        if username != "admin" and not EMAIL.fullmatch(username):
            return "The user name must be an e-mail address."
        if db.scalar(select(User).where(func.lower(User.username) == username, User.id != (user.id or 0))):
            return "That user name is already taken."
        user.username = username
        user.email = username if EMAIL.fullmatch(username) else None
    user.display_name = request.form.get("display_name", "").strip()[:128]
    user.active = request.form.get("active") == "1"
    user.email_verified = request.form.get("email_verified") == "1"
    role_ids = {int(r) for r in request.form.getlist("roles") if r.isdigit()}
    roles = [role for role in db.scalars(select(Role)) if role.id in role_ids]
    if user.id == current_user.id and not any("*" in role.permission_set() for role in roles):
        return "You cannot remove your own administrator role."
    user.roles = roles
    password = request.form.get("password", "")
    if password:
        if len(password) < 12:
            return "Passwords must contain at least 12 characters."
        user.password_hash = generate_password_hash(password)
    return None


@bp.route("/users/new", methods=["GET", "POST"])
@permission_required("users.manage")
def user_new():
    db = get_db()
    user = User(username="", active=True, email_verified=False)
    if request.method == "POST":
        error = _apply_user_form(db, user, True)
        if error:
            flash(error, "danger")
        else:
            db.add(user)
            db.flush()
            audit(db, "user_created", user.username)
            if request.form.get("invite") == "1" and user.email:
                send_mail(db, user.email, f"{cfg.get(db, 'site.name')}: your account",
                          f"An administrator created an account for you.\n\nOpen this link to confirm your address "
                          f"and choose a password:\n\n{account_link(user, 'verify')}\n")
            db.commit()
            flash("User created.", "success")
            return redirect(url_for(".users"))
    return render_template("admin/user_form.html", user=user, roles=db.scalars(select(Role)).all(), creating=True)


@bp.route("/users/<int:user_id>", methods=["GET", "POST"])
@permission_required("users.manage")
def user_edit(user_id: int):
    db = get_db()
    user = db.get(User, user_id) or abort(404)
    if request.method == "POST":
        error = _apply_user_form(db, user, False)
        if error:
            db.rollback()
            flash(error, "danger")
        else:
            audit(db, "user_updated", user.username)
            db.commit()
            forget_keys()
            flash("User saved.", "success")
            return redirect(url_for(".users"))
    return render_template("admin/user_form.html", user=user, roles=db.scalars(select(Role)).all(), creating=False)


@bp.post("/users/<int:user_id>/delete")
@permission_required("users.manage")
def user_delete(user_id: int):
    db = get_db()
    user = db.get(User, user_id) or abort(404)
    if user.id == current_user.id:
        flash("You cannot delete your own account.", "danger")
        return redirect(url_for(".users"))
    audit(db, "user_deleted", user.username)
    db.delete(user)
    db.commit()
    forget_keys()
    flash("User and their API keys deleted.", "success")
    return redirect(url_for(".users"))


@bp.get("/roles")
@permission_required("users.manage")
def roles():
    return render_template("admin/roles.html", roles=get_db().scalars(select(Role)).all(), permissions=PERMISSIONS)


# --------------------------------------------------------------------------- API keys
KEY_TRANSITIONS = {"approve": ("pending", "active"), "reject": ("pending", "rejected"),
                   "revoke": ("active", "revoked"), "reactivate": ("revoked", "active")}


def review_key(db, key: ApiKey, action: str, note: str, reviewer_id: int | None) -> str | None:
    """Apply an approve/reject/revoke/reactivate decision; return an error message or ``None``."""
    source, target = KEY_TRANSITIONS[action]
    if key.status != source:
        return f"Only {source} keys can be {action}d."
    key.status = target
    key.review_note = note
    key.reviewed_by = reviewer_id
    key.reviewed_at = utcnow()
    if action in {"approve", "reject"} and key.user.email:
        send_mail(db, key.user.email, f"{cfg.get(db, 'site.name')}: API key '{key.name}' {target}",
                  f"Your API key request '{key.name}' ({key.prefix}…, {key.binding}) was "
                  f"{'approved' if target == 'active' else 'rejected'}."
                  + (f"\n\nNote from the administrator:\n{note}" if note else "") + "\n")
    audit(db, f"key_{action}", f"{key.prefix}… ({key.user.username})", note)
    return None


@bp.get("/keys")
@permission_required("keys.manage")
def keys():
    db = get_db()
    status = request.args.get("status", "pending")
    query = select(ApiKey).order_by(ApiKey.created_at.desc())
    if status in KEY_STATUSES:
        query = query.where(ApiKey.status == status)
    counts = dict(db.execute(select(ApiKey.status, func.count(ApiKey.id)).group_by(ApiKey.status)).all())
    return render_template("admin/keys.html", keys=db.scalars(query).all(), status=status, counts=counts,
                           statuses=KEY_STATUSES)


@bp.post("/keys/<int:key_id>")
@permission_required("keys.manage")
def key_review(key_id: int):
    db = get_db()
    key = db.get(ApiKey, key_id) or abort(404)
    action = request.form.get("action")
    note = request.form.get("note", "").strip()[:2000]
    if action in KEY_TRANSITIONS:
        error = review_key(db, key, action, note, current_user.id)
        if error:
            flash(error, "warning")
            return redirect(request.referrer or url_for(".keys"))
    elif action == "limit":
        if request.form.get("binding"):
            from .account import read_binding
            try:
                key.allowed_origin, key.app_id = read_binding(request.form)
            except ValueError as exc:
                flash(str(exc), "danger")
                return redirect(request.referrer or url_for(".keys"))
        raw = request.form.get("rate_limit", "").strip()
        key.rate_limit = int(raw) if raw.isdigit() else None
        days = request.form.get("expires_days", "").strip()
        if days.isdigit():
            key.expires_at = utcnow() + timedelta(days=int(days)) if int(days) else None
        audit(db, "key_limits", f"{key.prefix}…", f"rate={key.rate_limit} expires={key.expires_at} {key.binding}")
    elif action == "delete":
        audit(db, "key_deleted", f"{key.prefix}… ({key.user.username})")
        db.delete(key)
    else:
        abort(400)
    db.commit()
    forget_keys()
    flash("API key updated.", "success")
    return redirect(request.referrer or url_for(".keys"))


# --------------------------------------------------------------------------- logs
def _parse_time(value: str) -> float | None:
    try:
        return datetime.fromisoformat(value).replace(tzinfo=timezone.utc).timestamp() if value else None
    except ValueError:
        return None


def _log_query():
    args = request.args
    query = select(RequestLog)
    since, until = _parse_time(args.get("since", "")), _parse_time(args.get("until", ""))
    if since:
        query = query.where(RequestLog.ts >= since)
    if until:
        query = query.where(RequestLog.ts <= until)
    status = args.get("status", "")
    if status in {"2", "3", "4", "5"}:
        query = query.where(RequestLog.status >= int(status) * 100, RequestLog.status < int(status) * 100 + 100)
    elif status.isdigit():
        query = query.where(RequestLog.status == int(status))
    for field, column in (("path", RequestLog.path), ("ip", RequestLog.client_ip), ("product", RequestLog.product),
                          ("variable", RequestLog.variable)):
        if args.get(field):
            query = query.where(column.contains(args[field]))
    if args.get("access") in {"anonymous", "ui", "key"}:
        query = query.where(RequestLog.access == args["access"])
    if args.get("kind") in {"tile", "discovery", "docs", "other"}:
        query = query.where(RequestLog.kind == args["kind"])
    if args.get("slow", "").isdigit():
        query = query.where(RequestLog.duration_ms >= int(args["slow"]))
    if args.get("user"):
        ids = [u.id for u in get_db().scalars(select(User).where(User.username.contains(args["user"])))]
        query = query.where(RequestLog.user_id.in_(ids or [-1]))
    return query


@bp.get("/logs")
@permission_required("logs.view")
def logs():
    db = get_db()
    telemetry.flush(current_app._get_current_object())
    page = max(1, int(request.args.get("page", "1") or 1))
    query = _log_query()
    matching = query.subquery()
    summary = db.execute(select(func.count(matching.c.id), func.avg(matching.c.duration_ms),
                                func.max(matching.c.duration_ms), func.sum(matching.c.bytes_out))).one()
    total = int(summary[0] or 0)
    rows = db.scalars(query.order_by(RequestLog.ts.desc()).limit(PAGE_SIZE).offset((page - 1) * PAGE_SIZE)).all()
    users = {u.id: u.username for u in db.scalars(select(User))}
    return render_template("admin/logs.html", rows=rows, total=total, page=page, pages=max(1, -(-total // PAGE_SIZE)),
                           users=users, args=request.args, summary=summary)


@bp.get("/logs.csv")
@permission_required("logs.view")
def logs_csv():
    db = get_db()
    users = {u.id: u.username for u in db.scalars(select(User))}
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["utc", "method", "path", "query", "kind", "product", "variable", "status", "duration_ms",
                     "upstream_ms", "bytes", "client_ip", "access", "user", "key_id", "user_agent"])
    for row in db.scalars(_log_query().order_by(RequestLog.ts.desc()).limit(100_000)):
        writer.writerow([datetime.fromtimestamp(row.ts, timezone.utc).isoformat(), row.method, row.path, row.query,
                         row.kind, row.product, row.variable, row.status, row.duration_ms, row.upstream_ms, row.bytes_out,
                         row.client_ip, row.access, users.get(row.user_id, ""), row.key_id or "", row.user_agent])
    return Response(buffer.getvalue(), mimetype="text/csv",
                    headers={"Content-Disposition": "attachment; filename=datatiles-requests.csv"})


@bp.get("/audit")
@permission_required("logs.view")
def audit_log():
    db = get_db()
    query = select(AuditEvent).order_by(AuditEvent.created_at.desc())
    if request.args.get("action"):
        query = query.where(AuditEvent.action.contains(request.args["action"]))
    if request.args.get("who"):
        query = query.where(or_(AuditEvent.actor.contains(request.args["who"]), AuditEvent.target.contains(request.args["who"])))
    return render_template("admin/audit.html", events=db.scalars(query.limit(500)).all(), args=request.args)


@bp.get("/outbox")
@permission_required("logs.view")
def outbox():
    messages = get_db().scalars(select(OutboxMessage).order_by(OutboxMessage.created_at.desc()).limit(200)).all()
    return render_template("admin/outbox.html", messages=messages)


@bp.post("/outbox/<int:message_id>/retry")
@permission_required("settings.manage")
def outbox_retry(message_id: int):
    db = get_db()
    message = db.get(OutboxMessage, message_id) or abort(404)
    try:
        deliver_smtp(db, message.recipient, message.subject, message.body)
        message.status, message.error = "sent", ""
        flash("Message sent.", "success")
    except Exception as exc:  # noqa: BLE001 - report any SMTP failure to the administrator
        message.status, message.error = "failed", str(exc)[:2000]
        flash(f"Delivery failed: {exc}", "danger")
    db.commit()
    return redirect(url_for(".outbox"))


# --------------------------------------------------------------------------- settings pages
def products_file() -> Path:
    return Path(current_app.config["CONFIG_DIR"]) / "netcdf-products.json"


def runtime_file() -> Path:
    return Path(current_app.config["CONFIG_DIR"]) / "runtime.json"


def _atomic_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile("w", dir=path.parent, suffix=".tmp", delete=False, encoding="utf-8") as handle:
        json.dump(value, handle, indent=2, sort_keys=True)
        handle.write("\n")
    os.chmod(handle.name, 0o644)
    os.replace(handle.name, path)


def validate_products(text: str) -> dict:
    try:
        value = json.loads(text or "{}")
    except json.JSONDecodeError as exc:
        raise ValueError(f"allowlist is not valid JSON: {exc}") from exc
    if not isinstance(value, dict):
        raise ValueError("allowlist must be a JSON object keyed by product")
    normalised = {}
    for product, definition in sorted(value.items()):
        if not cfg.TOKEN.fullmatch(product):
            raise ValueError(f"invalid product name {product!r}")
        variables = definition.get("variables") if isinstance(definition, dict) else definition
        if not isinstance(variables, list) or not variables or not all(isinstance(v, str) and cfg.TOKEN.fullmatch(v) for v in variables):
            raise ValueError(f"product {product!r} needs a non-empty list of valid variable names")
        if len(set(variables)) != len(variables):
            raise ValueError(f"product {product!r} lists a variable twice")
        normalised[product] = {"variables": variables}
    return normalised


def write_runtime(db) -> None:
    _atomic_json(runtime_file(), {"netcdf_root": cfg.get(db, "paths.netcdf_root")})


def _archive_overview(root: str, products: dict) -> list[dict]:
    rows = []
    for product in products:
        base = Path(root) / product
        try:
            domains = sorted(p.name for p in base.iterdir() if (p / "archive").is_dir())
        except OSError:
            domains = []
        rows.append({"product": product, "variables": len(products[product]["variables"]), "domains": domains,
                     "exists": base.is_dir()})
    return rows


@bp.route("/settings/<page>", methods=["GET", "POST"])
@permission_required("settings.manage")
def settings_page(page: str):
    if page not in cfg.PAGES:
        abort(404)
    db = get_db()
    products_text = ""
    if request.method == "POST":
        try:
            changed = []
            for sections in cfg.page_sections(page).values():
                for item in sections:
                    if item.kind == "secret" and not request.form.get(item.key):
                        continue
                    raw = request.form.get(item.key, "0" if item.kind == "bool" else "")
                    if cfg.get(db, item.key) != cfg.validate(item.key, raw):
                        changed.append(item.key)
                    cfg.put(db, item.key, raw)
            if page == "appearance":
                logo = request.files.get("logo")
                if logo and logo.filename:
                    save_logo(logo)
                    changed.append("logo")
                elif request.form.get("logo_remove") == "1" and logo_path().exists():
                    logo_path().unlink()
                    changed.append("logo")
            if page == "paths":
                root = cfg.get(db, "paths.netcdf_root")
                if not Path(root).is_dir():
                    raise ValueError(f"{root} is not a readable directory inside the portal container")
                products_text = request.form.get("products", "")
                products = validate_products(products_text)
                _atomic_json(products_file(), products)
                write_runtime(db)
                changed.append("products")
            audit(db, "settings_changed", page, ", ".join(changed))
            db.commit()
            flash("Settings saved." if changed else "Nothing changed.", "success")
            return redirect(url_for(".settings_page", page=page))
        except ValueError as exc:
            db.rollback()
            flash(str(exc), "danger")
    values = cfg.all_values(db)
    context = {}
    if page == "paths":
        try:
            current = products_file().read_text(encoding="utf-8") if products_file().exists() else "{}"
            products = validate_products(current)
        except (OSError, ValueError) as exc:
            current, products = "{}", {}
            flash(f"The current allowlist could not be read: {exc}", "warning")
        context = {"products": products_text or json.dumps(products, indent=2), "products_path": str(products_file()),
                   "runtime_path": str(runtime_file()), "overview": _archive_overview(values["paths.netcdf_root"], products),
                   "upstream": current_app.config["UPSTREAM_URL"], "state_dir": current_app.config["STATE_DIR"],
                   "database": current_app.config["DATABASE_URL"].split("///")[-1]}
    return render_template("admin/settings.html", page=page, title=cfg.PAGES[page], sections=cfg.page_sections(page),
                           values=values, logo=logo_path().exists(), **context)


@bp.post("/settings/email/test")
@permission_required("settings.manage")
def email_test():
    db = get_db()
    target = request.form.get("to", "").strip() or (current_user.email or "")
    if not EMAIL.fullmatch(target):
        flash("Enter a valid recipient.", "danger")
    else:
        try:
            deliver_smtp(db, target, f"{cfg.get(db, 'site.name')}: SMTP test", "SMTP delivery works.\n")
            flash(f"Test message sent to {target}.", "success")
        except Exception as exc:  # noqa: BLE001
            flash(f"SMTP test failed: {exc}", "danger")
    return redirect(url_for(".settings_page", page="email"))

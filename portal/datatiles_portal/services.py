"""Shared services: audit trail, e-mail outbox, API-key secrets, client addresses, and branding."""
from __future__ import annotations

import hashlib
import io
import logging
import os
import re
import secrets
import smtplib
from email.message import EmailMessage
from functools import wraps
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit

from cryptography.fernet import Fernet, InvalidToken
from flask import abort, current_app, g, request, session
from flask_login import current_user
from PIL import Image, UnidentifiedImageError

from . import settings as cfg
from .models import AuditEvent, OutboxMessage

LOG = logging.getLogger(__name__)
KEY_PREFIX = "dtk_"


# --------------------------------------------------------------------------- access control
def permission_required(permission: str):
    def decorator(view):
        @wraps(view)
        def wrapped(*args, **kwargs):
            if not current_user.is_authenticated:
                return current_app.login_manager.unauthorized()
            if not current_user.can(permission):
                abort(403)
            return view(*args, **kwargs)
        return wrapped
    return decorator


def client_ip(db=None) -> str:
    if db is not None and cfg.get_bool(db, "logs.trust_proxy"):
        forwarded = request.headers.get("X-Forwarded-For", "")
        if forwarded:
            return forwarded.split(",")[0].strip()[:64]
    return (request.remote_addr or "")[:64]


def safe_next(value: str | None) -> str | None:
    if value and value.startswith("/") and not value.startswith("//") and "\\" not in value:
        return value
    return None


# --------------------------------------------------------------------------- impersonation
IMPERSONATOR = "impersonator"


def impersonator() -> dict | None:
    """``{"id", "username"}`` of the administrator acting as the signed-in user, or ``None``."""
    try:
        value = session.get(IMPERSONATOR)
    except RuntimeError:  # outside a request
        return None
    return value if isinstance(value, dict) and current_user and current_user.is_authenticated else None


# --------------------------------------------------------------------------- audit
def audit(db, action: str, target: str = "", detail: str = "") -> None:
    """Record an event; during impersonation the actor reads ``<administrator> as <user>``.

    ``actor_id`` is always the real person: the impersonating administrator when there is one.
    """
    actor = current_user if current_user and current_user.is_authenticated else None
    name = actor.username if actor else g.get("audit_actor", "")
    actor_id = actor.id if actor else None
    real = impersonator()
    if real:
        name, actor_id = f"{real['username']} as {name}", real["id"]
    db.add(AuditEvent(actor_id=actor_id, actor=name[:320], action=action, target=target[:320], detail=detail[:4000],
                      client_ip=client_ip(db)))


# --------------------------------------------------------------------------- API keys
HOST = re.compile(r"^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$")
APP_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{2,254}$")


def normalise_origin(value: str) -> str:
    """Return ``scheme://host[:port]`` for a fully qualified host name or origin URL.

    A bare host name means HTTPS. Paths, queries, credentials, and IP literals
    other than ``localhost`` are rejected, because browsers send only the origin.
    """
    raw = value.strip()
    if "://" not in raw:
        raw = "https://" + raw
    parsed = urlsplit(raw)
    host = (parsed.hostname or "").lower()
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError("The origin has an invalid port.") from exc
    if parsed.scheme not in {"http", "https"} or parsed.username or parsed.password \
            or parsed.path not in {"", "/"} or parsed.query or parsed.fragment:
        raise ValueError("Give a host name such as meteo.example.org or an origin such as https://meteo.example.org.")
    if not HOST.fullmatch(host) or (host != "localhost" and ("." not in host or host.replace(".", "").isdigit())):
        raise ValueError("The origin must use a fully qualified domain name.")
    default = {"http": 80, "https": 443}[parsed.scheme]
    return f"{parsed.scheme}://{host}" + (f":{port}" if port and port != default else "")


def check_app_id(value: str) -> str:
    value = value.strip()
    if not APP_ID.fullmatch(value):
        raise ValueError("The application ID must be 3-255 letters, digits, '.', '_', ':' or '-', "
                         "for example it.uniparthenope.meteo.")
    return value


def request_origin() -> str | None:
    """Origin of the page that sent the request: ``Origin``, else the origin of ``Referer``."""
    origin = request.headers.get("Origin", "").strip()
    if origin and origin != "null":
        return origin.lower().rstrip("/")
    referer = request.headers.get("Referer", "").strip()
    if referer:
        parts = urlsplit(referer)
        if parts.scheme in {"http", "https"} and parts.hostname:
            default = {"http": 80, "https": 443}[parts.scheme]
            try:
                port = parts.port
            except ValueError:
                return None
            return f"{parts.scheme}://{parts.hostname.lower()}" + (f":{port}" if port and port != default else "")
    return None


def new_api_key() -> tuple[str, str, str]:
    """Return ``(secret, prefix, sha256)``.

    Gateway look-ups use only the digest; the secret itself is kept encrypted
    (:func:`seal_secret`) so that holders of ``keys.reveal`` can read it again.
    """
    secret = KEY_PREFIX + secrets.token_urlsafe(32)
    return secret, secret[:12], key_digest(secret)


def key_digest(secret: str) -> str:
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()


def load_key_encryption_key(state_dir: Path, configured: str = "") -> bytes:
    """Return the Fernet key that encrypts stored API-key secrets.

    ``PORTAL_KEY_ENCRYPTION_KEY`` wins; otherwise ``<state>/key-encryption-key``
    is created once with mode ``0600``. Losing it makes stored secrets unreadable
    (keys keep authenticating, because look-ups use the SHA-256 digest).
    """
    if configured:
        value = configured.strip().encode("ascii")
    else:
        path = state_dir / "key-encryption-key"
        if not path.exists():
            state_dir.mkdir(parents=True, exist_ok=True)
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as handle:
                handle.write(Fernet.generate_key() + b"\n")
        value = path.read_bytes().strip()
    try:
        Fernet(value)
    except (ValueError, TypeError) as exc:
        raise RuntimeError("the API-key encryption key must be 32 url-safe base64-encoded bytes "
                           "(cryptography.fernet.Fernet.generate_key())") from exc
    return value


def seal_secret(secret: str) -> str:
    return Fernet(current_app.config["KEY_ENCRYPTION_KEY"]).encrypt(secret.encode("utf-8")).decode("ascii")


def open_secret(token: str | None) -> str | None:
    """Decrypt a stored secret; ``None`` when absent or sealed with another key."""
    if not token:
        return None
    try:
        return Fernet(current_app.config["KEY_ENCRYPTION_KEY"]).decrypt(token.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError):
        return None


# --------------------------------------------------------------------------- e-mail
def send_mail(db, recipient: str, subject: str, body: str) -> OutboxMessage:
    """Record the message in the outbox and deliver it when SMTP is enabled.

    Delivery failures never raise: administrators can read undelivered messages
    in the outbox and forward them by other means.
    """
    message = OutboxMessage(recipient=recipient, subject=subject[:256], body=body, status="queued")
    db.add(message)
    if not cfg.get_bool(db, "smtp.enabled"):
        message.status = "held"
        message.error = "SMTP is disabled"
        return message
    try:
        deliver_smtp(db, recipient, subject, body)
        message.status = "sent"
    except (OSError, smtplib.SMTPException) as exc:
        message.status = "failed"
        message.error = str(exc)[:2000]
        LOG.warning("SMTP delivery to %s failed: %s", recipient, exc)
    return message


def deliver_smtp(db, recipient: str, subject: str, body: str) -> None:
    security = cfg.get(db, "smtp.security")
    host, port = cfg.get(db, "smtp.host"), cfg.get_int(db, "smtp.port")
    email = EmailMessage()
    email["To"] = recipient
    email["From"] = f'{cfg.get(db, "smtp.from_name")} <{cfg.get(db, "smtp.from_address")}>'
    email["Subject"] = subject
    email.set_content(body)
    connection = smtplib.SMTP_SSL if security == "ssl" else smtplib.SMTP
    with connection(host, port, timeout=20) as smtp:
        if security == "starttls":
            smtp.starttls()
        username = cfg.get(db, "smtp.username")
        if username:
            smtp.login(username, cfg.get(db, "smtp.password"))
        smtp.send_message(email)


# --------------------------------------------------------------------------- branding
MAX_LOGO_BYTES = 2 * 1024 * 1024
FONTS = {
    "roboto": "Roboto, 'Open Sans', 'Helvetica Neue', Arial, sans-serif",
    "system": "system-ui, -apple-system, 'Segoe UI', sans-serif",
    "serif": "Georgia, 'Times New Roman', serif",
    "monospace": "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
}


def logo_path() -> Path:
    return Path(current_app.config["STATE_DIR"]) / "branding" / "logo.png"


def save_logo(upload) -> None:
    payload = upload.read(MAX_LOGO_BYTES + 1)
    if not payload or len(payload) > MAX_LOGO_BYTES:
        raise ValueError("logo must be a non-empty PNG, JPEG, WebP, or GIF image no larger than 2 MiB")
    try:
        with Image.open(io.BytesIO(payload)) as image:
            image.verify()
        with Image.open(io.BytesIO(payload)) as image:
            if image.format not in {"PNG", "JPEG", "WEBP", "GIF"}:
                raise ValueError("logo must be PNG, JPEG, WebP, or GIF")
            width, height = image.size
            if width < 16 or height < 16 or width * height > 4_000_000:
                raise ValueError("logo must be at least 16 × 16 pixels and at most 4 megapixels")
            normalized = image.convert("RGBA")
            normalized.thumbnail((1024, 1024))
            target = logo_path()
            target.parent.mkdir(parents=True, exist_ok=True)
            with NamedTemporaryFile(dir=target.parent, suffix=".png", delete=False) as temporary:
                normalized.save(temporary, format="PNG", optimize=True)
            os.replace(temporary.name, target)
    except (UnidentifiedImageError, OSError) as exc:
        raise ValueError("logo is not a valid image") from exc


def rgb(value: str) -> str:
    return ", ".join(str(int(value[i:i + 2], 16)) for i in (1, 3, 5))


def theme(values: dict[str, str]) -> dict[str, str]:
    out = {key.removeprefix("theme."): value for key, value in values.items() if key.startswith("theme.")}
    for key in [k for k, v in out.items() if v.startswith("#")]:
        out[f"{key}_rgb"] = rgb(out[key])
    out["font_stack"] = FONTS.get(out.get("font", "roboto"), FONTS["system"])
    return out

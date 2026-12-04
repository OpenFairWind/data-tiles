"""Administrator command line: ``flask --app 'datatiles_portal:create_app()' portal …``.

The commands use the same validation, audit trail, and e-mail outbox as the web
interface. They run inside a synthetic request whose base URL is the configured
``site.public_base_url``, so links written to e-mails match those of the web UI.
Output goes through :mod:`logging`; a new key secret is logged once and never stored.
"""
from __future__ import annotations

import logging
import sys

import click
from flask import current_app, g
from flask.cli import AppGroup
from sqlalchemy import select

from . import settings as cfg
from .db import get_db
from .models import ApiKey, Role, User

LOG = logging.getLogger("datatiles_portal.cli")
portal = AppGroup("portal", help="Administer DataTiles Portal users, API keys, and settings.")


def _output() -> None:
    """Send command output to the current standard output (re-bound for every command)."""
    if not LOG.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(message)s"))
        LOG.addHandler(handler)
        LOG.setLevel(logging.INFO)
        LOG.propagate = False
    LOG.handlers[0].setStream(sys.stdout)


class _Context:
    """A request context whose host is the configured public base URL (for e-mailed links).

    Audit events written inside it name ``cli`` as their actor.
    """

    def __init__(self, inner):
        self.inner = inner

    def __enter__(self):
        self.inner.__enter__()
        g.audit_actor = "cli"
        return self

    def __exit__(self, *exc):
        return self.inner.__exit__(*exc)


def _context():
    from .db import new_session

    db = new_session(current_app)
    try:
        base = cfg.get(db, "site.public_base_url") or "http://localhost/"
    finally:
        db.close()
    return _Context(current_app.test_request_context("/", base_url=base, environ_base={"REMOTE_ADDR": "cli"}))


def _fail(message: str) -> None:
    raise click.ClickException(message)


@portal.command("user-create")
@click.argument("email")
@click.option("--admin", is_flag=True, help="Grant the administrator role instead of the user role.")
@click.option("--invite/--no-invite", default=True, show_default=True,
              help="E-mail a link with which the user confirms the address and chooses a password.")
def user_create(email: str, admin: bool, invite: bool) -> None:
    """Create an account whose user name is EMAIL."""
    from .auth import EMAIL, account_link
    from .services import audit, send_mail

    _output()
    email = email.strip().lower()
    if not EMAIL.fullmatch(email):
        _fail(f"{email!r} is not an e-mail address")
    with _context():
        db = get_db()
        if db.scalar(select(User).where((User.username == email) | (User.email == email))):
            _fail(f"a user named {email} already exists")
        role = db.scalar(select(Role).where(Role.name == ("administrator" if admin else "user")))
        user = User(username=email, email=email, email_verified=False, active=True)
        user.roles.append(role)
        db.add(user)
        db.flush()
        audit(db, "user_created", user.username, "command line")
        if invite:
            send_mail(db, email, f"{cfg.get(db, 'site.name')}: your account",
                      f"An administrator created an account for you.\n\nOpen this link to confirm your address "
                      f"and choose a password:\n\n{account_link(user, 'verify')}\n")
        db.commit()
        LOG.info("Created %s with role %s%s.", email, role.name,
                 "; an invitation link was placed in the mail outbox" if invite else "")


@portal.command("key-request")
@click.argument("email")
@click.option("--name", required=True, help="Short name of the key.")
@click.option("--reason", required=True, help="Motivation, as a user would write it.")
@click.option("--origin", help="Website origin or fully qualified domain name allowed to use the key.")
@click.option("--app-id", help="Mobile application ID sent in X-App-Id.")
def key_request(email: str, name: str, reason: str, origin: str | None, app_id: str | None) -> None:
    """Request an API key on behalf of the user EMAIL; the secret is shown once."""
    from .account import issue_key
    from .services import check_app_id, normalise_origin

    _output()
    if bool(origin) == bool(app_id):
        _fail("give exactly one of --origin or --app-id")
    try:
        bound_origin = normalise_origin(origin) if origin else None
        bound_app = check_app_id(app_id) if app_id else None
    except ValueError as exc:
        _fail(str(exc))
    with _context():
        db = get_db()
        user = db.scalar(select(User).where(User.username == email.strip().lower()))
        if user is None:
            _fail(f"no user named {email}")
        minimum = cfg.get_int(db, "api.keys.min_reason")
        if len(reason.strip()) < minimum:
            _fail(f"the motivation must contain at least {minimum} characters")
        key, secret = issue_key(db, user, name.strip()[:128], reason.strip(), bound_origin, bound_app)
        db.commit()
        LOG.info("Key %s… (%s) for %s, bound to %s, status %s.", key.prefix, key.name, user.username,
                 key.binding, key.status)
        LOG.info("Secret (shown only now): %s", secret)


@portal.command("key-review")
@click.argument("prefix")
@click.argument("action", type=click.Choice(["approve", "reject", "revoke", "reactivate"]))
@click.option("--note", default="", help="Note sent to the user.")
def key_review(prefix: str, action: str, note: str) -> None:
    """Approve, reject, revoke, or reactivate the key whose prefix is PREFIX."""
    from .admin import review_key
    from .gateway import forget_keys

    _output()
    with _context():
        db = get_db()
        keys = db.scalars(select(ApiKey).where(ApiKey.prefix == prefix.rstrip("…").strip())).all()
        if len(keys) != 1:
            _fail(f"{len(keys)} keys have the prefix {prefix}")
        error = review_key(db, keys[0], action, note.strip()[:2000], None)
        if error:
            _fail(error)
        db.commit()
        forget_keys()
        LOG.info("Key %s… of %s is now %s.", keys[0].prefix, keys[0].user.username, keys[0].status)


@portal.command("keys")
def keys_list() -> None:
    """List API keys with owner, status, and binding."""
    _output()
    with _context():
        for key in get_db().scalars(select(ApiKey).order_by(ApiKey.id)):
            LOG.info("%s…  %-9s  %-40s  %s  (%s)", key.prefix, key.status, key.user.username, key.binding, key.name)


@portal.command("settings-get")
@click.argument("keys", nargs=-1)
def settings_get(keys: tuple[str, ...]) -> None:
    """Show settings (all, or only KEYS). Secrets are masked."""
    _output()
    with _context():
        values = cfg.all_values(get_db())
        for item in cfg.SETTINGS:
            if keys and item.key not in keys:
                continue
            shown = "********" if item.kind == "secret" and values[item.key] else values[item.key]
            LOG.info("%s = %s", item.key, shown)


@portal.command("settings-set")
@click.argument("key")
@click.argument("value")
def settings_set(key: str, value: str) -> None:
    """Validate and store one setting."""
    from .services import audit

    _output()
    if key not in cfg.BY_KEY:
        _fail(f"unknown setting {key}")
    if key == "paths.netcdf_root":
        _fail("change the archive root on the Settings ▸ Paths page, which also rewrites runtime.json")
    with _context():
        db = get_db()
        try:
            stored = cfg.put(db, key, value)
        except ValueError as exc:
            _fail(str(exc))
        audit(db, "settings_changed", key, "command line")
        db.commit()
        LOG.info("%s = %s", key, "********" if cfg.BY_KEY[key].kind == "secret" else stored)

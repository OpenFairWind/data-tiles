"""Engine, per-request sessions, and first-start bootstrap of roles and the admin account."""
from __future__ import annotations

import json
import logging
import os
import secrets
import shutil
from pathlib import Path

from flask import current_app, g
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import sessionmaker
from werkzeug.security import generate_password_hash

from .models import Base, Role, User

LOG = logging.getLogger(__name__)

#: Seeded roles; administrators may add further roles (``roles.manage``).
DEFAULT_ROLES = {
    "administrator": ("Full administrative rights", "*"),
    "user": ("Registered user: may request and test own API keys", "keys.own"),
}


def init_engine(app) -> None:
    url = app.config["DATABASE_URL"]
    engine = create_engine(url, future=True, pool_pre_ping=True,
                           connect_args={"check_same_thread": False, "timeout": 30} if url.startswith("sqlite") else {})
    if url.startswith("sqlite"):
        @event.listens_for(engine, "connect")
        def _sqlite_pragmas(connection, _record):  # pragma: no cover - exercised implicitly
            cursor = connection.cursor()
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA synchronous=NORMAL")
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()
    Base.metadata.create_all(engine)
    _add_missing_columns(engine)
    app.extensions["portal_engine"] = engine
    app.extensions["portal_sessionmaker"] = sessionmaker(engine, expire_on_commit=False, future=True)

    @app.teardown_appcontext
    def _close(_exc):
        session = g.pop("portal_db", None)
        if session is not None:
            session.close()


#: Columns added after 0.1.0 databases were created: ``create_all`` does not alter tables.
ADDED_COLUMNS = {
    "api_keys": {"allowed_origin": "VARCHAR(255)", "app_id": "VARCHAR(255)", "secret_encrypted": "TEXT"},
}


def _add_missing_columns(engine) -> None:
    with engine.begin() as connection:
        for table, columns in ADDED_COLUMNS.items():
            present = {row[1] for row in connection.exec_driver_sql(f"PRAGMA table_info({table})")} \
                if engine.dialect.name == "sqlite" else set(columns)
            for name, ddl in columns.items():
                if name not in present:
                    connection.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}")
                    LOG.info("Added column %s.%s", table, name)


def new_session(app=None):
    return (app or current_app).extensions["portal_sessionmaker"]()


def get_db():
    if "portal_db" not in g:
        g.portal_db = new_session()
    return g.portal_db


def bootstrap(app) -> None:
    """Create default roles and, on an empty user table, the ``admin`` account."""
    db = new_session(app)
    try:
        roles = {role.name: role for role in db.scalars(select(Role))}
        for name, (description, permissions) in DEFAULT_ROLES.items():
            if name not in roles:
                roles[name] = Role(name=name, description=description, permissions=permissions)
                db.add(roles[name])
        db.flush()
        if db.scalar(select(User.id).limit(1)) is None:
            password = app.config.get("ADMIN_PASSWORD") or ""
            generated = not password
            if generated:
                password = secrets.token_urlsafe(18)
            admin = User(username="admin", email=None, email_verified=True, active=True, display_name="Administrator",
                         password_hash=generate_password_hash(password))
            admin.roles.append(roles["administrator"])
            db.add(admin)
            if generated:
                target = Path(app.config["STATE_DIR"]) / "admin-password.txt"
                target.parent.mkdir(parents=True, exist_ok=True)
                fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "w", encoding="utf-8") as handle:
                    handle.write(password + "\n")
                LOG.warning("Created user 'admin'; its initial password was written to %s. Change it after first sign-in.",
                            target)
        db.commit()
    finally:
        db.close()


def seed_configuration(app) -> None:
    """Create the tile-server files the portal manages, without overwriting existing ones.

    ``netcdf-products.json`` is copied from ``SEED_DIR`` when present there, else
    created empty; ``runtime.json`` records the stored archive root.
    """
    from . import settings as cfg

    config = Path(app.config["CONFIG_DIR"])
    try:
        config.mkdir(parents=True, exist_ok=True)
        products = config / "netcdf-products.json"
        seed = Path(app.config["SEED_DIR"]) / "netcdf-products.json" if app.config.get("SEED_DIR") else None
        if not products.exists():
            if seed is not None and seed.is_file():
                shutil.copyfile(seed, products)
                LOG.info("Seeded %s from %s", products, seed)
            else:
                products.write_text("{}\n", encoding="utf-8")
            os.chmod(products, 0o644)
        runtime = config / "runtime.json"
        if not runtime.exists():
            db = new_session(app)
            try:
                root = cfg.get(db, "paths.netcdf_root")
            finally:
                db.close()
            runtime.write_text(json.dumps({"netcdf_root": root}) + "\n", encoding="utf-8")
            os.chmod(runtime, 0o644)
    except OSError as exc:
        LOG.warning("Cannot prepare tile-server configuration in %s: %s", config, exc)

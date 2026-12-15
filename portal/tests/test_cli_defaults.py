import sqlite3

import pytest
from conftest import ADMIN_PASSWORD, last_link, login

from datatiles_portal import create_app, settings as cfg
from datatiles_portal.db import new_session
from datatiles_portal.models import ApiKey, AuditEvent, User

TILE = "/api/netcdf/wrf5/d01/20261204Z1200/tiles/5/16/11"
REASON = "Weather maps on the Meteo@UniParthenope public website."


def cli(app, *args):
    result = app.test_cli_runner().invoke(args=["portal", *args])
    return result


def test_link_base_url_is_set_on_the_email_page_and_used_in_links(app, client):
    assert cfg.BY_KEY["site.public_base_url"].page == "email"
    login(client)
    response = client.get("/admin/settings/email")
    assert b"Base URL of links in e-mails" in response.data
    assert cfg.validate("site.public_base_url", "https://tiles.example.org/") == "https://tiles.example.org"
    with pytest.raises(ValueError):
        cfg.validate("site.public_base_url", "tiles.example.org")
    result = cli(app, "settings-set", "site.public_base_url", "https://tiles.example.org")
    assert result.exit_code == 0, result.output
    client.post("/logout")
    assert client.post("/register", data={"email": "ada@example.org"}).status_code == 200
    link, _ = last_link(app)
    assert link.startswith("https://tiles.example.org/account/password/")


def test_command_line_user_key_and_review(app):
    assert cli(app, "settings-set", "site.public_base_url", "https://tiles.example.org").exit_code == 0
    result = cli(app, "user-create", "Meteo@Example.org")
    assert result.exit_code == 0, result.output
    link, message = last_link(app)
    assert message.recipient == "meteo@example.org" and link.startswith("https://tiles.example.org/account/password/")
    assert cli(app, "user-create", "meteo@example.org").exit_code != 0  # duplicate

    assert cli(app, "key-request", "meteo@example.org", "--name", "web", "--reason", REASON).exit_code != 0
    assert cli(app, "key-request", "meteo@example.org", "--name", "web", "--reason", "short",
               "--origin", "meteo.example.org").exit_code != 0
    result = cli(app, "key-request", "meteo@example.org", "--name", "web", "--reason", REASON,
                 "--origin", "meteo.example.org")
    assert result.exit_code == 0, result.output
    secret = result.output.split("Secret (shown only now): ")[1].split()[0]
    db = new_session(app)
    key = db.query(ApiKey).one()
    events = [(e.actor, e.action) for e in db.query(AuditEvent).order_by(AuditEvent.id)]
    user = db.query(User).filter_by(username="meteo@example.org").one()
    db.close()
    assert key.status == "pending" and key.allowed_origin == "https://meteo.example.org" and secret.startswith(key.prefix)
    assert [role.name for role in user.roles] == ["user"] and not user.email_verified
    assert ("cli", "user_created") in events and ("cli", "key_requested") in events

    client = app.test_client()
    origin = {"X-API-Key": secret, "Origin": "https://meteo.example.org"}
    assert client.get(TILE, headers=origin).status_code == 401  # pending
    result = cli(app, "key-review", key.prefix + "…", "approve", "--note", "Approved for the public website")
    assert result.exit_code == 0, result.output
    assert client.get(TILE, headers=origin).status_code == 200
    assert client.get(TILE, headers={"X-API-Key": secret, "Origin": "https://other.example.org"}).status_code == 403
    listing = cli(app, "keys")
    assert "active" in listing.output and "origin https://meteo.example.org" in listing.output
    assert cli(app, "key-review", key.prefix, "approve").exit_code != 0  # already active
    assert cli(app, "settings-set", "paths.netcdf_root", "/tmp").exit_code != 0
    masked = cli(app, "settings-get", "smtp.password", "site.public_base_url")
    assert "site.public_base_url = https://tiles.example.org" in masked.output


def test_map_browser_defaults(app, client):
    page = client.get("/").data
    assert b'data-default-product="wrf5"' in page and b'data-default-domain="d01"' in page
    assert b'data-default-variable="T2C"' in page and b'data-default-extent=""' in page
    assert cfg.validate("browser.default.extent", " -21.9968, 27.6444, 39.85, 58.1871 ") == "-21.9968,27.6444,39.85,58.1871"
    for bad in ("1,2,3", "10,0,5,1", "0,0,200,1", "a,b,c,d"):
        with pytest.raises(ValueError):
            cfg.validate("browser.default.extent", bad)
    with pytest.raises(ValueError):
        cfg.validate("browser.default.product", "../wrf5")
    assert cli(app, "settings-set", "--", "browser.default.extent", "-21.9968,27.6444,39.85,58.1871").exit_code == 0
    assert b'data-default-extent="-21.9968,27.6444,39.85,58.1871"' in client.get("/").data


def test_binding_columns_are_added_to_older_databases(tmp_path):
    database = tmp_path / "old.db"
    with sqlite3.connect(database) as connection:
        connection.execute("CREATE TABLE api_keys (id INTEGER PRIMARY KEY, user_id INTEGER, name VARCHAR(128), "
                           "reason TEXT, prefix VARCHAR(16), key_hash VARCHAR(64), status VARCHAR(16), "
                           "review_note TEXT, reviewed_by INTEGER, reviewed_at DATETIME, rate_limit INTEGER, "
                           "expires_at DATETIME, created_at DATETIME, last_used_at DATETIME, request_count INTEGER)")
    create_app({"TESTING": True, "SECRET_KEY": "x", "STATE_DIR": str(tmp_path / "state"),
                "CONFIG_DIR": str(tmp_path / "config"), "DATABASE_URL": f"sqlite:///{database}",
                "ADMIN_PASSWORD": ADMIN_PASSWORD})
    with sqlite3.connect(database) as connection:
        columns = {row[1] for row in connection.execute("PRAGMA table_info(api_keys)")}
    assert {"allowed_origin", "app_id", "secret_encrypted"} <= columns

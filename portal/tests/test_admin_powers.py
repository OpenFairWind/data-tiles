"""Administrator powers: role CRUD, API-key CRUD, complete-key reveal, and impersonation."""
import os
import stat

import pytest
from cryptography.fernet import Fernet

from conftest import ADMIN_PASSWORD, login, register_user
from datatiles_portal import create_app
from datatiles_portal.db import new_session
from datatiles_portal.models import ApiKey, AuditEvent, Role, User
from test_gateway_keys import REASON, TILE, request_key


def _db_get(app, model, **filters):
    db = new_session(app)
    try:
        return db.query(model).filter_by(**filters).one_or_none()
    finally:
        db.close()


def _audit(app, action):
    db = new_session(app)
    try:
        return db.query(AuditEvent).filter_by(action=action).order_by(AuditEvent.id).all()
    finally:
        db.close()


def _make_user(app, client, email, roles=("user",), password="correct horse battery"):
    """Create an active, verified user through the administration form (as admin)."""
    db = new_session(app)
    ids = [str(r.id) for r in db.query(Role).filter(Role.name.in_(roles))]
    db.close()
    response = client.post("/admin/users/new", data={"username": email, "active": "1", "email_verified": "1",
                                                     "roles": ids, "password": password})
    assert response.status_code == 302
    return _db_get(app, User, username=email)


# --------------------------------------------------------------------------- roles
def test_role_crud_and_builtin_protection(app, client):
    login(client)
    assert client.post("/admin/roles/new", data={"name": "Bad Name!", "permissions": ["logs.view"]}).status_code == 200
    assert _db_get(app, Role, name="bad name!") is None
    response = client.post("/admin/roles/new", data={"name": "auditor", "description": "Reads logs",
                                                      "permissions": ["logs.view", "not.a.permission"]})
    assert response.status_code == 302
    role = _db_get(app, Role, name="auditor")
    assert role.permission_set() == {"logs.view"} and role.description == "Reads logs"
    assert client.post("/admin/roles/new", data={"name": "auditor"}).status_code == 200  # duplicate

    client.post(f"/admin/roles/{role.id}", data={"name": "log-reader", "permissions": ["logs.view", "keys.manage"]})
    role = _db_get(app, Role, id=role.id)
    assert role.name == "log-reader" and role.permission_set() == {"logs.view", "keys.manage"}
    page = client.get("/admin/roles").data
    assert b"log-reader" in page and b"keys.reveal" in page and b"users.impersonate" in page

    reader = _make_user(app, client, "reader@example.org", roles=("log-reader",))
    assert [r.name for r in reader.roles] == ["log-reader"]
    assert client.post(f"/admin/roles/{role.id}/delete").status_code == 302
    assert _db_get(app, Role, id=role.id) is None
    assert _db_get(app, User, username="reader@example.org").roles == []

    admin_role, user_role = _db_get(app, Role, name="administrator"), _db_get(app, Role, name="user")
    client.post(f"/admin/roles/{admin_role.id}", data={"name": "root", "permissions": ["logs.view"]})
    assert _db_get(app, Role, id=admin_role.id).name == "administrator"
    assert _db_get(app, Role, id=admin_role.id).permission_set() == {"*"}
    client.post(f"/admin/roles/{user_role.id}/delete")
    assert _db_get(app, Role, id=user_role.id) is not None
    assert {e.target for e in _audit(app, "role_created")} == {"auditor"}
    assert len(_audit(app, "role_deleted")) == 1


def test_role_managers_grant_only_what_they_hold(app, client):
    login(client)
    client.post("/admin/roles/new", data={"name": "role-admin", "permissions": ["roles.manage", "users.manage"]})
    _make_user(app, client, "ra@example.org", roles=("role-admin",))
    client.post("/logout")
    login(client, "ra@example.org", "correct horse battery")
    assert client.get("/admin/roles").status_code == 200
    assert client.post("/admin/roles/new", data={"name": "sneaky", "permissions": ["*"]}).status_code == 200
    assert _db_get(app, Role, name="sneaky") is None
    assert client.post("/admin/roles/new", data={"name": "helper", "permissions": ["users.manage"]}).status_code == 302
    # A role manager may not assign the administrator role, nor strip their own permission.
    target = _db_get(app, User, username="ra@example.org")
    admin_role = _db_get(app, Role, name="administrator")
    client.post(f"/admin/users/{target.id}", data={"username": target.username, "active": "1", "email_verified": "1",
                                                    "roles": [str(admin_role.id)]})
    assert not _db_get(app, User, id=target.id).is_admin
    own = _db_get(app, Role, name="role-admin")
    client.post(f"/admin/roles/{own.id}", data={"name": "role-admin", "permissions": ["users.manage"]})
    assert "roles.manage" in _db_get(app, Role, id=own.id).permission_set()
    client.post(f"/admin/roles/{own.id}/delete")
    assert _db_get(app, Role, id=own.id) is not None
    assert client.get("/admin/keys").status_code == 403


# --------------------------------------------------------------------------- API keys
def test_admin_creates_edits_and_deletes_keys_for_a_user(app, client):
    login(client)
    ada = _make_user(app, client, "ada@example.org")
    response = client.post(f"/admin/users/{ada.id}/keys", data={"name": "station feed", "binding": "none",
                                                               "rate_limit": "30", "expires_days": "10"})
    assert response.status_code == 302
    key = _db_get(app, ApiKey, name="station feed")
    assert key.status == "active" and key.binding == "unbound" and key.rate_limit == 30 and key.expires_at
    assert key.user_id == ada.id and key.secret_encrypted and key.reviewed_by is not None
    secret = client.post(f"/admin/keys/{key.id}/secret").json["secret"]
    client.post("/logout")
    assert client.get(TILE, headers={"X-API-Key": secret}).status_code == 200  # unbound: any client

    login(client)
    assert client.post(f"/admin/users/{ada.id}/keys", data={"name": "x", "binding": "origin",
                                                           "binding_value": "not a host"}).status_code == 302
    assert _db_get(app, ApiKey, name="x") is None
    client.post(f"/admin/keys/{key.id}", data={"action": "save", "name": "renamed", "reason": "Edited motivation",
                                               "binding": "app", "binding_value": "org.example.app"})
    key = _db_get(app, ApiKey, id=key.id)
    assert (key.name, key.reason, key.app_id) == ("renamed", "Edited motivation", "org.example.app")
    client.post(f"/admin/keys/{key.id}", data={"action": "save", "binding": "none"})
    assert _db_get(app, ApiKey, id=key.id).binding == "unbound"
    assert b"renamed" in client.get(f"/admin/users/{ada.id}").data
    client.post(f"/admin/keys/{key.id}", data={"action": "delete"})
    assert _db_get(app, ApiKey, id=key.id) is None
    assert [len(_audit(app, a)) for a in ("key_created", "key_updated", "key_deleted")] == [1, 2, 1]


def test_admin_reveals_and_copies_complete_keys(app, client):
    register_user(app, client)
    secret = request_key(client)
    key = _db_get(app, ApiKey, prefix=secret[:12])
    assert key.secret_encrypted and secret not in key.secret_encrypted
    assert client.post(f"/admin/keys/{key.id}/secret").status_code == 403  # owners have no keys.reveal
    client.post("/logout")
    assert client.post(f"/admin/keys/{key.id}/secret").status_code == 302  # to sign-in

    login(client)
    page = client.get("/admin/keys").data
    assert b'data-dt-key-action="toggle"' in page and b'data-dt-key-action="copy"' in page
    assert secret.encode() not in page and b"admin-keys.js" in page
    assert client.get(f"/admin/keys/{key.id}/secret").status_code == 405
    response = client.post(f"/admin/keys/{key.id}/secret", data={"purpose": "copy"})
    assert response.status_code == 200 and response.json["secret"] == secret
    assert response.headers["Cache-Control"] == "no-store"
    events = _audit(app, "key_revealed")
    assert len(events) == 1 and events[0].actor == "admin" and events[0].detail == "copy"

    db = new_session(app)
    legacy = db.get(ApiKey, key.id)
    legacy.secret_encrypted = None
    db.commit()
    db.close()
    response = client.post(f"/admin/keys/{key.id}/secret")
    assert response.status_code == 404 and response.json["error"] == "not_recoverable"
    assert b"(not recoverable)" in client.get("/admin/keys?status=all").data


def test_secrets_sealed_with_another_key_are_not_recoverable(app, client, tmp_path):
    register_user(app, client)
    secret = request_key(client)
    key = _db_get(app, ApiKey, prefix=secret[:12])
    other = create_app({"TESTING": True, "WTF_CSRF_ENABLED": False, "SECRET_KEY": "test-secret",
                        "STATE_DIR": app.config["STATE_DIR"], "CONFIG_DIR": app.config["CONFIG_DIR"],
                        "DATABASE_URL": app.config["DATABASE_URL"], "ADMIN_PASSWORD": ADMIN_PASSWORD,
                        "KEY_ENCRYPTION_KEY": Fernet.generate_key().decode()})
    other_client = other.test_client()
    login(other_client)
    assert other_client.post(f"/admin/keys/{key.id}/secret").status_code == 404


def test_key_encryption_key_file_and_validation(tmp_path):
    create_app({"TESTING": True, "SECRET_KEY": "x", "STATE_DIR": str(tmp_path / "s"),
                "DATABASE_URL": f"sqlite:///{tmp_path / 'p.db'}", "CONFIG_DIR": str(tmp_path / "c")})
    path = tmp_path / "s" / "key-encryption-key"
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
    Fernet(path.read_bytes().strip())
    with pytest.raises(RuntimeError):
        create_app({"TESTING": True, "SECRET_KEY": "x", "STATE_DIR": str(tmp_path / "s"),
                    "DATABASE_URL": f"sqlite:///{tmp_path / 'p.db'}", "CONFIG_DIR": str(tmp_path / "c"),
                    "KEY_ENCRYPTION_KEY": "too-short"})


# --------------------------------------------------------------------------- impersonation
def test_admin_impersonates_a_user_and_returns(app, client):
    register_user(app, client)
    request_key(client)
    client.post("/logout")
    ada = _db_get(app, User, username="ada@example.org")
    login(client)
    assert b"Act as" in client.get(f"/admin/users/{ada.id}").data

    response = client.post(f"/admin/users/{ada.id}/impersonate")
    assert response.status_code == 302
    page = client.get("/account/keys")
    assert page.status_code == 200 and b"dashboard" in page.data
    assert b"Acting as ada@example.org" in page.data and b"Return to my account" in page.data
    assert client.get("/admin/users").status_code == 403  # the user's own permissions apply
    assert client.post(f"/admin/users/{ada.id}/impersonate").status_code == 403

    client.post("/account/", data={"display_name": "Ada L.", "new_password": "a brand new password",
                                   "confirm_password": "a brand new password"})
    assert _db_get(app, User, id=ada.id).display_name == ""  # rejected before any change
    client.post("/account/", data={"display_name": "Ada L."})
    assert _db_get(app, User, id=ada.id).display_name == "Ada L."
    client.post("/account/keys", data={"name": "made while acting", "reason": REASON, "binding": "app",
                                       "binding_value": "org.example.app"})
    event = _audit(app, "key_requested")[-1]
    assert event.actor == "admin as ada@example.org" and event.actor_id == _db_get(app, User, username="admin").id

    response = client.post("/impersonation/stop")
    assert response.status_code == 302 and response.headers["Location"].endswith(f"/admin/users/{ada.id}")
    assert client.get("/admin/users").status_code == 200
    assert b"Acting as" not in client.get("/admin/users").data
    started, ended = _audit(app, "impersonation_started"), _audit(app, "impersonation_ended")
    assert [e.target for e in started] == ["ada@example.org"] and ended[0].actor == "admin as ada@example.org"


def test_impersonation_rules(app, client):
    login(client)
    admin = _db_get(app, User, username="admin")
    bob = _make_user(app, client, "bob@example.org")
    client.post(f"/admin/users/{admin.id}/impersonate")  # self
    client.post(f"/admin/users/{bob.id}", data={"username": bob.username, "email_verified": "1"})  # deactivate
    client.post(f"/admin/users/{bob.id}/impersonate")
    assert _audit(app, "impersonation_started") == []
    assert client.get("/admin/users").status_code == 200  # still the administrator

    client.post(f"/admin/users/{bob.id}", data={"username": bob.username, "active": "1", "email_verified": "1",
                                                "roles": [str(_db_get(app, Role, name="user").id)]})
    client.post(f"/admin/users/{bob.id}/impersonate")
    client.post("/logout")  # signing out ends impersonation as well
    assert client.post("/impersonation/stop").status_code == 302
    assert client.get("/admin/users").status_code == 302  # to sign-in: nobody is signed in
    login(client, "bob@example.org", "correct horse battery")
    assert client.post(f"/admin/users/{admin.id}/impersonate").status_code == 403
    assert b"Acting as" not in client.get("/").data

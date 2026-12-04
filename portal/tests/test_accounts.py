import os
import stat

from conftest import ADMIN_PASSWORD, last_link, login, register_user
from datatiles_portal import create_app
from datatiles_portal.db import new_session
from datatiles_portal.models import AuditEvent, Role, User


def test_bootstrap_creates_roles_and_admin(app, client):
    db = new_session(app)
    roles = {role.name: role.permission_set() for role in db.query(Role)}
    admin = db.query(User).filter_by(username="admin").one()
    db.close()
    assert roles == {"administrator": {"*"}, "user": {"keys.own"}}
    assert [r.name for r in admin.roles] == ["administrator"] and admin.is_admin
    assert login(client).status_code == 302
    assert client.get("/admin/").status_code == 200


def test_generated_admin_password_is_private_file(tmp_path):
    application = create_app({"TESTING": True, "WTF_CSRF_ENABLED": False, "SECRET_KEY": "x", "STATE_DIR": str(tmp_path),
                              "DATABASE_URL": f"sqlite:///{tmp_path / 'p.db'}", "ADMIN_PASSWORD": ""})
    secret = tmp_path / "admin-password.txt"
    assert secret.exists() and stat.S_IMODE(os.stat(secret).st_mode) == 0o600
    client = application.test_client()
    assert login(client, password=secret.read_text().strip()).status_code == 302


def test_wrong_password_is_rejected_and_audited(app, client):
    response = login(client, password="wrong")
    assert response.status_code == 200 and b"wrong password" in response.data
    db = new_session(app)
    assert db.query(AuditEvent).filter_by(action="login_failed").count() == 1
    db.close()


def test_email_only_registration_verifies_and_sets_password(app, client):
    response = client.post("/register", data={"email": "Ada@Example.org"})
    assert response.status_code == 200 and b"Check your e-mail" in response.data
    link, message = last_link(app)
    assert message.recipient == "ada@example.org" and message.status == "held"  # SMTP disabled by default
    db = new_session(app)
    pending = db.query(User).filter_by(username="ada@example.org").one()
    assert not pending.active and not pending.email_verified and [r.name for r in pending.roles] == ["user"]
    db.close()
    path = "/" + link.split("://", 1)[1].split("/", 1)[1]
    assert client.get(path).status_code == 200
    assert client.post(path, data={"password": "short", "confirm": "short"}).status_code == 400
    assert client.post(path, data={"password": "a long enough secret", "confirm": "a long enough secret"}).status_code == 302
    assert client.get("/account/keys").status_code == 200  # signed in
    assert client.get(path).status_code == 400  # single use
    db = new_session(app)
    user = db.query(User).filter_by(username="ada@example.org").one()
    assert user.active and user.email_verified
    db.close()
    client.post("/logout")
    assert login(client, "ada@example.org", "a long enough secret").status_code == 302


def test_registration_does_not_reveal_existing_accounts(app, client):
    register_user(app, client)
    client.post("/logout")
    response = client.post("/register", data={"email": "ada@example.org"})
    assert response.status_code == 200 and b"Check your e-mail" in response.data
    _, message = last_link(app)
    assert "confirm" in message.subject


def test_registration_rules(app, client):
    assert client.post("/register", data={"email": "not-an-email"}).status_code == 400
    login(client)
    client.post("/admin/settings/authentication", data={"auth.local.enabled": "1", "auth.registration.enabled": "1",
                                                        "auth.registration.allowed_domains": "uniparthenope.it",
                                                        "auth.verification.hours": "24", "auth.sso.auto_provision": "1",
                                                        "auth.microsoft.tenant": "common", "auth.oidc.name": "SSO",
                                                        "auth.oidc.scopes": "openid email"})
    client.post("/logout")
    assert client.post("/register", data={"email": "x@example.org"}).status_code == 403
    assert client.post("/register", data={"email": "x@uniparthenope.it"}).status_code == 200
    login(client)
    client.post("/admin/settings/authentication", data={"auth.local.enabled": "1", "auth.verification.hours": "24",
                                                        "auth.microsoft.tenant": "common", "auth.oidc.name": "SSO",
                                                        "auth.oidc.scopes": "openid email"})
    client.post("/logout")
    assert client.get("/register").status_code == 404


def test_password_reset_does_not_reenable_disabled_account(app, client):
    register_user(app, client)
    client.post("/logout")
    db = new_session(app)
    user = db.query(User).filter_by(username="ada@example.org").one()
    user.active = False
    db.commit()
    db.close()
    client.post("/forgot", data={"email": "ada@example.org"})
    link, _ = last_link(app)
    path = "/" + link.split("://", 1)[1].split("/", 1)[1]
    client.post(path, data={"password": "another long secret", "confirm": "another long secret"})
    db = new_session(app)
    assert not db.query(User).filter_by(username="ada@example.org").one().active
    db.close()


def test_admin_user_crud(app, client):
    login(client)
    db = new_session(app)
    user_role = db.query(Role).filter_by(name="user").one().id
    admin_role = db.query(Role).filter_by(name="administrator").one().id
    db.close()
    response = client.post("/admin/users/new", data={"username": "bob@example.org", "roles": [str(user_role)],
                                                     "active": "1", "invite": "1"})
    assert response.status_code == 302
    _, invite = last_link(app)
    assert invite.recipient == "bob@example.org"
    db = new_session(app)
    bob = db.query(User).filter_by(username="bob@example.org").one()
    db.close()
    assert client.post(f"/admin/users/{bob.id}", data={"username": "bob@example.org", "display_name": "Bob",
                                                       "roles": [str(user_role)], "email_verified": "1"}).status_code == 302
    db = new_session(app)
    bob = db.get(User, bob.id)
    assert bob.display_name == "Bob" and not bob.active and bob.email_verified
    admin = db.query(User).filter_by(username="admin").one()
    db.close()
    # An administrator cannot remove their own administrator role or delete themselves.
    assert b"cannot remove your own" in client.post(f"/admin/users/{admin.id}", data={"username": "admin", "roles": [str(user_role)], "active": "1"}, follow_redirects=True).data
    assert client.post(f"/admin/users/{admin.id}/delete").status_code == 302
    db = new_session(app)
    assert db.query(User).filter_by(username="admin").count() == 1
    db.close()
    assert client.post(f"/admin/users/{bob.id}/delete").status_code == 302
    db = new_session(app)
    assert db.query(User).filter_by(username="bob@example.org").count() == 0
    db.close()
    assert admin_role


def test_regular_user_cannot_administer(app, client):
    register_user(app, client)
    for path in ("/admin/", "/admin/users", "/admin/keys", "/admin/logs", "/admin/settings/appearance", "/admin/stats.json"):
        assert client.get(path).status_code == 403, path


def test_anonymous_is_sent_to_login(client):
    response = client.get("/account/keys")
    assert response.status_code == 302 and "/login" in response.headers["Location"]


def test_csrf_is_enforced_when_enabled(tmp_path):
    application = create_app({"SECRET_KEY": "x", "STATE_DIR": str(tmp_path), "ADMIN_PASSWORD": ADMIN_PASSWORD,
                              "DATABASE_URL": f"sqlite:///{tmp_path / 'p.db'}"})
    assert application.test_client().post("/login", data={"username": "admin", "password": ADMIN_PASSWORD}).status_code == 400

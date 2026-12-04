import re

import pytest

from datatiles_portal import auth, create_app, gateway
from datatiles_portal.db import new_session
from datatiles_portal.models import OutboxMessage

ADMIN_PASSWORD = "test-admin-password-123"


class FakeResponse:
    def __init__(self, status=200, body=b"DNT1fake", headers=None):
        self.status_code = status
        self.content = body
        self.headers = headers or {"Content-Type": "application/vnd.datatiles.dnt1", "ETag": '"abc"',
                                   "Cache-Control": "public, max-age=60", "DataTiles-Algorithm": "nearest",
                                   "DataTiles-Nodata-Rule": "rule"}
        self.ok = status < 400
        self.text = body.decode("latin-1")

    def json(self):
        import json
        return json.loads(self.content)


class FakeUpstream:
    def __init__(self):
        self.calls = []
        self.response = FakeResponse()

    def request(self, method, url, params=None, headers=None, timeout=None, allow_redirects=False):
        self.calls.append({"method": method, "url": url, "params": params, "headers": headers})
        return self.response


@pytest.fixture()
def upstream():
    return FakeUpstream()


@pytest.fixture()
def app(tmp_path, upstream):
    gateway.limiter._counts.clear()
    auth._failures.clear()
    gateway.forget_keys()
    application = create_app({
        "TESTING": True, "WTF_CSRF_ENABLED": False, "SECRET_KEY": "test-secret",
        "STATE_DIR": str(tmp_path / "state"), "CONFIG_DIR": str(tmp_path / "config"),
        "DATABASE_URL": f"sqlite:///{tmp_path / 'portal.db'}", "ADMIN_PASSWORD": ADMIN_PASSWORD,
        "UPSTREAM_URL": "http://upstream.invalid:8080", "TELEMETRY_SYNC": True,
    })
    application.extensions["portal_upstream_session"] = upstream
    return application


@pytest.fixture()
def client(app):
    return app.test_client()


def login(client, username="admin", password=ADMIN_PASSWORD):
    return client.post("/login", data={"username": username, "password": password})


def last_link(app):
    db = new_session(app)
    try:
        message = db.query(OutboxMessage).order_by(OutboxMessage.id.desc()).first()
        return re.search(r"https?://\S+/account/password/\S+", message.body).group(0), message
    finally:
        db.close()


def register_user(app, client, email="ada@example.org", password="correct horse battery"):
    assert client.post("/register", data={"email": email}).status_code == 200
    link, _ = last_link(app)
    path = link.split("://", 1)[1].split("/", 1)[1]
    response = client.post("/" + path, data={"password": password, "confirm": password})
    assert response.status_code == 302
    return path

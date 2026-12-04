import re

from conftest import FakeResponse, login, register_user
from datatiles_portal.db import new_session
from datatiles_portal.models import ApiKey, RequestLog

TILE = "/api/netcdf/wrf5/d02/20261204Z1200/tiles/6/34/24"
REASON = "Coastal wind dashboard for the Gulf of Naples, about 2000 tiles per day."
SITE = "https://dashboard.example.org"
FROM_SITE = {"Origin": SITE}


def request_key(client, name="dashboard", reason=REASON, binding="origin", value="dashboard.example.org"):
    response = client.post("/account/keys", data={"name": name, "reason": reason, "binding": binding,
                                                  "binding_value": value})
    match = re.search(rb'value="(dtk_[A-Za-z0-9_-]+)"', response.data)
    return match.group(1).decode() if match else None


def admin_review(app, client, action, **extra):
    db = new_session(app)
    key = db.query(ApiKey).order_by(ApiKey.id.desc()).first()
    db.close()
    client.post("/logout")
    login(client)
    response = client.post(f"/admin/keys/{key.id}", data={"action": action, **extra})
    client.post("/logout")
    return key.id, response


def test_anonymous_request_is_proxied_byte_for_byte_and_logged(app, client, upstream):
    response = client.get(TILE + "?variable=T2C&compression=none")
    assert response.status_code == 200 and response.data == b"DNT1fake"
    assert response.headers["ETag"] == '"abc"' and response.headers["DataTiles-Algorithm"] == "nearest"
    assert response.headers["DataTiles-Nodata-Rule"] == "rule"
    assert response.headers["Access-Control-Allow-Origin"] == "*"
    call = upstream.calls[-1]
    assert call["url"] == "http://upstream.invalid:8080" + TILE
    assert call["params"] == [("variable", "T2C"), ("compression", "none")]
    db = new_session(app)
    row = db.query(RequestLog).one()
    db.close()
    assert (row.kind, row.product, row.variable, row.status, row.access, row.bytes_out) == ("tile", "wrf5", "T2C", 200, "anonymous", 8)


def test_conditional_request_headers_are_forwarded(client, upstream):
    upstream.response = FakeResponse(304, b"", {"ETag": '"abc"'})
    assert client.get(TILE, headers={"If-None-Match": '"abc"'}, query_string={"variable": "T2C"}).status_code == 304
    assert upstream.calls[-1]["headers"] == {"If-None-Match": '"abc"'}


def test_key_lifecycle_request_approve_use_revoke(app, client, upstream):
    register_user(app, client)
    assert request_key(client, reason="too short") is None
    secret = request_key(client)
    assert secret and secret.startswith("dtk_")
    db = new_session(app)
    stored = db.query(ApiKey).one()
    db.close()
    assert stored.status == "pending" and stored.key_hash != secret and secret.startswith(stored.prefix)
    assert client.get(TILE, headers={"X-API-Key": secret}).status_code == 401  # pending keys do not work

    key_id, _ = admin_review(app, client, "approve", note="Welcome")
    response = client.get(TILE + "?variable=T2C&api_key=" + secret, headers=FROM_SITE)
    assert response.status_code == 200
    assert ("api_key", secret) not in upstream.calls[-1]["params"]  # never forwarded
    assert client.get(TILE, headers={"Authorization": f"Bearer {secret}", **FROM_SITE}).status_code == 200
    db = new_session(app)
    key = db.get(ApiKey, key_id)
    rows = db.query(RequestLog).filter_by(access="key").all()
    db.close()
    assert key.status == "active" and key.request_count == 2 and len(rows) == 2 and rows[0].key_id == key_id
    assert "api_key" not in rows[0].query

    admin_review(app, client, "revoke")
    assert client.get(TILE, headers={"X-API-Key": secret}).status_code == 401
    assert client.get(TILE, headers={"X-API-Key": "dtk_unknown"}).status_code == 401


def test_user_key_crud(app, client):
    register_user(app, client)
    request_key(client)
    db = new_session(app)
    key = db.query(ApiKey).one()
    db.close()
    client.post(f"/account/keys/{key.id}", data={"name": "renamed", "reason": REASON + " Updated."})
    db = new_session(app)
    assert db.get(ApiKey, key.id).name == "renamed"
    db.close()
    client.post(f"/account/keys/{key.id}/revoke")
    client.post(f"/account/keys/{key.id}/delete")
    db = new_session(app)
    assert db.query(ApiKey).count() == 0
    db.close()


def test_users_cannot_touch_other_users_keys(app, client):
    register_user(app, client)
    request_key(client)
    db = new_session(app)
    key = db.query(ApiKey).one()
    db.close()
    client.post("/logout")
    register_user(app, client, "eve@example.org")
    assert client.post(f"/account/keys/{key.id}/revoke").status_code == 404


def test_key_quota_and_auto_approval(app, client):
    login(client)
    client.post("/admin/settings/api", data={"api.anonymous.enabled": "1", "api.anonymous.rate": "120", "api.ui.rate": "1200",
                                             "api.key.rate": "6000", "api.keys.auto_approve": "1", "api.keys.max_per_user": "1",
                                             "api.keys.min_reason": "5", "api.keys.default_days": "0"})
    client.post("/logout")
    register_user(app, client)
    secret = request_key(client, reason="Testing quotas")
    assert client.get(TILE, headers={"X-API-Key": secret}).status_code == 200  # approved automatically
    assert request_key(client, name="second", reason="Another one") is None  # maximum reached


def test_anonymous_access_can_require_keys(app, client):
    login(client)
    client.post("/admin/settings/api", data={"api.anonymous.rate": "120", "api.ui.rate": "1200", "api.key.rate": "6000",
                                             "api.keys.max_per_user": "5", "api.keys.min_reason": "20", "api.keys.default_days": "365"})
    client.post("/logout")
    anonymous = app.test_client()
    response = anonymous.get(TILE)
    assert response.status_code == 401 and response.json["error"] == "api_key_required"
    browser = app.test_client()
    browser.get("/")  # the public map page marks the session as a portal UI client
    ui = browser.get(TILE)
    assert ui.status_code == 200 and "private" in ui.headers["Cache-Control"]


def test_rate_limits_return_429(app, client):
    login(client)
    client.post("/admin/settings/api", data={"api.anonymous.enabled": "1", "api.anonymous.rate": "2", "api.ui.rate": "1200",
                                             "api.key.rate": "6000", "api.keys.max_per_user": "5", "api.keys.min_reason": "20",
                                             "api.keys.default_days": "365"})
    client.post("/logout")
    anonymous = app.test_client()
    assert [anonymous.get(TILE).status_code for _ in range(3)] == [200, 200, 429]
    limited = anonymous.get(TILE)
    assert limited.headers["Retry-After"] and limited.headers["X-RateLimit-Limit"] == "2"


def test_upstream_failure_is_502(app, client, upstream):
    import requests

    def broken(*args, **kwargs):
        raise requests.ConnectionError("down")
    upstream.request = broken
    assert client.get(TILE).status_code == 502


def test_preflight_and_write_methods(client):
    assert client.options(TILE).status_code == 204
    assert client.post(TILE).status_code == 405


def test_admin_key_review_changes_limits(app, client):
    register_user(app, client)
    secret = request_key(client)
    admin_review(app, client, "approve")
    key_id, _ = admin_review(app, client, "limit", rate_limit="1", expires_days="30")
    assert [client.get(TILE, headers={"X-API-Key": secret, **FROM_SITE}).status_code for _ in range(2)] == [200, 429]
    db = new_session(app)
    key = db.get(ApiKey, key_id)
    db.close()
    assert key.rate_limit == 1 and key.expires_at is not None


def test_documentation_and_layer_routes_are_forwarded_without_redirect(client, upstream):
    for path in ("/openapi.json", "/docs", "/maps", "/maps/"):
        response = client.get(path)
        assert response.status_code == 200, path
        assert upstream.calls[-1]["url"] == "http://upstream.invalid:8080" + path


def test_key_requests_require_a_website_or_app_binding(app, client):
    register_user(app, client)
    assert request_key(client, binding="", value="") is None
    assert request_key(client, value="https://example.org/path") is None  # origins carry no path
    assert request_key(client, value="10.0.0.1") is None  # a fully qualified domain name is required
    assert request_key(client, binding="app", value="x") is None
    assert request_key(client, value="HTTPS://Dashboard.Example.org:443/")
    assert request_key(client, name="app", binding="app", value="it.uniparthenope.meteo")
    db = new_session(app)
    keys = db.query(ApiKey).order_by(ApiKey.id).all()
    db.close()
    assert [(k.allowed_origin, k.app_id) for k in keys] == [(SITE, None), (None, "it.uniparthenope.meteo")]
    assert keys[0].binding == f"origin {SITE}" and keys[1].binding == "app it.uniparthenope.meteo"


def test_origin_and_app_bindings_are_enforced(app, client, upstream):
    register_user(app, client)
    web = request_key(client)
    admin_review(app, client, "approve")
    login(client, "ada@example.org", "correct horse battery")
    mobile = request_key(client, name="app", binding="app", value="it.uniparthenope.meteo")
    # The signed-in owner may test bound keys (playground) without matching the binding.
    assert client.get(TILE, headers={"X-API-Key": web}).status_code == 200
    admin_review(app, client, "approve")
    anonymous = app.test_client()
    assert anonymous.get(TILE, headers={"X-API-Key": web, **FROM_SITE}).status_code == 200
    assert anonymous.get(TILE, headers={"X-API-Key": web, "Referer": SITE + "/weather/?x=1"}).status_code == 200
    refused = anonymous.get(TILE, headers={"X-API-Key": web, "Origin": "https://evil.example.net"})
    assert refused.status_code == 403 and refused.json["error"] == "api_key_binding"
    assert refused.headers["Access-Control-Allow-Origin"] == "*"
    assert anonymous.get(TILE, headers={"X-API-Key": web}).status_code == 403  # no Origin or Referer
    assert anonymous.get(TILE, headers={"X-API-Key": web, "Origin": "http://dashboard.example.org"}).status_code == 403
    assert anonymous.get(TILE, headers={"X-API-Key": mobile, "X-App-Id": "it.uniparthenope.meteo"}).status_code == 200
    assert anonymous.get(TILE, headers={"X-API-Key": mobile, "X-App-Id": "com.other.app"}).status_code == 403
    assert anonymous.get(TILE, headers={"X-API-Key": mobile, **FROM_SITE}).status_code == 403
    preflight = anonymous.options(TILE)
    assert "X-App-Id" in preflight.headers["Access-Control-Allow-Headers"]


def test_administrators_can_change_a_binding(app, client):
    register_user(app, client)
    secret = request_key(client)
    admin_review(app, client, "approve")
    admin_review(app, client, "limit", binding="origin", binding_value="meteo.example.org")
    anonymous = app.test_client()
    assert anonymous.get(TILE, headers={"X-API-Key": secret, **FROM_SITE}).status_code == 403
    assert anonymous.get(TILE, headers={"X-API-Key": secret, "Origin": "https://meteo.example.org"}).status_code == 200

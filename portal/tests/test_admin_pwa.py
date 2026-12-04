import io
import json

from PIL import Image

from conftest import login
from datatiles_portal import admin as admin_module
from datatiles_portal.db import new_session
from datatiles_portal.models import AuditEvent

TILE = "/api/netcdf/wrf5/d02/20261204Z1200/tiles/6/34/24"


class _Reply:
    def __init__(self, status, payload=None, text=""):
        self.status_code, self.ok, self._payload, self.text = status, status < 400, payload, text

    def json(self):
        return self._payload


def test_dashboard_stats(app, client, monkeypatch):
    def fake_get(url, **kwargs):
        if url.endswith("/metrics"):
            return _Reply(200, text="datatiles_requests 7\ndatatiles_renders 3\n")
        return _Reply(200, {"version": "1.4.0", "render_threads_per_worker": 4})
    monkeypatch.setattr(admin_module.requests, "get", fake_get)
    for variable in ("T2C", "T2C", "RH2"):
        client.get(TILE, query_string={"variable": variable})
    login(client)
    body = client.get("/admin/stats.json?window=3600").json
    requests_ = body["requests"]
    assert requests_["total"] == 3 and requests_["p95_ms"] >= 0 and requests_["series"]
    assert requests_["top_variables"][0] == {"name": "T2C", "count": 2}
    assert body["upstream"]["version"] == "1.4.0" and body["upstream"]["metrics"]["datatiles_requests"] == 7
    assert body["accounts"]["users"] == 1 and "disks" in body["host"]
    assert client.get("/admin/stats.json?window=5").status_code == 400
    assert client.get("/admin/").status_code == 200


def test_request_log_filters_and_csv(app, client):
    client.get(TILE, query_string={"variable": "T2C"})
    client.get("/api/netcdf/ww33/d03/frames")
    login(client)
    page = client.get("/admin/logs?product=ww33")
    assert page.status_code == 200 and b"/api/netcdf/ww33/d03/frames" in page.data and TILE.encode() not in page.data
    assert b"1 matching" in page.data
    every = client.get("/admin/logs").data
    assert b"2 matching" in every
    csv = client.get("/admin/logs.csv?kind=tile")
    assert csv.status_code == 200 and csv.data.count(b"\n") == 2 and b"wrf5" in csv.data
    assert client.get("/admin/audit?action=login").status_code == 200
    assert client.get("/admin/outbox").status_code == 200


def test_appearance_settings_and_logo(app, client):
    login(client)
    form = {key: value for key, value in __import__("datatiles_portal.settings", fromlist=["x"]).all_values(new_session(app)).items()
            if key.startswith(("site.", "theme."))}
    bad = dict(form, **{"theme.primary": "blue"})
    assert b"#RRGGBB" in client.post("/admin/settings/appearance", data=bad, follow_redirects=True).data
    image = io.BytesIO()
    Image.new("RGB", (64, 32), "#2a91eb").save(image, "PNG")
    image.seek(0)
    good = dict(form, **{"site.name": "Meteo DataTiles", "theme.primary": "#123456", "logo": (image, "logo.png")})
    assert client.post("/admin/settings/appearance", data=good, content_type="multipart/form-data").status_code == 302
    page = client.get("/").data
    assert b"Meteo DataTiles" in page and b"--dt-primary: #123456" in page and b"/branding/logo.png" in page
    assert client.get("/branding/logo.png").mimetype == "image/png"
    db = new_session(app)
    assert db.query(AuditEvent).filter_by(action="settings_changed", target="appearance").count() == 1
    db.close()


def test_paths_page_writes_server_configuration(app, client, tmp_path):
    archive = tmp_path / "archive"
    (archive / "wrf5" / "d02" / "archive").mkdir(parents=True)
    login(client)
    products = json.dumps({"wrf5": ["T2C", "RH2"]})
    response = client.post("/admin/settings/paths", data={"paths.netcdf_root": str(archive), "products": products})
    assert response.status_code == 302
    config = tmp_path / "config"
    assert json.loads((config / "netcdf-products.json").read_text()) == {"wrf5": {"variables": ["T2C", "RH2"]}}
    assert json.loads((config / "runtime.json").read_text()) == {"netcdf_root": str(archive)}
    page = client.get("/admin/settings/paths").data
    assert b"d02" in page
    for bad in ({"paths.netcdf_root": "relative", "products": products},
                {"paths.netcdf_root": str(tmp_path / "missing"), "products": products},
                {"paths.netcdf_root": str(archive), "products": "{not json"},
                {"paths.netcdf_root": str(archive), "products": json.dumps({"wrf5": ["../etc"]})}):
        assert client.post("/admin/settings/paths", data=bad).status_code == 200


def test_secrets_are_never_rendered(app, client):
    login(client)
    form = {"auth.local.enabled": "1", "auth.verification.hours": "24", "auth.microsoft.tenant": "common",
            "auth.oidc.name": "SSO", "auth.oidc.scopes": "openid", "auth.google.client_secret": "super-secret-value"}
    client.post("/admin/settings/authentication", data=form)
    page = client.get("/admin/settings/authentication").data
    assert b"super-secret-value" not in page and b"stored" in page and b"/sso/google/callback" in page
    client.post("/admin/settings/authentication", data=dict(form, **{"auth.google.client_secret": ""}))
    from datatiles_portal import settings
    assert settings.get(new_session(app), "auth.google.client_secret") == "super-secret-value"  # blank keeps it


def test_pwa_manifest_worker_and_pages(app, client):
    manifest = client.get("/manifest.webmanifest")
    assert manifest.mimetype == "application/manifest+json"
    body = manifest.json
    assert body["display"] == "standalone" and body["start_url"] == "/" and body["theme_color"] == "#2a91eb"
    assert {icon["sizes"] for icon in body["icons"]} == {"192x192", "512x512"}
    assert any(icon["purpose"] == "maskable" for icon in body["icons"])
    for icon in body["icons"]:
        assert client.get(icon["src"]).status_code == 200
    worker = client.get("/service-worker.js")
    assert worker.status_code == 200 and worker.headers["Service-Worker-Allowed"] == "/"
    assert b"'/api'" in worker.data and b"'/admin'" in worker.data  # data and private pages are never cached
    index = client.get("/")
    html = index.data
    assert b'name="viewport"' in html and b'rel="manifest"' in html and b"navbar-toggler" in html
    assert b"Not for navigation" in html
    for path in ("/api-guide", "/about", "/offline", "/login", "/register", "/forgot", "/healthz", "/js/datatiles-client.js"):
        assert client.get(path).status_code == 200, path
    assert client.get("/nowhere").status_code == 404


def test_menu_shows_administration_only_to_administrators(app, client):
    assert b"Administration" not in client.get("/").data
    login(client)
    html = client.get("/").data
    for label in (b"Administration", b"Dashboard", b"Request log", b"Appearance", b"Authentication &amp; SSO", b"Paths"):
        assert label in html, label


def test_first_start_seeds_server_configuration(tmp_path):
    from datatiles_portal import create_app
    seed = tmp_path / "seed"
    seed.mkdir()
    (seed / "netcdf-products.json").write_text('{"ww33": ["hs"]}', encoding="utf-8")
    config = tmp_path / "config"
    create_app({"TESTING": True, "SECRET_KEY": "x", "STATE_DIR": str(tmp_path / "state"), "CONFIG_DIR": str(config),
                "SEED_DIR": str(seed), "DATABASE_URL": f"sqlite:///{tmp_path / 'p.db'}", "ADMIN_PASSWORD": "x" * 12})
    assert json.loads((config / "netcdf-products.json").read_text()) == {"ww33": ["hs"]}
    assert json.loads((config / "runtime.json").read_text()) == {"netcdf_root": "/netcdf"}
    (config / "netcdf-products.json").write_text("{}", encoding="utf-8")
    create_app({"TESTING": True, "SECRET_KEY": "x", "STATE_DIR": str(tmp_path / "state"), "CONFIG_DIR": str(config),
                "SEED_DIR": str(seed), "DATABASE_URL": f"sqlite:///{tmp_path / 'p.db'}"})
    assert (config / "netcdf-products.json").read_text() == "{}"  # never overwritten

"""Regression tests for the DataTiles Weather Explorer WordPress plugin."""
from __future__ import annotations

import html
import importlib.util
import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from datatiles.numeric import encode_numeric_tile

ROOT = Path(__file__).resolve().parents[1]
WP = ROOT / "plugins/wordpress"
PLUGIN = WP / "datatiles-weather"
NODE = shutil.which("node")
PHP = shutil.which("php")


def load_build():
    spec = importlib.util.spec_from_file_location("dtw_build", WP / "build.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_vendored_decoder_matches_repository_source():
    assert load_build().drifted() == []


def test_versions_and_requirements_are_synchronised():
    header = (PLUGIN / "datatiles-weather.php").read_text(encoding="utf-8")
    readme = (PLUGIN / "readme.txt").read_text(encoding="utf-8")
    block = json.loads((PLUGIN / "blocks/weather-map/block.json").read_text(encoding="utf-8"))
    version = re.search(r"^ \* Version:\s+(\S+)", header, re.M).group(1)
    assert f"const VERSION     = '{version}';" in header
    assert re.search(rf"^Stable tag: {re.escape(version)}$", readme, re.M)
    assert block["version"] == version
    assert re.search(r"^ \* Requires at least: 7\.0$", header, re.M)
    assert "Requires at least: 7.0" in readme
    assert block["apiVersion"] == 3 and block["name"] == "datatiles/weather-map"
    assert "Apache-2.0" in header and "Not for navigation" in readme


def test_browser_code_requests_numeric_tiles_and_never_image_tiles():
    sources = {p.name: p.read_text(encoding="utf-8") for p in (PLUGIN / "assets/js").glob("*.js")}
    joined = "\n".join(sources.values())
    assert "/api/netcdf/" in sources["weather-core.js"]
    assert "application/vnd.datatiles.dnt1" in sources["weather-data.js"]
    # The DataTiles server's derived-image endpoints must not be addressed.
    assert "/maps/" not in joined and "tilejson" not in joined
    assert not re.search(r"\.(png|webp|jpe?g)\b", joined)
    # Server-, admin- and catalogue-supplied strings are never parsed as HTML.
    assert "innerHTML" not in joined and "insertAdjacentHTML" not in joined


def test_no_server_address_is_hard_coded():
    for path in PLUGIN.rglob("*"):
        if path.is_file() and path.suffix in {".php", ".js", ".json", ".txt", ".css"}:
            text = path.read_text(encoding="utf-8")
            assert not re.search(r"https?://\d{1,3}(\.\d{1,3}){3}", text), path
    defaults = (PLUGIN / "includes/settings.php").read_text(encoding="utf-8")
    assert "'server_url'          => ''," in defaults


def test_catalogue_layers_reference_declared_demo_variables():
    catalogue = json.loads((PLUGIN / "assets/catalogue.json").read_text(encoding="utf-8"))
    demo = json.loads((ROOT / "demo/netcdf-archive/netcdf-products.json").read_text(encoding="utf-8"))
    ids = [layer["id"] for layer in catalogue["layers"]]
    assert len(ids) == len(set(ids))
    wrf5 = set(demo["wrf5"]["variables"])
    for layer in catalogue["layers"]:
        assert all(re.fullmatch(r"#[0-9a-f]{6}([0-9a-f]{2})?", colour) for _, colour in layer["palette"])
        assert [v for v, _ in layer["palette"]] == sorted(v for v, _ in layer["palette"])
        if layer["id"] in {"wind", "temperature", "pressure", "humidity", "clouds"}:
            needed = {layer["u"], layer["v"]} if layer["kind"] == "vector" else {layer["variable"]}
            assert needed <= wrf5, layer["id"]


def test_deterministic_plugin_archive(tmp_path):
    build = load_build()
    first = build.build_zip(tmp_path / "a.zip")
    second = build.build_zip(tmp_path / "b.zip")
    assert first == second
    import zipfile
    names = zipfile.ZipFile(tmp_path / "a.zip").namelist()
    assert "datatiles-weather/datatiles-weather.php" in names
    assert "datatiles-weather/assets/js/vendor/datatiles-client.js" in names
    assert all(n.startswith("datatiles-weather/") for n in names)


@pytest.mark.skipif(NODE is None, reason="Node.js is not installed")
def test_browser_core_and_dnt1_decoding_with_node(tmp_path):
    values = [1.5, -2.25, -3.4028234663852886e38, 1013.25, 0.0, 7.0]
    tile = tmp_path / "tile.dnt1"
    tile.write_bytes(encode_numeric_tile(values, (2, 3), dtype="float32", compression="zlib",
                                         nodata=-3.4028234663852886e38, unit="HPa"))
    expect = {"unit": "HPa", "shape": [2, 3], "values": [1.5, -2.25, None, 1013.25, 0.0, 7.0]}
    env = {**os.environ, "DTW_DNT1_FIXTURE": str(tile), "DTW_DNT1_EXPECT": json.dumps(expect)}
    result = subprocess.run([NODE, "--test", str(WP / "tests/weather-core.test.mjs"), str(WP / "tests/weather-mosaic.test.mjs"),
                             str(WP / "tests/weather-stations.test.mjs")],
                            capture_output=True, text=True, env=env, timeout=120)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "# SKIP" not in result.stdout


@pytest.mark.skipif(NODE is None, reason="Node.js is not installed")
def test_browser_modules_parse():
    for path in sorted(PLUGIN.rglob("*.js")):
        result = subprocess.run([NODE, "--check", str(path)], capture_output=True, text=True, timeout=60)
        assert result.returncode == 0, f"{path}: {result.stderr}"


@pytest.mark.skipif(PHP is None, reason="PHP is not installed")
def test_php_sources_lint():
    for path in sorted(WP.rglob("*.php")):
        result = subprocess.run([PHP, "-l", str(path)], capture_output=True, text=True, timeout=60)
        assert result.returncode == 0, f"{path}: {result.stdout}{result.stderr}"


def run_harness(tmp_path, settings, scenario, role="admin"):
    path = tmp_path / "settings.json"
    path.write_text(json.dumps(settings), encoding="utf-8")
    result = subprocess.run([PHP, str(WP / "tests/render-harness.php"), str(path), scenario, role],
                            capture_output=True, text=True, timeout=60)
    assert result.returncode == 0, result.stdout + result.stderr
    return json.loads(result.stdout)


@pytest.mark.skipif(PHP is None, reason="PHP is not installed")
def test_shortcode_renders_validated_client_configuration(tmp_path):
    report = run_harness(tmp_path, {"server_url": "https://dt.example", "attribution": "Meteo"}, "shortcode")
    cfg = report["config"]
    assert report["enqueued"] == ["style:datatiles-weather", "module:@datatiles/weather-explorer"]
    assert cfg["serverUrl"] == "https://dt.example"
    assert cfg["center"] == [85, 10], "latitude is clamped to the WebMercator range"
    assert cfg["zoom"] == 5, "non-numeric zoom falls back to the site default"
    assert cfg["domain"] == "", "path-like domain tokens are rejected"
    assert cfg["title"] == "Gulf", "markup is stripped from titles"
    assert cfg["initialLayer"] == "pressure" and cfg["initialTime"] == "20261204Z1200"
    assert cfg["particles"] is False
    assert [layer["id"] for layer in cfg["layers"]][:3] == ["wind", "temperature", "pressure"]
    assert "--dtw-height:480px" in html.unescape(report["html"])
    assert "Not for navigation" in report["html"]


@pytest.mark.skipif(PHP is None, reason="PHP is not installed")
def test_unconfigured_server_renders_nothing_for_visitors(tmp_path):
    assert run_harness(tmp_path, {}, "shortcode", role="visitor")["html"] == ""
    assert "configure the DataTiles server URL" in run_harness(tmp_path, {}, "shortcode", role="admin")["html"]


@pytest.mark.skipif(PHP is None, reason="PHP is not installed")
def test_catalogue_validation_rejects_unsafe_input(tmp_path):
    report = run_harness(tmp_path, {}, "catalogue")
    assert report["default_ids"][:7] == ["wind", "temperature", "pressure", "humidity", "clouds", "rain", "waves"]
    assert [m["id"] for m in report["default_models"]] == ["wrf5", "ww33", "rms3", "wcm3", "aiq3"]
    assert [d["id"] for d in report["default_models"][0]["domains"]] == ["d01", "d02", "d03"]
    assert all(isinstance(message, str) for message in report["errors"].values())
    accepted = report["accepted"][0]
    assert "extra" not in accepted and accepted["icon"] == "layers"
    assert "<" not in accepted["label"]
    assert accepted["palette"][1] == [1, "#ffffff"]
    assert accepted["validRange"] == [0, 100]
    assert "validRange" in report["errors"]["bad_range"]
    assert "maxZoom" in report["errors"]["bad_model"]
    assert "particleScale" in report["errors"]["bad_scale"]
    assert accepted["categorical"] is True and "sparse" not in accepted and accepted["particleScale"] == 2
    assert report["accepted_models"] == [{"id": "p", "label": "M", "domains": [{"id": "d01", "maxZoom": 4}, {"id": "d02", "maxZoom": 6}]}]


@pytest.mark.skipif(PHP is None, reason="PHP is not installed")
def test_appearance_theme_and_interpolation_configuration(tmp_path):
    settings = {"server_url": "https://dt.example", "accent": "#112233", "hidden_controls": ["zoom"], "interpolate": True}
    report = run_harness(tmp_path, settings, "appearance")
    cfg = report["config"]
    look = cfg["appearance"]
    assert look["theme"] == "dark" and look["accent"] == "#0a84ff", "instance attributes override site appearance"
    assert look["controls"]["zoom"] is False and look["controls"]["legend"] is True
    assert cfg["interpolate"] is False and cfg["domain"] == "auto"
    assert [m["id"] for m in cfg["models"]] == ["wrf5", "ww33", "rms3", "wcm3", "aiq3"]
    page = html.unescape(report["html"])
    assert 'data-dtw-aspect="16/9"' in page and "--dtw-aspect:16/9" in page
    assert 'data-dtw-theme="dark"' in page
    assert "--dtw-height:100dvh" in page, "window-relative heights use dynamic viewport units"
    assert report["heights"] == ["100vh", "20vh", "480", "2000", "", "", ""]
    assert cfg["fullscreen"] == "screen" and look["controls"]["fullscreen"] is True


def test_fullscreen_and_full_window_modes_are_implemented():
    app = (PLUGIN / "assets/js/weather-app.js").read_text(encoding="utf-8")
    css = (PLUGIN / "assets/css/weather.css").read_text(encoding="utf-8")
    assert "requestFullscreen" in app and "webkitRequestFullscreen" in app
    assert "setWindowMode(true)" in app, "full-window fallback when the Fullscreen API is absent or refused"
    assert ".dtw:fullscreen" in css and ".dtw.dtw-maximized" in css and "100dvh" in css


def test_catalogue_models_match_server_demo_domains():
    catalogue = json.loads((PLUGIN / "assets/catalogue.json").read_text(encoding="utf-8"))
    models = {m["id"]: m for m in catalogue["models"]}
    for layer in catalogue["layers"]:
        assert layer["product"] in models, layer["id"]
        if layer.get("categorical"):
            assert len(layer["palette"]) >= 2
    for model in models.values():
        zooms = [d["maxZoom"] for d in model["domains"]]
        assert zooms == sorted(zooms), model["id"]


@pytest.mark.skipif(PHP is None, reason="PHP is not installed")
def test_station_observations_are_proxied_normalised_and_cached(tmp_path):
    report = run_harness(tmp_path, {"server_url": "https://dt.example", "stations_enabled": True}, "stations")
    assert [s["uuid"] for s in report["discovered"]] == ["ws1", "ws2"], "unsafe station identifiers are rejected"
    obs = report["observations"]
    assert obs["complete"] is False, "an unavailable station marks the result partial"
    (station,) = obs["stations"]
    assert station["name"] == "ws1", "markup is stripped from upstream names"
    assert station["values"]["temperature"] == {"value": 13.9, "unit": "degC", "sourceUnit": "C", "label": "Temperature"}
    assert set(station["values"]) == {"temperature", "wind_speed"}, "non-weather cards (PM10) are dropped"
    assert station["series"] == {"temperature": {"unit": "degC", "t": ["2026-12-04T09:00:00Z", "2026-12-04T10:00:00Z"],
                                                 "v": [11.5, None]}}, "invalid times are dropped, non-numeric values become null"
    assert all(url.startswith("https://network.meteo.uniparthenope.it/") for url in report["requests"])
    assert report["cached_again"] and report["requests_after"] == 3, "a repeated request is served from the transient cache"
    cfg = report["config"]
    assert cfg["endpoint"] == "https://site.test/wp-json/datatiles-weather/v1/observations"
    assert cfg["mode"] == "timeline" and cfg["windows"][-1] == "week"
    assert report["config_off"] is None
    assert report["disabled_status"] == 404
    clean = report["sanitized"]
    assert clean["stations_url"] == "https://network.meteo.uniparthenope.it", "non-https portal URLs are refused"
    assert (clean["stations_mode"], clean["stations_refresh"], clean["stations_window"]) == ("realtime", 60, "24h")
    assert clean["stations_include"] == "ws1\nws2"
    assert report["young_copy"] == {"stale": True, "fetched": 0}, "a recent copy is served while WP-Cron refreshes it"
    assert report["old_copy"] == {"stale": False, "fetched": 2}, "an old copy is rebuilt in the request when WP-Cron does not run"


@pytest.mark.skipif(PHP is None, reason="PHP is not installed")
def test_every_imported_module_has_a_versioned_url(tmp_path):
    modules = run_harness(tmp_path, {}, "assets")["modules"]
    base = "https://site.test/wp-content/plugins/datatiles-weather/"
    app = modules["@datatiles/weather-explorer"]
    assert app["src"] == base + "assets/js/weather-app.js"
    imported = set()
    for path in sorted((PLUGIN / "assets/js").rglob("*.js")):
        for spec in re.findall(r'^\s*(?:import|export)\b[^;]*?from\s+"(\./[^"]+)"', path.read_text(encoding="utf-8"), re.M | re.S):
            imported.add((path.parent / spec).resolve().relative_to(PLUGIN.resolve()).as_posix())
    assert imported, "the module graph is non-empty"
    for rel in sorted(imported):
        assert modules[base + rel]["src"] == base + rel, f"{rel} is registered under its own URL for the import map"
        assert modules[base + rel]["ver"], rel
    assert {d["id"] for d in app["deps"]} == {base + rel for rel in imported}


@pytest.mark.skipif(PHP is None, reason="PHP is not installed")
def test_api_key_setting_is_validated_and_passed_to_the_client(tmp_path):
    report = run_harness(tmp_path, {"server_url": "https://dt.example"}, "apikey")
    assert report["good"] == "dtk_ABCdef0123456789_-xyzXYZ"
    assert report["bad_kept_previous"] == "dtk_ABCdef0123456789_-xyzXYZ", "an invalid key keeps the stored one"
    assert report["errors"] == ["api_key"]
    assert report["config_key"] == "dtk_ABCdef0123456789_-xyzXYZ"


@pytest.mark.skipif(NODE is None, reason="Node.js is not installed")
def test_tile_source_sends_the_api_key_on_every_request(tmp_path):
    script = tmp_path / "key.mjs"
    module = (PLUGIN / "assets/js/weather-data.js").as_uri()
    script.write_text(f'''
import {{ NetCDFTileSource }} from "{module}";
const seen = [];
const fetch = async (url, init) => {{ seen.push(init.headers); return {{ ok: true, status: 200, json: async () => ({{ products: [], frames: [] }}) }}; }};
await new NetCDFTileSource("https://dt.example/", {{ fetch, apiKey: " dtk_abc " }}).discover();
await new NetCDFTileSource("https://dt.example/", {{ fetch, apiKey: " dtk_abc " }}).frames("wrf5", "d01");
await new NetCDFTileSource("https://dt.example/", {{ fetch }}).discover();
console.log(JSON.stringify(seen));
''', encoding="utf-8")
    result = subprocess.run([NODE, str(script)], capture_output=True, text=True, timeout=60)
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == [{"Accept": "application/json", "X-API-Key": "dtk_abc"},
                                         {"Accept": "application/json", "X-API-Key": "dtk_abc"},
                                         {"Accept": "application/json"}]


def test_browser_never_contacts_the_sensor_network_directly():
    js = "".join(p.read_text(encoding="utf-8") for p in sorted((PLUGIN / "assets/js").glob("*.js")))
    assert "network.meteo.uniparthenope.it" not in js and "/api/public/station" not in js
    assert 'credentials: "omit"' in (PLUGIN / "assets/js/weather-stations.js").read_text(encoding="utf-8")


@pytest.mark.skipif(PHP is None, reason="PHP is not installed")
def test_optional_relay_forwards_only_allowlisted_requests_unchanged(tmp_path):
    settings = {"server_url": "http://dt.example:8300", "api_key": "dtk_abcdefghijklmnopqrstuv"}
    report = run_harness(tmp_path, settings, "relay")
    discovery, frames, bad_date, tile, bad_variable, maps, traversal = report["targets"]
    assert discovery == {"path": "", "query": [], "accept": "application/json"}
    assert frames["query"] == {"date": "20261215"}, "unknown query parameters are not forwarded"
    assert tile == {"path": "/wrf5/d01/20261215Z1200/tiles/5/17/12", "query": {"variable": "T2C"},
                    "accept": "application/vnd.datatiles.dnt1"}
    assert bad_date is bad_variable is maps is traversal is None, "image tiles and other paths are never relayed"
    headers = report["headers"]
    assert headers["content-type"] == "application/octet-stream", "markup is never served from the site origin"
    assert "set-cookie" not in headers and "content-length" not in headers
    assert headers["datatiles-algorithm"] == "nn Injected: 1", "header injection is neutralised"
    assert headers["x-content-type-options"] == "nosniff" and "sandbox" in headers["content-security-policy"]
    assert report["disabled"] == 404 and report["rejected"] == 404
    (upstream,) = report["upstream"]
    assert upstream["url"] == "http://dt.example:8300/api/netcdf/wrf5/d01/20261215Z1200/tiles/5/17/12?variable=T2C"
    assert upstream["headers"]["X-API-Key"] == settings["api_key"], "the key is added on the server"
    assert upstream["headers"]["Origin"] == "https://site.test" and upstream["headers"]["If-None-Match"] == '"abc"'
    assert report["response"]["headers"]["datatiles-source-crs"] == "EPSG:4326"
    assert report["served"] is True and report["body_hex"] == "444e54310001", "bytes are passed on unchanged"
    assert report["foreign_route_served"] is False
    assert report["config"] == {"serverUrl": "https://site.test/wp-json/datatiles-weather/v1/relay", "apiKey": "", "relay": True}


@pytest.mark.skipif(PHP is None, reason="PHP is not installed")
def test_server_url_accepts_any_port_and_rejects_unsafe_forms(tmp_path):
    report = run_harness(tmp_path, {"server_url": "http://dt.example:8300"}, "relay")
    assert report["urls"] == {
        "http://193.205.230.6:8300/": "http://193.205.230.6:8300",
        "HTTPS://Data.Example.org/tiles/": "https://data.example.org/tiles",
        "http://[::1]:8300": "http://[::1]:8300",
        "javascript:alert(1)": None,
        "http://u:p@h.example": None,
        "http://h.example/?x=1": None,
        "ftp://h.example": None,
        "http://h.example:99999": None,
        'http://h.example/a"b': None,
    }
    assert report["saved"] == {"server_url": "http://193.205.230.6:8300", "relay": True, "errors": []}, \
        "a server on a non-standard port is saved without error (wp_http_validate_url admits only 80, 443, 8080)"


@pytest.mark.skipif(PHP is None, reason="PHP is not installed")
def test_demo_page_holds_the_default_demonstrator(tmp_path):
    report = run_harness(tmp_path, {"server_url": "https://dt.example", "center_lat": 40.8, "center_lon": 14.25, "zoom": 6}, "demo")
    names = [name for name, _ in report["blocks"]]
    assert names[:2] == ["paragraph", "datatiles/weather-map"]
    assert report["blocks"][1][1] == {"layer": "wind", "height": "75vh", "align": "full"}
    assert {"heading", "list", "list-item"} <= set(names)
    assert report["config"] == {"initialLayer": "wind", "center": [40.8, 14.25], "zoom": 6}, "the view follows the site settings"
    assert report["height"], "the demonstrator fills 75% of the window height"
    assert "must not be used for navigation" in report["content"]
    assert "<script" not in report["content"]


def test_demo_page_creation_is_restricted_and_kept_on_uninstall():
    demo = (PLUGIN / "includes/demo.php").read_text(encoding="utf-8")
    assert "current_user_can( 'manage_options' )" in demo and "current_user_can( 'publish_pages' )" in demo
    assert "check_admin_referer( DEMO_ACTION )" in demo and "wp_nonce_field( DEMO_ACTION )" in demo
    assert "'draft'" in demo and "wp_safe_redirect" in demo
    uninstall = (PLUGIN / "uninstall.php").read_text(encoding="utf-8")
    assert "delete_option( 'datatiles_weather_demo_page' )" in uninstall and "wp_delete_post" not in uninstall
    css = (PLUGIN / "assets/css/weather.css").read_text(encoding="utf-8")
    assert re.search(r"\.dtw\.alignwide,\s*\.dtw\.alignfull\s*\{\s*width:\s*auto;", css), "aligned maps take the theme's width"

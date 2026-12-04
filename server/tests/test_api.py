import json

from fastapi.testclient import TestClient

from datatiles import DataTiles, decode_numeric_tile, encode_numeric_tile
from server import app as service


def configured_service(tmp_path, monkeypatch):
    data = tmp_path / "data"
    cache = tmp_path / "cache"
    data.mkdir()
    path = data / "weather.datatiles"
    with DataTiles(path, create=True, tile_format="application/vnd.datatiles.dnt1") as store:
        store.add_dimension("variable", "text")
        blob = encode_numeric_tile([0, 100, 200, 255], (2, 2), dtype="uint8", nodata=255, scale=0.1, offset=-20, unit="degC")
        store.put(0, 0, 0, blob, {"variable": "air_temperature"}, xyz=True)
    layers = tmp_path / "layers.json"
    layers.write_text(json.dumps({"temperature": {
        "dataset": "weather", "dataset_release": "fixture-1", "title": "Temperature",
        "dimensions": {"variable": "air_temperature"}, "formats": ["png", "webp"],
        "bounds": [-180, -85, 180, 85], "portrayal": {"unit": "degC", "palette": [[-20, "#000000"], [0, "#ffffff"]]},
        "catalog": {"enabled": True, "priority": 10}
    }}))
    monkeypatch.setattr(service, "DATA_DIR", data)
    monkeypatch.setattr(service, "CACHE_DIR", cache)
    monkeypatch.setattr(service, "LAYERS_FILE", layers)
    return TestClient(service.app), cache


def test_discovery_render_cache_and_conditionals(tmp_path, monkeypatch):
    client, cache = configured_service(tmp_path, monkeypatch)
    html = client.get("/", headers={"Accept": "text/html"}).text
    assert "DataTiles · direct NetCDF delivery" in html
    assert "location.protocol==='file:'" in html
    assert "Start the demo server at http://127.0.0.1:8080" in html
    assert client.get("/", headers={"Accept": "application/json"}).json()["version"] == service.SERVER_VERSION
    assert client.get("/healthz").status_code == 200
    assert client.get("/readyz").status_code == 200
    listing = client.get("/maps").json()["layers"]
    assert listing[0]["dataset"] == "weather"
    assert client.get("/maps/temperature").json()["portrayalDigest"]
    tilejson = client.get("/maps/temperature/tilejson.json").json()
    assert tilejson["tilejson"] == "3.0.0"
    assert tilejson["datatiles:representations"]["client"]["mediaTypes"] == ["application/vnd.datatiles.dnt1"]
    assert client.get("/maps/temperature/legend.json").json()["unit"] == "degC"
    assert client.get("/maps/temperature/legend.png").content.startswith(b"\x89PNG")

    scientific = client.get("/api/datasets/weather/tiles/0/0/0", params={"variable": "air_temperature"})
    assert scientific.status_code == 200
    assert scientific.content.startswith(b"DNT1")
    assert client.get("/api/datasets/weather/tiles/0/0/0", params={"variable": "air_temperature"},
                      headers={"If-None-Match": scientific.headers["etag"]}).status_code == 304

    rendered = client.get("/maps/temperature/0/0/0.png")
    assert rendered.status_code == 200
    assert rendered.content.startswith(b"\x89PNG")
    assert "immutable" in rendered.headers["cache-control"]
    assert any(cache.rglob("*.png"))
    assert client.get("/maps/temperature/0/0/0.png", headers={"If-None-Match": rendered.headers["etag"]}).status_code == 304
    assert "datatiles_cache_hits" in client.get("/metrics").text


def test_api_rejects_unknown_layers_formats_and_dimensions(tmp_path, monkeypatch):
    client, _ = configured_service(tmp_path, monkeypatch)
    assert client.get("/maps/missing").status_code == 404
    assert client.get("/maps/temperature/0/0/0.jpg").status_code == 406
    # Compact fixed-dimension layer definitions do not expose arbitrary query axes.
    assert client.get("/maps/temperature/0/0/0.png?valid_time=latest").status_code == 400


def test_configured_netcdf_archive_serves_numeric_tiles(tmp_path, monkeypatch):
    xr = __import__("xarray")
    np = __import__("numpy")
    root = tmp_path / "netcdf"
    frame = root / "wrf5" / "d01" / "archive" / "2026" / "09" / "07" / "wrf5_d01_20260907Z1200.nc"
    frame.parent.mkdir(parents=True)
    dataset = xr.Dataset(
        {"T2C": (("time", "latitude", "longitude"), np.array([[[1, 2], [3, 4]]], dtype="float32"),
                  {"units": "degC"}),
         "SECRET": (("time", "latitude", "longitude"), np.zeros((1, 2, 2), dtype="float32"))},
        coords={"time": [0], "latitude": [-85.0, 85.0], "longitude": [-170.0, 170.0]},
    )
    dataset.to_netcdf(frame)
    products = tmp_path / "netcdf-products.json"
    products.write_text(json.dumps({"wrf5": {"variables": ["T2C"]}}), encoding="utf-8")
    monkeypatch.setattr(service, "NETCDF_ROOT", root)
    monkeypatch.setattr(service, "NETCDF_PRODUCTS_FILE", products)
    monkeypatch.setattr(service, "NETCDF_TILE_SIZE", 8)
    client = TestClient(service.app)

    listing = client.get("/api/netcdf")
    assert listing.status_code == 200
    assert listing.json()["products"] == [{"id": "wrf5", "variables": ["T2C"], "domains": ["d01"]}]
    latest = client.get("/api/netcdf/wrf5/d01/frames")
    assert latest.status_code == 200
    assert latest.json() == {"product": "wrf5", "domain": "d01", "date": "20260907", "frames": ["20260907Z1200"]}
    assert client.get("/api/netcdf/wrf5/d01/frames", params={"date": "20260907"}).json()["frames"] == ["20260907Z1200"]
    response = client.get("/api/netcdf/wrf5/d01/20260907Z1200/tiles/0/0/0", params={"variable": "T2C"})
    assert response.status_code == 200
    decoded = decode_numeric_tile(response.content)
    assert decoded.shape == (8, 8) and decoded.unit == "degC"
    assert set(decoded.values) == {1.0, 2.0, 3.0, 4.0}
    assert response.headers["datatiles-source-crs"] == "EPSG:4326"
    assert "nearest-neighbour" in response.headers["datatiles-algorithm"]
    assert client.get(response.request.url, headers={"If-None-Match": response.headers["etag"]}).status_code == 304
    assert client.get("/api/netcdf/wrf5/d01/20260907Z1200/tiles/0/0/0", params={"variable": "SECRET"}).status_code == 404
    assert client.get("/api/netcdf/wrf5/d01/not-a-time/tiles/0/0/0", params={"variable": "T2C"}).status_code == 422
    plain = client.get("/api/netcdf/wrf5/d01/20260907Z1200/tiles/0/0/0",
                       params={"variable": "T2C", "compression": "none"})
    assert plain.status_code == 200 and decode_numeric_tile(plain.content).shape == (8, 8)


def test_netcdf_fill_values_are_masked_at_float32_precision(tmp_path, monkeypatch):
    xr = __import__("xarray")
    np = __import__("numpy")
    root = tmp_path / "netcdf"
    frame = root / "aiq3" / "d03" / "archive" / "2026" / "12" / "04" / "aiq3_d03_20261204Z1300.nc"
    frame.parent.mkdir(parents=True)
    stored_fill = float(np.float32(1e37))  # 9.999999933815813e36, a float32 fill widened to float64
    declared_fill = 9.99999993e36  # differs from stored_fill in float64, equal in float32
    values = np.array([[[0.25, stored_fill], [0.75, np.nan]]], dtype="float64")
    xr.Dataset(
        {"sfconc": (("time", "latitude", "longitude"), values, {"units": "1"})},
        coords={"time": [0], "latitude": [-85.0, 85.0], "longitude": [-170.0, 170.0]},
    ).to_netcdf(frame, encoding={"sfconc": {"_FillValue": declared_fill}})
    products = tmp_path / "netcdf-products.json"
    products.write_text(json.dumps({"aiq3": ["sfconc"]}), encoding="utf-8")
    monkeypatch.setattr(service, "NETCDF_ROOT", root)
    monkeypatch.setattr(service, "NETCDF_PRODUCTS_FILE", products)
    monkeypatch.setattr(service, "NETCDF_TILE_SIZE", 8)
    response = TestClient(service.app).get("/api/netcdf/aiq3/d03/20261204Z1300/tiles/0/0/0",
                                           params={"variable": "sfconc"})
    assert response.status_code == 200
    assert response.headers["datatiles-nodata-rule"] == "non-finite-outside-extent-or-cf-fill-equal-at-float32-v1"
    assert "DataTiles-Nodata-Rule" in response.headers["access-control-expose-headers"]
    decoded = decode_numeric_tile(response.content)
    valid = {value for value in decoded.values if value != decoded.nodata}
    assert valid == {0.25, 0.75}
    assert decoded.nodata in decoded.values


def test_if_none_match_accepts_lists_weak_validators_and_wildcard(tmp_path, monkeypatch):
    client, _ = configured_service(tmp_path, monkeypatch)
    url = "/api/datasets/weather/tiles/0/0/0"
    etag = client.get(url, params={"variable": "air_temperature"}).headers["etag"]
    for header in (f'"other", {etag}', f"W/{etag}", "*"):
        response = client.get(url, params={"variable": "air_temperature"}, headers={"If-None-Match": header})
        assert response.status_code == 304, header
    assert client.get(url, params={"variable": "air_temperature"},
                      headers={"If-None-Match": '"other"'}).status_code == 200


def test_cache_coalescing_locks_are_bounded():
    first = service._cache_lock("0" * 64)
    assert first is service._cache_lock("0" * 64)
    assert len({id(service._cache_lock(f"{index:064x}")) for index in range(5000)}) <= service.CACHE_LOCK_STRIPES


def test_netcdf_frame_discovery_is_day_scoped(tmp_path, monkeypatch):
    root = tmp_path / "netcdf"
    archive = root / "wrf5" / "d02" / "archive"
    for stamp in ("20251231Z0000", "20251231Z0100", "20260101Z0000"):
        day = archive / stamp[:4] / stamp[4:6] / stamp[6:8]
        day.mkdir(parents=True, exist_ok=True)
        (day / f"wrf5_d02_{stamp}.nc").write_bytes(b"")
    (archive / "2026" / "01" / "01" / "wrf5_d02_20260102Z0000.nc").write_bytes(b"")  # misplaced day
    (archive / "2026" / "01" / "01" / "other_d02_20260101Z0100.nc").write_bytes(b"")  # foreign product
    (archive / "2026" / "01" / "02").mkdir()  # newest day directory is empty
    (archive / "0000" / "00" / "00").mkdir(parents=True)  # invalid calendar directory
    (root / "wrf5" / "domains").mkdir()  # no archive directory: not a domain
    (root / "wrf5" / "history-only" / "history").mkdir(parents=True)
    products = tmp_path / "netcdf-products.json"
    products.write_text(json.dumps({"wrf5": ["T2C"]}), encoding="utf-8")
    monkeypatch.setattr(service, "NETCDF_ROOT", root)
    monkeypatch.setattr(service, "NETCDF_PRODUCTS_FILE", products)
    client = TestClient(service.app)

    assert client.get("/api/netcdf").json()["products"] == [{"id": "wrf5", "variables": ["T2C"], "domains": ["d02"]}]
    assert client.get("/api/netcdf/wrf5/d02/frames").json() == {
        "product": "wrf5", "domain": "d02", "date": "20260101", "frames": ["20260101Z0000"]}
    assert client.get("/api/netcdf/wrf5/d02/frames", params={"date": "20251231"}).json()["frames"] == [
        "20251231Z0000", "20251231Z0100"]
    assert client.get("/api/netcdf/wrf5/d02/frames", params={"date": "20240101"}).json()["frames"] == []
    assert client.get("/api/netcdf/wrf5/d02/frames", params={"date": "20260230"}).status_code == 422
    assert client.get("/api/netcdf/wrf5/d02/frames", params={"date": "2026-01-01"}).status_code == 422
    assert client.get("/api/netcdf/wrf5/domains/frames").status_code == 404
    assert client.get("/api/netcdf/ww33/d02/frames").status_code == 404
    assert service.latest_archive_date(root, "wrf5", "d02", max_days=1) is None


def test_runtime_configuration_overrides_netcdf_root(tmp_path, monkeypatch):
    alternative = tmp_path / "alternative"
    (alternative / "wrf5" / "d09" / "archive").mkdir(parents=True)
    products = tmp_path / "netcdf-products.json"
    products.write_text(json.dumps({"wrf5": ["T2C"]}), encoding="utf-8")
    runtime = tmp_path / "runtime.json"
    monkeypatch.setattr(service, "NETCDF_ROOT", tmp_path / "missing")
    monkeypatch.setattr(service, "NETCDF_PRODUCTS_FILE", products)
    monkeypatch.setattr(service, "RUNTIME_CONFIG_FILE", runtime)
    client = TestClient(service.app)
    assert client.get("/api/netcdf").json()["products"][0]["domains"] == []
    runtime.write_text(json.dumps({"netcdf_root": str(alternative)}), encoding="utf-8")
    assert client.get("/api/netcdf").json()["products"][0]["domains"] == ["d09"]
    runtime.write_text(json.dumps({"netcdf_root": "relative/path"}), encoding="utf-8")
    assert client.get("/api/netcdf").status_code == 503
    assert client.get("/readyz").status_code == 503

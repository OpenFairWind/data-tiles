"""Read-only, on-demand DNT1 tiling of configured NetCDF archives."""
from __future__ import annotations

import json
import math
import os
import re
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import numpy as np

from datatiles.numeric import encode_numeric_tile

SOURCE_CRS = "EPSG:4326"
OUTPUT_CRS = "EPSG:3857"
RESAMPLING = "nearest-neighbour-at-Web-Mercator-pixel-centres-v1"
#: Cells that are non-finite, outside the source extent, or equal to a declared CF
#: ``_FillValue``/``missing_value`` after both are rounded to float32 become nodata.
#: Float32 comparison tolerates archives whose float64 variables carry a fill
#: written at float32 precision (for example 9.999999933815813e36 against a
#: declared 9.99999993e36); output tiles are float32, so finer distinctions are lost anyway.
NODATA_RULE = "non-finite-outside-extent-or-cf-fill-equal-at-float32-v1"
DEFAULT_NODATA = -3.4028234663852886e38
TOKEN_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")
STAMP_RE = re.compile(r"^\d{8}Z\d{4}$")
DATE_RE = re.compile(r"^\d{8}$")
YEAR_RE = re.compile(r"^\d{4}$")
MONTH_DAY_RE = re.compile(r"^\d{2}$")
MAX_LATEST_DAY_PROBES = 366


class NetCDFTileError(ValueError):
    """A safe, client-visible NetCDF archive or tiling error."""


@dataclass(frozen=True)
class NetCDFTile:
    body: bytes
    source: Path
    variable: str
    unit: str | None
    source_shape: tuple[int, int]


def _declared_fills(da) -> np.ndarray:
    """Return the finite CF fill and missing values of ``da`` as float32.

    xarray moves the attributes it applies while decoding into ``encoding``;
    values it could not match remain in the data, so both places are read.
    """
    found: list[float] = []
    for mapping in (da.attrs, da.encoding):
        for name in ("_FillValue", "missing_value"):
            raw = mapping.get(name)
            if raw is None:
                continue
            try:
                values = np.asarray(raw, dtype=np.float64).ravel()
            except (TypeError, ValueError):
                continue
            found.extend(float(value) for value in values if np.isfinite(value))
    with np.errstate(over="ignore"):
        fills = np.asarray(sorted(set(found)), dtype=np.float64).astype(np.float32)
    return fills[np.isfinite(fills)]


def load_products(path: Path) -> dict[str, tuple[str, ...]]:
    """Load ``{product: [variables...]}`` or object-valued product entries."""
    if not path.exists():
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise NetCDFTileError(f"invalid NetCDF product configuration: {exc}") from exc
    if not isinstance(raw, dict):
        raise NetCDFTileError("NetCDF product configuration must be a JSON object")
    products: dict[str, tuple[str, ...]] = {}
    for product, definition in sorted(raw.items()):
        _token(product, "product")
        variables = definition.get("variables") if isinstance(definition, dict) else definition
        if not isinstance(variables, list) or not variables:
            raise NetCDFTileError(f"product {product!r} must declare a non-empty variables list")
        if any(not isinstance(value, str) for value in variables):
            raise NetCDFTileError(f"product {product!r} variables must be strings")
        checked = tuple(_token(value, "variable") for value in variables)
        if len(set(checked)) != len(checked):
            raise NetCDFTileError(f"product {product!r} contains duplicate variables")
        products[product] = checked
    return products


def _token(value: str, label: str) -> str:
    if not isinstance(value, str) or not TOKEN_RE.fullmatch(value):
        raise NetCDFTileError(f"invalid {label}")
    return value


def archive_path(root: Path, product: str, domain: str, stamp: str) -> Path:
    """Resolve the normative archive layout without accepting path traversal."""
    product = _token(product, "product")
    domain = _token(domain, "domain")
    if not STAMP_RE.fullmatch(stamp):
        raise NetCDFTileError("time must use YYYYMMDDZhhmm")
    try:
        instant = datetime.strptime(stamp, "%Y%m%dZ%H%M")
    except ValueError as exc:
        raise NetCDFTileError("invalid calendar date or time") from exc
    return (root / product / domain / "archive" / f"{instant:%Y}" / f"{instant:%m}" /
            f"{instant:%d}" / f"{product}_{domain}_{stamp}.nc")


def _child_names(path: Path, pattern: re.Pattern[str]) -> list[str]:
    """Return matching entry names of one directory; unreadable directories yield none."""
    try:
        with os.scandir(path) as entries:
            return sorted(entry.name for entry in entries if pattern.fullmatch(entry.name))
    except OSError:
        return []


def archive_domains(root: Path, product: str) -> list[str]:
    """List domains of a product that contain an ``archive`` directory.

    Only the product directory is enumerated, so the cost is independent of the
    number of archived frames.
    """
    product = _token(product, "product")
    domains = []
    for name in _child_names(root / product, TOKEN_RE):
        try:
            if (root / product / name / "archive").is_dir():
                domains.append(name)
        except OSError:
            continue
    return domains


def _valid_day(year: str, month: str, day: str) -> bool:
    try:
        datetime(int(year), int(month), int(day))
    except ValueError:
        return False
    return True


def archive_day_frames(root: Path, product: str, domain: str, date: str) -> list[str]:
    """List correctly named frame stamps archived for one ``YYYYMMDD`` day.

    Exactly one day directory is enumerated, so a request has bounded cost
    regardless of archive depth.
    """
    product = _token(product, "product")
    domain = _token(domain, "domain")
    if not DATE_RE.fullmatch(date) or not _valid_day(date[:4], date[4:6], date[6:]):
        raise NetCDFTileError("date must be a valid YYYYMMDD calendar day")
    directory = root / product / domain / "archive" / date[:4] / date[4:6] / date[6:]
    pattern = re.compile(rf"^{re.escape(product)}_{re.escape(domain)}_(?P<stamp>{date}Z\d{{4}})\.nc$")
    stamps = []
    for name in _child_names(directory, pattern):
        stamp = pattern.fullmatch(name).group("stamp")
        try:
            if archive_path(root, product, domain, stamp).is_file():
                stamps.append(stamp)
        except (NetCDFTileError, OSError):
            continue
    return stamps


def latest_archive_date(root: Path, product: str, domain: str, *,
                        max_days: int = MAX_LATEST_DAY_PROBES) -> str | None:
    """Return the most recent ``YYYYMMDD`` day containing at least one frame.

    Year, month, and day directories are visited in descending order; at most
    ``max_days`` day directories are enumerated before giving up.
    """
    product = _token(product, "product")
    domain = _token(domain, "domain")
    base = root / product / domain / "archive"
    probes = 0
    for year in reversed(_child_names(base, YEAR_RE)):
        for month in reversed(_child_names(base / year, MONTH_DAY_RE)):
            for day in reversed(_child_names(base / year / month, MONTH_DAY_RE)):
                if not _valid_day(year, month, day):
                    continue
                if probes >= max_days:
                    return None
                probes += 1
                if archive_day_frames(root, product, domain, f"{year}{month}{day}"):
                    return f"{year}{month}{day}"
    return None


def _pixel_lon_lat(z: int, x: int, y: int, size: int) -> tuple[np.ndarray, np.ndarray]:
    if not 0 <= z <= 22 or not 0 <= x < 2**z or not 0 <= y < 2**z:
        raise NetCDFTileError("invalid WebMercatorQuad XYZ tile coordinate")
    pixels = np.arange(size, dtype=np.float64) + 0.5
    lon = ((x + pixels / size) / (2**z)) * 360.0 - 180.0
    mercator = math.pi * (1.0 - 2.0 * (y + pixels / size) / (2**z))
    lat = np.degrees(np.arctan(np.sinh(mercator)))
    return lon, lat


def _nearest(axis: np.ndarray, values: np.ndarray) -> np.ndarray:
    positions = np.searchsorted(axis, values)
    upper = np.clip(positions, 0, axis.size - 1)
    lower = np.clip(positions - 1, 0, axis.size - 1)
    return np.where(np.abs(values - axis[lower]) <= np.abs(axis[upper] - values), lower, upper)


def netcdf_tile(path: Path, variable: str, z: int, x: int, y: int, *, tile_size: int = 256,
                compression: str = "zlib") -> NetCDFTile:
    """Sample one configured CF-style rectilinear variable into a numeric DNT1 tile."""
    if not 8 <= tile_size <= 1024:
        raise NetCDFTileError("tile size must be between 8 and 1024")
    if compression not in {"none", "zlib"}:
        raise NetCDFTileError("compression must be none or zlib")
    try:
        import xarray as xr
    except ImportError as exc:  # pragma: no cover - exercised by deployment packaging
        raise RuntimeError("xarray and a NetCDF backend are required") from exc
    try:
        with xr.open_dataset(path, decode_cf=True) as dataset:
            if variable not in dataset.data_vars:
                raise NetCDFTileError(f"variable {variable!r} is not present in the source")
            da = dataset[variable]
            if "time" in da.dims:
                if da.sizes["time"] != 1:
                    raise NetCDFTileError("source variable must contain exactly one time value")
                da = da.isel(time=0)
            extra = [name for name in da.dims if name not in {"latitude", "longitude"}]
            if extra:
                raise NetCDFTileError("source variable has unsupported dimensions: " + ", ".join(extra))
            if not {"latitude", "longitude"}.issubset(da.dims):
                raise NetCDFTileError("source variable must use latitude and longitude dimensions")
            lat = np.asarray(dataset.coords["latitude"].values, dtype=np.float64)
            lon = np.asarray(dataset.coords["longitude"].values, dtype=np.float64)
            if lat.ndim != 1 or lon.ndim != 1 or not lat.size or not lon.size:
                raise NetCDFTileError("latitude and longitude must be non-empty one-dimensional coordinates")
            if not np.all(np.isfinite(lat)) or not np.all(np.isfinite(lon)):
                raise NetCDFTileError("latitude and longitude coordinates must be finite")
            lon = ((lon + 180.0) % 360.0) - 180.0
            lat_order, lon_order = np.argsort(lat), np.argsort(lon)
            lat, lon = lat[lat_order], lon[lon_order]
            values = np.asarray(da.transpose("latitude", "longitude").values, dtype=np.float64)
            values = values[lat_order, :][:, lon_order]
            source_shape = values.shape
            source_fills = _declared_fills(da)
            unit = str(da.attrs.get("units") or "").strip() or None
    except NetCDFTileError:
        raise
    except (OSError, ValueError, KeyError) as exc:
        raise NetCDFTileError(f"cannot read NetCDF source: {exc}") from exc

    pixel_lon, pixel_lat = _pixel_lon_lat(z, x, y, tile_size)
    sampled = values[np.ix_(_nearest(lat, pixel_lat), _nearest(lon, pixel_lon))]
    inside = ((pixel_lat[:, None] >= lat[0]) & (pixel_lat[:, None] <= lat[-1]) &
              (pixel_lon[None, :] >= lon[0]) & (pixel_lon[None, :] <= lon[-1]))
    valid = inside & np.isfinite(sampled)
    if source_fills.size:
        with np.errstate(over="ignore", invalid="ignore"):
            valid &= ~np.isin(sampled.astype(np.float32), source_fills)
    output = np.where(valid, sampled, DEFAULT_NODATA).astype(np.float32)
    body = encode_numeric_tile(output.ravel().tolist(), output.shape, dtype="float32", compression=compression,
                               nodata=DEFAULT_NODATA, scale=1.0, offset=0.0, unit=unit)
    return NetCDFTile(body, path, variable, unit, source_shape)

# WordPress plugin: DataTiles Weather Explorer

`datatiles-weather/` is an installable WordPress plugin (WordPress 7.0 or later, PHP 8.1 or later) that embeds an interactive weather map in posts and pages. Its interaction model follows the familiar pattern of public weather-visualisation sites: a layer menu, animated wind particles, isolines, a forecast timeline with playback, a model-domain selector, a point inspector with a point-forecast series, switchable display units, and a colour legend. Its code, palettes, and icons are original to this repository.

All portrayal MUST be performed in the browser. The plugin requests only `application/vnd.datatiles.dnt1` numeric tiles from the DataTiles server's direct NetCDF endpoint and MUST NOT request the server's `/maps/…` image tiles. The map engine is dependency-free; no third-party mapping library is bundled.

The output is uncertified numerical model data and MUST NOT be used for navigation or as a substitute for official forecasts or charts.

## Layout

| Path | Purpose |
|---|---|
| `datatiles-weather/datatiles-weather.php` | plugin header, asset registration, block, shortcode, privacy-policy text |
| `datatiles-weather/includes/settings.php` | Settings → DataTiles Weather page and input validation |
| `datatiles-weather/includes/catalogue.php` | validation of the layer catalogue (bundled or administrator-supplied JSON) |
| `datatiles-weather/includes/render.php` | markup and browser configuration shared by the block and the shortcode |
| `datatiles-weather/blocks/weather-map/` | `datatiles/weather-map` dynamic block (`block.json` API v3, build-free editor script) |
| `datatiles-weather/assets/catalogue.json` | default layers, variables, units, palettes, and isoline intervals |
| `datatiles-weather/assets/js/weather-core.js` | DOM-free geometry, palettes, units, isolines, discovery filtering (tested with `node --test`) |
| `datatiles-weather/assets/js/weather-data.js` | discovery, frame listing, DNT1 fetch, decode, and cache |
| `datatiles-weather/assets/js/weather-map.js` | canvas WebMercatorQuad map engine (pan, wheel/pinch zoom, keyboard) |
| `datatiles-weather/assets/js/weather-app.js` | user interface and client-side portrayal |
| `datatiles-weather/assets/js/vendor/datatiles-client.js` | byte-identical copy of [`plugins/common/datatiles-client.js`](../common/datatiles-client.js) |
| `build.py` | vendoring check/sync and deterministic installable archive |
| `tests/` | Node core tests and a PHP rendering harness, run by `tests/test_wordpress_plugin.py` |
| `dev/` | Docker Compose WordPress 7.1 development site with the plugin mounted read-only |

## Server requirements

The administrator configures the DataTiles server URL; the plugin ships with no default server. The server MUST:

- be the DataTiles Online Delivery server, version 1.3 or later, with direct NetCDF products configured (`DATATILES_NETCDF_ROOT`, `DATATILES_NETCDF_PRODUCTS`);
- allow the WordPress site origin in `DATATILES_CORS_ORIGINS`;
- be served over HTTPS when the WordPress site is, because browsers block mixed content.

Discovery follows the server: with version 1.4 the plugin reads products and `domains` from `GET /api/netcdf` and lists frames with `GET /api/netcdf/{product}/{domain}/frames[?date=YYYYMMDD]`; with version 1.3 it uses the inline `frames` of `GET /api/netcdf`. The timeline covers up to the configured number of days (default 7), starting at the current UTC day when the archive reaches it and otherwise ending at the most recent archived day. Tiles are requested from `GET /api/netcdf/{product}/{domain}/{time}/tiles/{z}/{x}/{y}?variable={name}`.

The bundled catalogue expects `wrf5` variables `U10M`, `V10M`, `T2C`, `SLP`, `RH2`, `CLDFRA_TOTAL`, `DELTA_RAIN` and `ww33` variable `hs`. A layer is shown only when the server declares its product, an archive domain, and every variable it needs. The demonstration configuration in [`demo/netcdf-archive`](../../demo/netcdf-archive/README.md) declares the first six `wrf5` variables, so Rain and Waves are hidden there.

## Client-side derivations

Every transformation applied to stored values is a display derivation, stated in the map's “About this layer” panel together with the server's `DataTiles-Algorithm`, `DataTiles-Source-CRS`, and `DataTiles-Output-CRS` response headers:

- **Palette.** Linear RGBA interpolation between catalogue stops expressed in the stored unit, sampled into a 1024-entry table; nodata cells are transparent. If the stored DNT1 unit differs from the catalogue unit, the legend and panel say so.
- **Wind.** Speed is `√(u² + v²)` per co-registered cell; direction is the meteorological “from” direction `atan2(−u, −v)`.
- **Declared valid range.** A catalogue layer MAY declare `validRange: [min, max]`; stored values outside it are treated as missing. The bundled Waves layer declares the source's CF `valid_min`/`valid_max` of [0, 100] m because the `ww33` land cells hold the NetCDF default fill value 9.97 × 10³⁶, which differs from the declared `_FillValue` and is therefore not masked by the server.
- **Display units.** Conversions (m/s → kt, km/h; °C → °F; hPa → inHg; m → ft) are offered only when the DNT1 header unit is recognised. Percentages are never rescaled; the cloud-fraction layer states that its source declares `%` but stores values in [0, 1].
- **Display smoothing.** Optional browser bilinear smoothing of coloured cells; switch it off to see cells as sampled.
- **Isolines.** Marching squares on every fourth tile pixel or coarser, with linear interpolation along cell edges; cells containing nodata are skipped.
- **Particles.** A visual cue whose screen displacement is proportional to the nearest stored vector; particles are not trajectories. They are off for visitors who request reduced motion.
- **Point inspection.** Values are read from the stored cell under the cursor at the current data zoom and reported with their DNT1 tile and pixel address.

The data zoom is `floor(map zoom + 0.3)`, capped by the “Maximum data zoom” setting; deeper map zooms enlarge those numeric tiles rather than requesting finer ones.

## Embedding behaviour

The map is styled with CSS container queries, so its compact layout (collapsed layer menu, no zoom buttons) follows the width of the block, not of the window. Inside a scrolling page the map uses cooperative gestures: the mouse wheel and one-finger touch scroll the page, while Ctrl/⌘ + wheel zooms and two fingers pan and zoom; a hint explains this when needed. In full-screen mode direct gestures apply. On local and development sites (`WP_ENVIRONMENT_TYPE`), asset URLs carry the file modification time so that edits bypass browser caches; modules imported by `weather-app.js` are not versioned individually.

## Local WordPress development site

Docker Desktop is required. From the repository root:

```bash
DATATILES_SERVER_URL=https://datatiles.example.org plugins/wordpress/dev/setup.sh
```

The script creates `plugins/wordpress/dev/.env` (ignored by Git) with generated database and administrator credentials, starts MariaDB 11 and `wordpress:7.1.5-php8.3-apache` on `http://localhost:8088`, installs WordPress with WP-CLI, activates the plugin from the repository (mounted read-only, so edits apply on reload), stores the server URL, and creates two pages: `/weather/` (block) and `/weather-shortcode/` (shortcode). The server URL is recorded only in `.env` and the site's settings, never in the plugin. Re-running the script reuses the existing site. Stop it with `docker compose -f plugins/wordpress/dev/compose.yaml stop`, or remove it and its volumes with `down -v`.

## Install, build, and test

```bash
python plugins/wordpress/build.py
python plugins/wordpress/build.py --check --zip dist/datatiles-weather.zip
```

The first command refreshes the vendored decoder; the second verifies it and writes an installable archive with fixed timestamps, so repeated builds are byte-identical. Upload the archive under Plugins → Add New → Upload, or copy `datatiles-weather/` to `wp-content/plugins/`. Then open Settings → DataTiles Weather, enter the server URL, and insert the “DataTiles Weather Map” block or the shortcode:

```text
[datatiles_weather layer="wind" lat="40.8" lon="14.25" zoom="6" height="620" domain="d01" particles="true"]
```

`time="YYYYMMDDZhhmm"` selects an initial frame when it is listed. Out-of-range or malformed attributes fall back to the site settings.

```bash
python -m pytest tests/test_wordpress_plugin.py
```

The suite checks vendoring, version synchronisation, the absence of image-tile and HTML-injection paths in the browser code, the absence of a hard-coded server address, PHP syntax, PHP rendering and catalogue validation through a WordPress stand-in (`tests/render-harness.php`), the Node core tests including decoding of a DNT1 tile encoded by `datatiles.numeric`, and archive determinism. PHP- and Node-dependent tests are skipped when those interpreters are absent. The tests do not run a WordPress installation or a browser. The plugin was additionally checked manually on the development site (WordPress 7.1.5, PHP 8.3, Twenty Twenty-Five theme) against a DataTiles 1.4 server: activation, the settings page and its validation errors, block insertion and inspector controls in the editor, the block and shortcode pages, all seven bundled layers (Rain loaded without errors; the inspected frame and area were dry, which its palette renders transparent), playback, picking, unit switching, the provenance panel, cooperative gestures, and the compact layout.

## Privacy

Visitors' browsers contact the configured DataTiles server and, if enabled, the basemap provider (default OpenStreetMap standard tiles, subject to the OpenStreetMap Tile Usage Policy). The plugin sets no cookies, stores preferred display units in local storage, and registers suggested privacy-policy text.

## Limitations

- Only rectilinear, single-time NetCDF variables accepted by the server's direct NetCDF endpoint are supported; DataTiles containers served by `/api/datasets` are not yet supported.
- Isoline labels are placed per tile and may repeat; no isoline joining across tiles is attempted.
- The block editor shows a placeholder, not a live map.

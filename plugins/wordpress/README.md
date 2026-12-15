# WordPress plugin: DataTiles Weather Explorer

`datatiles-weather/` is an installable WordPress plugin (WordPress 7.0 or later, PHP 8.1 or later) that embeds an interactive weather map in posts and pages. Its interaction model follows the familiar pattern of public weather-visualisation sites: a layer menu, animated wind particles, isolines, a forecast timeline with playback, automatic nesting of model domains, optional interpolation when zooming, a point inspector with a point-forecast series, switchable display units, and a colour legend. Its code, palettes, and icons are original to this repository.

All portrayal MUST be performed in the browser. The plugin requests only `application/vnd.datatiles.dnt1` numeric tiles from the DataTiles server's direct NetCDF endpoint and MUST NOT request the server's `/maps/…` image tiles. The map engine is dependency-free; no third-party mapping library is bundled.

The output is uncertified numerical model data and MUST NOT be used for navigation or as a substitute for official forecasts or charts.

## Layout

| Path | Purpose |
|---|---|
| `datatiles-weather/datatiles-weather.php` | plugin header, asset registration, block, shortcode, privacy-policy text |
| `datatiles-weather/includes/settings.php` | Settings → DataTiles Weather page and input validation |
| `datatiles-weather/includes/catalogue.php` | validation of the layer catalogue (bundled or administrator-supplied JSON) |
| `datatiles-weather/includes/stations.php` | weather-station proxy: station discovery, snapshot retrieval, normalisation, caching, REST route |
| `datatiles-weather/includes/relay.php` | optional relay of discovery, frame and DNT1 tile requests through the WordPress site |
| `datatiles-weather/includes/demo.php` | demo page with the default demonstrator, created on request from the settings page |
| `datatiles-weather/includes/render.php` | markup and browser configuration shared by the block and the shortcode |
| `datatiles-weather/blocks/weather-map/` | `datatiles/weather-map` dynamic block (`block.json` API v3, build-free editor script) |
| `datatiles-weather/assets/catalogue.json` | default models (domains and native zooms), layers, variables, units, palettes, and isoline intervals |
| `datatiles-weather/assets/js/weather-core.js` | DOM-free geometry, palettes, units, isolines, discovery filtering (tested with `node --test`) |
| `datatiles-weather/assets/js/weather-data.js` | discovery, frame listing, DNT1 fetch, decode, and cache |
| `datatiles-weather/assets/js/weather-mosaic.js` | DOM-free domain selection, source-tile addressing, nearest/bilinear resampling, coverage memory |
| `datatiles-weather/assets/js/weather-theme.js` | light/dark resolution following the portal (selectors, page background, system preference) |
| `datatiles-weather/assets/js/weather-stations.js` | station loading and the DOM-free selection of observed samples (tested with `node --test`) |
| `datatiles-weather/assets/js/weather-map.js` | canvas WebMercatorQuad map engine (pan, wheel/pinch zoom, keyboard) |
| `datatiles-weather/assets/js/weather-app.js` | user interface and client-side portrayal |
| `datatiles-weather/assets/js/vendor/datatiles-client.js` | byte-identical copy of [`plugins/common/datatiles-client.js`](../common/datatiles-client.js) |
| `build.py` | vendoring check/sync and deterministic installable archive |
| `tests/` | Node core, mosaic and station tests and a PHP rendering harness, run by `tests/test_wordpress_plugin.py` |
| `dev/` | Docker Compose WordPress 7.1 development site with the plugin mounted read-only |

## Server requirements

The administrator configures the DataTiles server URL; the plugin ships with no default server. The URL must be absolute `http` or `https`, may name a host or an IPv4/IPv6 address with any port (for example `http://193.205.230.6:8300`) and a path, and must not contain credentials, a query or a fragment; WordPress's `wp_http_validate_url()` is not used for it, because it admits only ports 80, 443 and 8080. The server MUST:

- be the DataTiles Online Delivery server, version 1.3 or later, with direct NetCDF products configured (`DATATILES_NETCDF_ROOT`, `DATATILES_NETCDF_PRODUCTS`);
- allow the WordPress site origin in `DATATILES_CORS_ORIGINS`;
- be served over HTTPS when the WordPress site is, because browsers block mixed content.

The last two requirements do not apply when the optional relay is enabled (see [Relay through WordPress](#relay-through-wordpress)); the server must then be reachable from the WordPress host instead.

When the server sits behind a [DataTiles Portal](../../portal/README.md) that requires keys, enter the portal key under **Settings → DataTiles Weather → API key**. The plugin sends it in the `X-API-Key` header of every discovery, frame, and tile request; an empty field sends no key. Without the relay, the key is part of the page configuration, so every visitor can read it; with the relay it is added by the WordPress server and does not appear in pages. Request it in the portal for the WordPress site's origin (for example `https://meteo.uniparthenope.it`): the portal then refuses it in requests whose `Origin` or `Referer` names another site. The setting accepts only `dtk_` keys; an invalid value keeps the stored key and shows an error. When the server refuses discovery, the map's error message includes the server's explanation, for example that the key is bound to another site; a key bound to the production origin therefore does not work on a local development site.

Discovery follows the server: with version 1.4 the plugin reads products and `domains` from `GET /api/netcdf` and lists frames with `GET /api/netcdf/{product}/{domain}/frames[?date=YYYYMMDD]`; with version 1.3 it uses the inline `frames` of `GET /api/netcdf`. The timeline covers up to the configured number of days (default 7), starting at the current UTC day when the archive reaches it and otherwise ending at the most recent archived day. Tiles are requested from `GET /api/netcdf/{product}/{domain}/{time}/tiles/{z}/{x}/{y}?variable={name}`.

## Relay through WordPress

Settings → DataTiles Weather → **Relay through this site** (off by default) makes visitors' browsers request data from the WordPress site instead of the DataTiles server. It is intended for an HTTPS site with an HTTP-only DataTiles server (for example `https://meteo.uniparthenope.it` with a server on `http://<address>:8300`), a server reachable only from the WordPress host, or an API key that should not appear in public pages. Serving the DataTiles server over HTTPS, directly or behind a reverse proxy on the site's host, remains preferable when possible, because it keeps tile traffic off PHP.

The browser then uses the base `/wp-json/datatiles-weather/v1/relay` (or `index.php?rest_route=/datatiles-weather/v1/relay/…` with plain permalinks). The route `GET /wp-json/datatiles-weather/v1/relay/api/netcdf{path}` forwards exactly three request shapes to the configured server and answers 404 to anything else:

| Relayed path | Forwarded query | Upstream `Accept` |
|---|---|---|
| `/api/netcdf` | none | `application/json` |
| `/api/netcdf/{product}/{domain}/frames` | `date` (`YYYYMMDD`), if given | `application/json` |
| `/api/netcdf/{product}/{domain}/{time}/tiles/{z}/{x}/{y}` | `variable` (required) | `application/vnd.datatiles.dnt1` |

Path tokens are limited to letters, digits, `_` and `-`; image-tile paths (`/maps/…`) and other query parameters are never forwarded. The WordPress server adds the API key, if configured, and names the site in `Origin` and `Referer`, so a portal key bound to the site's origin is accepted; it forwards `If-None-Match`, follows no redirects, waits at most 15 s, and accepts at most 8 MiB per response. The response keeps the upstream status, body bytes, `Content-Type`, `ETag`, `Cache-Control` (default `public, max-age=60` when absent), `Last-Modified` and every `DataTiles-*` header, so decoding and provenance in the browser are unchanged; the relay never decodes, resamples or renders values. Because the bytes are served from the site's own origin, any media type other than JSON or DNT1 is replaced by `application/octet-stream`, and `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox` are added. Browser requests carry no cookies, so relayed responses are anonymous and cacheable by a page cache or CDN in front of the REST API. The provenance panel names the relay.

The bundled catalogue declares five models and fifteen layers:

| Model (product) | Domains (native data zoom) | Layers and variables |
|---|---|---|
| WRF (`wrf5`) | d01 (4), d02 (5), d03 (7) | Wind `U10M`/`V10M`, Temperature `T2C`, Pressure `SLP`, Humidity `RH2`, Clouds `CLDFRA_TOTAL`, Rain `DELTA_RAIN` |
| WaveWatch III (`ww33`) | d01 (4), d02 (6), d03 (7) | Waves `hs`, Wave period `period` |
| ROMS (`rms3`) | d03 (9) | Currents `uSurface`/`vSurface`, Sea temperature `tempSurface`, Salinity `saltSurface`, Sea level `zeta` |
| WaComM (`wcm3`) | d03 (9) | Water quality `sfconc` |
| `aiq3` | d03 (9) | Concentration `sfconc`, Class `class_predict` (categorical, sparse) |

The native data zoom of a domain is the WebMercatorQuad level whose pixel size is closest to the domain's grid spacing, `log2(360 / (256 · Δλ))` rounded, as surveyed from the server's grids (`wrf5` ≈ 0.11°, 0.054°, 0.011°; `ww33` ≈ 0.078°, 0.024°, 0.0085°; `rms3`, `wcm3` and `aiq3` ≈ 0.0027°). A layer is shown only when the server declares its product, an archive domain, and every variable it needs; domains that the server lists but the catalogue does not declare are used with the “Default native zoom” setting (default 7). The demonstration configuration in [`demo/netcdf-archive`](../../demo/netcdf-archive/README.md) declares the first six `wrf5` variables, so only those layers are offered there.

## Client-side derivations

Every transformation applied to stored values is a display derivation, stated in the map's “About this layer” panel together with the server's `DataTiles-Algorithm`, `DataTiles-Source-CRS`, and `DataTiles-Output-CRS` response headers:

- **Palette.** Linear RGBA interpolation (stepped for `categorical` layers) between catalogue stops expressed in the stored unit, sampled into a 1024-entry table; nodata cells are transparent. If the stored DNT1 unit differs from the catalogue unit, the legend and panel say so.
- **Wind.** Speed is `√(u² + v²)` per co-registered cell; direction is the meteorological “from” direction `atan2(−u, −v)`.
- **Declared valid range.** A catalogue layer MAY declare `validRange: [min, max]`; stored values outside it are treated as missing. The bundled Waves layer declares the source's CF `valid_min`/`valid_max` of [0, 100] m because the `ww33` land cells hold the NetCDF default fill value 9.97 × 10³⁶, which differs from the declared `_FillValue` and is therefore not masked by the server.
- **Display units.** Conversions (m/s → kt, km/h; °C → °F; hPa → inHg; m → ft) are offered only when the DNT1 header unit is recognised. Percentages are never rescaled; the cloud-fraction layer states that its source declares `%` but stores values in [0, 1].
- **Domain mosaic.** In automatic mode (the default, or `domain="auto"`) a model's domains are ordered from coarsest to finest. At data zoom `dz` the coarsest domain always participates, and each finer domain participates once `dz` exceeds the native zoom of the domain before it. Each participating domain is requested at `min(dz, native zoom)`, never deeper; finite values of a finer domain replace those of a coarser one cell by cell, without blending, and the header names the domain supplying the value at the view centre. Zooming into the Gulf of Naples with `wrf5` therefore shows d01, then d02 from data zoom 5, then d03 from data zoom 6, while areas outside d02 and d03 continue to show d01. A fixed domain (`domain="d02"`) uses that domain alone.
- **Interpolation when zooming.** Optional (site setting, block or shortcode attribute, and a visitor switch). Where a domain is enlarged beyond its native zoom, the displayed field is a bilinear interpolation of stored physical values, using the four nearest cells of the same source tile (tile edges are clamped); where any of those cells is missing, the nearest stored cell is shown, so no value is invented across nodata or coastlines. With interpolation off, stored cells are enlarged unchanged. Categorical layers are never interpolated. Isolines, particles and the colour field use the displayed field; point values never do.
- **Isolines.** Marching squares on every fourth tile pixel or coarser, with linear interpolation along cell edges; cells containing nodata are skipped.
- **Particles.** A visual cue whose screen displacement is proportional to the nearest stored vector; particles are not trajectories. They are off for visitors who request reduced motion.
- **Point inspection.** Values are read from the nearest stored cell of the finest participating domain that has a finite value there, at that domain's requested zoom, and reported with the domain, DNT1 tile and pixel address. They are never interpolated.

The data zoom is `floor(map zoom + 0.3)`, capped at 12; each domain is capped further at its native zoom. A domain tile found to contain no finite value is remembered, and its descendants are not requested from the domain's native zoom minus one upwards (for `sparse` layers, only the same tile), which avoids requesting areas outside a nested domain.

## Embedding behaviour

The map is a CSS size container and also observes its own box with a `ResizeObserver`, so its layout follows the block's width and height, not the window: below 720 px the layer menu collapses and the zoom buttons hide; below 440 px the brand, legend notes and credits are condensed; below 460 px of height the timeline is compacted and day labels and the point-forecast sparkline hide; below 320 px of height the legend hides. Timeline day labels are thinned to avoid overlap whenever the width changes, and the canvases, particles and picker are re-laid out. The map height is given in pixels (240–2000) or as a share of the browser window (`height="100vh"` fills the window height; window-relative heights are rendered in dynamic viewport units so that mobile browser toolbars are respected), or follows the width through an `aspect` ratio such as `16/9`; combined with the block's full-width alignment, `100vh` makes the map fill the window.

### Full screen

A full-screen button sits beside the layer menu and remains visible in compact layouts. By default (“Full-screen button: whole screen”) it uses the browser's Fullscreen API on the map element (with the WebKit-prefixed variant where needed). Where that API is unavailable, as on iPhone Safari, refused, as in an iframe without `allow="fullscreen"`, or does not answer within 1.2 s, as in some embedded browsers, and whenever the setting is “whole browser window”, the map is instead moved to `<body>` and fixed over the whole window above the WordPress admin bar, with a placeholder keeping the page layout and page scrolling locked. Escape or the same button restores the map to its place. In both modes the map fills the screen or window, the layout re-adapts to the new size, and direct gestures apply (wheel zoom and one-finger pan without the cooperative modifier). The button can be hidden under Appearance → Hidden controls.

### Appearance and day/night presets

Settings → DataTiles Weather → Appearance controls the theme mode, accent colour and the text colour on it, corner radius, panel opacity, interface scale, font family, aspect ratio, basemap blending, and which controls (title, layers, domain selector, legend, timeline, zoom, information, full screen) are shown; the non-navigation notice and attributions cannot be hidden. The same properties are CSS custom properties on `.dtw` (`--dtw-accent`, `--dtw-accent-fg`, `--dtw-radius`, `--dtw-font`, `--dtw-panel-alpha`, `--dtw-scale`) that a theme may override. Blocks and shortcodes accept `theme` and `accent` per instance.

The theme mode `auto` (default) follows the portal: it first matches the configured night and day selectors (by default common conventions such as `html.dark`, `[data-theme="dark"]`, `[data-bs-theme="dark"]` and `body.is-dark-theme`) against `<html>`, `<body>` and the map's ancestors; otherwise it uses the luminance of the nearest opaque ancestor background (dark below 0.25); otherwise the visitor's `prefers-color-scheme`. Changes of classes or data attributes on `<html>` or `<body>`, and of the system preference, are followed live. `system` follows only the visitor's system preference; `light` and `dark` are fixed. Portal scripts may also call `DataTilesWeather.setTheme("dark" | "light" | "auto" | null)` or dispatch `document.dispatchEvent(new CustomEvent("datatiles-weather:theme", {detail: "dark"}))`. The theme changes interface colours, isoline and particle strokes only; data palettes are unchanged. Inside a scrolling page the map uses cooperative gestures: the mouse wheel and one-finger touch scroll the page, while Ctrl/⌘ + wheel zooms and two fingers pan and zoom; a hint explains this when needed. In full-screen mode direct gestures apply. Asset URLs carry the plugin version and the file's modification time, so that updated files bypass browser caches. The modules imported by `weather-app.js` are registered under their own URLs, so the import map WordPress prints redirects each relative import to its versioned URL; a browser therefore cannot combine an updated `weather-app.js` with a cached, older dependency.

## Weather-station observations

Settings → DataTiles Weather → Weather stations lets the administrator overlay the weather stations of a sensor-network portal of the meteo@uniparthenope type (default `https://network.meteo.uniparthenope.it`; only `https` URLs are accepted). The overlay is off by default. When it is enabled, each map shows one marker per station; the shortcode attribute `stations="realtime" | "timeline" | "off"` overrides the site mode per instance. Only weather quantities are used: air temperature, relative humidity, pressure, wind speed and direction, and rain rate; air-quality cards published by the same stations are ignored.

Data path. Browsers never contact the portal (its responses carry no CORS headers, and visitors' addresses are not disclosed to it). They request `GET /wp-json/datatiles-weather/v1/observations?window=…&series=0|1` from the WordPress site, which:

1. discovers the stations from the portal home page's `pageConfig` JSON (identifier, name, position), cached for one hour, unless the administrator lists station identifiers explicitly;
2. retrieves, in parallel, the public snapshot `GET /api/public/station/{uuid}/snapshot?window=…` of each station (8 s time-out, 25 s for `72h` and `week`), each cached as a transient for 1 min (`hour`) to 15 min (`72h`, `week`), and a failed station for 1 min;
3. normalises each snapshot: position and ISO 8601 times are validated, markup is stripped from names, units are mapped to the catalogue's spellings (`C` → `degC`, `m/s` → `m s-1`, `deg` → `degree`, `mm/h` → `mm h-1`) without changing any value, the unit declared by the portal is retained as `sourceUnit`, and non-numeric values become `null`;
4. returns `{source, endpoint, window, retrieved, attribution, stations[], complete}`. A response missing any station has `complete: false`, is cached for only 60 s, and is sent with `Cache-Control: max-age=60`; the last complete result is kept for one day and is served, marked `stale`, while a WP-Cron event rebuilds the cache, provided it is no older than the window's cache lifetime and at least five minutes; an older copy is rebuilt within the request, so observations do not stop updating on sites where WP-Cron is disabled or cannot reach the site (as in the Docker development site), and concurrent requests receive the previous copy while one request rebuilds it.

Modes. In **real time** the marker shows each station's latest observation and is refreshed every 60–3600 s (default 120 s); a station whose last observation is older than three hours is drawn faded, and one without any value is drawn dashed. In **timeline** (historical) mode the map loads the past week of samples and the marker shows, for the forecast time selected on the timeline, the stored sample nearest that time, provided it lies within 1.5 times the station's median sampling interval (at least 30 min); otherwise the marker is shown without a value. Observed values are never interpolated in time or space, never blended with or used to correct the model field, and never resampled. The marker shows the quantity of the active layer (speed with a direction arrow for the WRF wind layer; pressure, humidity and rain rate for the corresponding layers; temperature otherwise) or a quantity fixed by the administrator, and is filled with the layer palette only when the observed unit equals the layer's stored unit. Clicking a station opens a card with all its latest or time-matched values, the model value stored at the station position for comparison, and a chart of the selected history window (`hour` to `week`); the chart line is broken at missing values and wherever consecutive samples are further apart than the matching tolerance, so gaps in the record are not bridged. The provenance panel records the portal, endpoint, retrieval time, mode, and that values are shown as reported, without quality control by this plugin.

Historical data older than one week require the portal's authenticated query API (bearer token with Browse and API rights) and are not implemented.

## Demo page

Settings → DataTiles Weather → **Demo page** creates, on request, a page titled “Weather map demo” holding the default demonstrator: an introductory paragraph, a full-width DataTiles Weather Map block with the wind layer and a height of `75vh`, whose initial view, domain, interpolation, particles and appearance follow the site settings, a short guide to the map's features, and the non-navigation notice. The page is created as a draft unless the administrator chooses “Published”, and is ordinary block content that can be edited or deleted. Only users who can manage options and publish pages can create it; the request is protected by a nonce. The settings page links to the most recently created demo page; creating another leaves earlier ones in place. Uninstalling the plugin forgets the page but does not delete it.

Maps aligned wide or full take their width from the theme: block themes widen aligned blocks with negative side margins, which the map's default `width: 100%` would otherwise turn into a sideways shift.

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

The first command refreshes the vendored decoder; the second verifies it and writes an installable archive with fixed timestamps, so repeated builds are byte-identical. Upload the archive under Plugins → Add New → Upload, or copy `datatiles-weather/` to `wp-content/plugins/`. When replacing an installed copy, confirm “Replace current with uploaded” and check the version shown under Plugins; if the old settings page persists, the site may hold a second copy of the plugin in another folder or serve stale PHP from OPcache (reload PHP-FPM or the web server). Then open Settings → DataTiles Weather, enter the server URL, and insert the “DataTiles Weather Map” block or the shortcode:

```text
[datatiles_weather layer="wind" lat="40.8" lon="14.25" zoom="6" height="620" domain="auto" interpolate="true" theme="auto" particles="true"]
```

`time="YYYYMMDDZhhmm"` selects an initial frame when it is listed; `aspect="16/9"` replaces the fixed height; `accent="#0a84ff"` sets the accent colour. Out-of-range or malformed attributes fall back to the site settings.

```bash
python -m pytest tests/test_wordpress_plugin.py
```

The suite checks vendoring, version synchronisation, the absence of image-tile and HTML-injection paths in the browser code, the absence of a hard-coded server address, PHP syntax, PHP rendering and catalogue validation through a WordPress stand-in (`tests/render-harness.php`), appearance, theme and interpolation configuration, the demo page's block markup and the configuration of its map, the demo-page access checks and uninstall behaviour, the full-width alignment rule, the relay through the stand-in (allowlisted paths and query parameters, refusal of image-tile and traversal paths, header filtering and media-type restriction, server-side API key and origin, conditional requests, verbatim bytes, the disabled route returning 404, and the client configuration without the key), the station proxy through the stand-in (discovery and identifier validation, snapshot normalisation, unit mapping, dropping of air-quality cards, partial results, transient caching, the disabled route returning 404, settings sanitisation, and the shortcode `stations` attribute), a check that no browser module addresses the portal, the Node core, mosaic and station tests (relay URLs with pretty and plain permalinks; nearest-sample selection without interpolation, tolerance, missing values, marker quantity and unit compatibility; domain participation, source-tile addressing, nearest and bilinear resampling with nodata fallback, coverage memory, model resolution, stepped palettes, theme luminance) including decoding of a DNT1 tile encoded by `datatiles.numeric`, and archive determinism. PHP- and Node-dependent tests are skipped when those interpreters are absent. The tests do not run a WordPress installation or a browser. The plugin was additionally checked manually on the development site (WordPress 7.1.5, PHP 8.3, Twenty Twenty-Five theme) against a DataTiles 1.4 server: activation, the settings page and its validation errors, block insertion and inspector controls in the editor, the block and shortcode pages, all seven bundled layers (Rain loaded without errors; the inspected frame and area were dry, which its palette renders transparent), playback, picking, unit switching, the provenance panel, cooperative gestures, and the compact layout. After the multi-model change it was checked on the same site against all five models: every bundled layer of `wrf5`, `ww33`, `rms3`, `wcm3` and `aiq3` loaded and rendered (the sparse `aiq3` class layer shows isolated cells at data zoom 10); with `wrf5` centred on the Gulf of Naples the domain at the view centre changed from d01 (data zoom 4) to d02 (5) and d03 (6–8), while Madrid at data zoom 7 remained on interpolated d01; `ww33` changed from d01 (4) to d02 (5–6) and d03 (7–8); each domain was requested only up to its native zoom; the interpolation switch changed enlarged d01/d02 cells between bilinear and stored-cell display; the theme followed `body.is-dark-theme`, a dark page background, `DataTilesWeather.setTheme` and the `datatiles-weather:theme` event; and day labels, legend and timeline re-laid out when the container was resized to 360–400 px wide and 420 px high. The full-screen button was checked in an embedded browser whose Fullscreen API never settled the request: after the 1.2 s timeout the map switched to the full-window mode, filled 719 × 706 and 375 × 812 viewports with the button visible, used direct gestures, locked page scrolling, and returned to its place with Escape or the button. A map height of `100dvh` filled the window height. Entry into the browser's own full-screen mode was not exercised there. The demo-page handler was run on the same site as the administrator with a valid nonce, creating published and draft pages that redirected back to the settings page; the published page rendered its guide and a map 75% of the window high and, after the alignment fix, edge to edge in the full-width layout of Twenty Twenty-Five, while non-aligned maps kept the content width. The relay was checked on the same site against an HTTP-only DataTiles 1.4 server: discovery, frame listing and tiles were served through `/wp-json/datatiles-weather/v1/relay` and through the plain-permalink form; a relayed DNT1 tile was byte-identical to the direct response (same SHA-256 and `ETag`) with the same `DataTiles-*` headers; `If-None-Match` produced 304; image-tile and traversal paths were refused with 404; the map loaded 32 tiles with no request to the DataTiles server from the browser and no key in the page; a relayed tile took 0.12–0.24 s on that local site. A portal key bound to the production origin was refused for the development site's origin, as intended; acceptance of such a key from the production site was not exercised. The station overlay was checked on the same site against the live portal (eight stations): real-time markers coloured with the temperature palette, a station card comparing an observed 13.3 °C with the stored WRF d03 value of 14.3 °C at that position, the history chart with its window selector, wind arrows on the wind layer, faded and dashed markers for stations with old or no data, and timeline mode showing samples only for past frames. A cold `week` request for all stations took several seconds upstream. After the inline rebuild of outdated copies was added, observations on that site, where WP-Cron cannot reach itself, again followed the portal within the cache lifetime; in timeline mode every frame of the past week was matched to samples within minutes of its time, stations without recent data showed none, and future frames showed none; the partial-result handling was exercised when some stations timed out.

## Privacy

Visitors' browsers contact the configured DataTiles server (or, with the relay, the WordPress site, which forwards the requests so that the DataTiles server receives the site's address instead of visitors') and, if enabled, the basemap provider (default OpenStreetMap standard tiles, subject to the OpenStreetMap Tile Usage Policy). When the station overlay is enabled, browsers request observations from the WordPress site itself; the site retrieves them from the sensor-network portal, which therefore receives the site's address but not visitors' addresses. The plugin sets no cookies, stores preferred display units in local storage, and registers suggested privacy-policy text.

## Limitations

- Only rectilinear, single-time NetCDF variables accepted by the server's direct NetCDF endpoint are supported; DataTiles containers served by `/api/datasets` are not yet supported.
- Station observations are limited to the portal's public seven-day window; they are displayed as reported, without quality control, and implausible values can occur. Station discovery depends on the portal home page's embedded JSON and fails safely (no markers) if its structure changes; listing station identifiers in the settings avoids it. Parallel snapshot requests use the WordPress Requests library directly and therefore bypass `pre_http_request` and other HTTP API filters (the sequential fallback uses `wp_safe_remote_get`). Snapshot caching relies on transients; without a persistent object cache they are stored in the options table.
- With the relay, every tile request runs PHP on the WordPress host, adding load and latency (each map view requests dozens of tiles, more during playback); the relay applies no rate limit of its own, and the WordPress server's address counts against any per-client quota of the DataTiles server or portal. Relayed responses are not cached by the plugin; a page cache or CDN that honours `Cache-Control` is recommended.
- Isoline labels are placed per tile and may repeat; no isoline joining across tiles is attempted.
- The block editor shows a placeholder, not a live map.
- Interpolation uses neighbours within one source tile, so a faint seam can remain at enlarged source-tile edges; domain boundaries are abrupt by design (no blending of different models' values).
- Where a finer domain stores nodata (for example cells its land mask excludes) but a coarser domain stores a value, the coarser value remains visible, so coastlines can show the coarser grid.
- Domain participation is decided from the declared native zooms, not from the server's domain footprints; areas a finer domain does not cover are detected from tiles that contain no finite value.

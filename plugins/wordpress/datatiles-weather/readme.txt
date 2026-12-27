=== DataTiles Weather Explorer ===
Contributors: datatiles
Tags: weather, wind, forecast, map, scientific data
Requires at least: 7.0
Tested up to: 7.1
Requires PHP: 8.1
Stable tag: 0.4.9
License: Apache-2.0
License URI: https://www.apache.org/licenses/LICENSE-2.0

Interactive weather maps rendered in the visitor's browser from DataTiles DNT1 numeric tiles. Not for navigation.

== Description ==

DataTiles Weather Explorer adds a "DataTiles Weather Map" block and a `[datatiles_weather]` shortcode. Each map offers a layer menu grouped by model (WRF wind, temperature, pressure, humidity, clouds and rain; WaveWatch III waves; ROMS currents, sea temperature, salinity and sea level; WaComM and aiq3 water quality), animated wind and current particles, isolines, a forecast timeline with playback, automatic switching to finer nested model domains when zooming, optional interpolation when zooming, configurable appearance with light/dark presets that follow the hosting site, a full-screen mode (with a full-window fallback) and heights relative to the browser window, switchable display units, a point inspector with a point-forecast series, an "About this layer" provenance panel, and an optional overlay of weather-station observations (real time, or matched to the forecast timeline over the past week) relayed by the WordPress site from a meteo@uniparthenope-type sensor-network portal.

All portrayal is performed in the browser. The plugin requests only numeric `application/vnd.datatiles.dnt1` tiles from a DataTiles Online Delivery server's direct NetCDF endpoint (`/api/netcdf/{product}/{domain}/{time}/tiles/{z}/{x}/{y}?variable=…`) and never requests image tiles from it. Colour palettes, the wind-speed magnitude, isolines, unit conversions, the domain mosaic, interpolation and particle animation are client-side derivations declared in the provenance panel.

The output is uncertified numerical model data. It MUST NOT be used for navigation or as a substitute for official forecasts or charts.

= External services =

Visitors' browsers contact:

* the DataTiles server configured by the administrator (numeric data tiles and discovery JSON), with the optional API key the administrator entered in the X-API-Key header;
* if enabled, the configured context basemap provider (default: OpenStreetMap standard tiles, subject to the OpenStreetMap Tile Usage Policy, https://operations.osmfoundation.org/policies/tiles/).

If the administrator enables weather stations, the WordPress server (not the visitor's browser) requests the sensor-network portal configured in the settings (default https://network.meteo.uniparthenope.it): its home page, to discover stations, and the public snapshot of each station. The portal receives the site's address and user agent, not visitors' data.

If the administrator enables "Relay through this site", browsers request discovery, frame listings and numeric tiles from this WordPress site instead, and the site forwards them unchanged to the DataTiles server, which then receives the site's address rather than visitors'.

The DataTiles server (without the relay) and basemap provider receive the visitor's IP address, user agent and requested map area. The plugin sets no cookies; it stores preferred display units in the browser's local storage.

== Installation ==

1. Upload the `datatiles-weather` folder to `wp-content/plugins/` and activate it.
2. Open Settings → DataTiles Weather and enter the DataTiles server URL. The server must be version 1.3 or later, serve direct NetCDF products, and allow this site's origin in `DATATILES_CORS_ORIGINS`. An HTTPS site needs an HTTPS DataTiles server, unless "Relay through this site" is enabled; with the relay, the server must be reachable from the WordPress host and needs no CORS setting.
3. Optionally, under Settings → DataTiles Weather → Demo page, create a page with the default demonstrator (as a draft or published).
4. Insert the "DataTiles Weather Map" block, or the shortcode `[datatiles_weather layer="wind" lat="40.8" lon="14.25" zoom="6" height="620"]`.

== Frequently Asked Questions ==

= Why does the map show "no configured layer"? =

The bundled catalogue expects products `wrf5` (`U10M`, `V10M`, `T2C`, `SLP`, `RH2`, `CLDFRA_TOTAL`, `DELTA_RAIN`), `ww33` (`hs`, `period`), `rms3` (`uSurface`, `vSurface`, `tempSurface`, `saltSurface`, `zeta`), `wcm3` (`sfconc`) and `aiq3` (`sfconc`, `class_predict`). Layers whose product or variables the server does not declare are hidden. Supply your own catalogue JSON in the settings for other products.

= How does the map follow my theme's night mode? =

With the default "Follow the portal" mode it matches common dark-mode classes and data attributes on html or body (configurable under Appearance), then the page background colour, then the visitor's system setting. Scripts can call `DataTilesWeather.setTheme("dark")`.

= Does the plugin cache or proxy data? =

By default model tiles are not proxied: they flow directly from the DataTiles server to the browser and are cached only in browser memory for the page's lifetime. With "Relay through this site" they pass through the WordPress site unchanged and are not cached by the plugin; the upstream Cache-Control lets a page cache or CDN store them. Weather-station observations are proxied and cached by the WordPress site (transients of 1 to 15 minutes, depending on the window) through the REST route `/wp-json/datatiles-weather/v1/observations`.

= Can I use an HTTP-only DataTiles server on an HTTPS site? =

Yes, with "Relay through this site": browsers then request data from the WordPress site, which forwards only discovery, frame-listing and numeric-tile requests to the server and returns the responses unchanged. Every tile then passes through PHP, so serving the DataTiles server over HTTPS is still preferable where possible. With the relay, the API key stays on the WordPress server.

= Can the map show station data older than one week? =

Not yet. The overlay uses the portal's public snapshots, which cover at most the past week. Older data require the portal's authenticated query API, which the plugin does not implement.

== Changelog ==

= 0.4.9 =
* Optional weather-station observations (real time or matched to the forecast timeline), relayed and cached by this site.
* Optional "Relay through this site" for DataTiles requests, for HTTP-only or non-public servers behind an HTTPS site; the API key then stays on the server.
* The DataTiles server URL may use any port (for example :8300); previously only ports 80, 443 and 8080 were accepted.
* Every browser module is loaded with a versioned URL, so an update cannot mix new and cached files.
* A demo page with the default demonstrator can be created from the settings page.
* Maps aligned wide or full now span the theme's full width instead of being shifted sideways.

= 0.1.0 =
* Initial release.
* Optional DataTiles Portal API key, sent in the X-API-Key header; request it for the site's origin, because visitors can read it.

== Upgrade Notice ==

= 0.4.9 =
Adds weather stations, an optional relay and a demo page, accepts server URLs with any port, and fixes full-width maps.

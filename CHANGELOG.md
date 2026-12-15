# Changelog

## Unreleased — DataTiles Store 0.6.0

- adds the DataTiles Portal 0.1.0 (`portal/`), a responsive Flask/Bootstrap PWA front end and reverse proxy for the Online Delivery server. It provides a public OpenLayers browser that decodes and colours DNT1 tiles client-side with a stored-value cursor readout; `administrator` and `user` roles with a bootstrap `admin`; e-mail-only self-registration with single-use verification links, password reset, and optional Google, Microsoft Entra ID, or OpenID Connect sign-in; motivated API-key requests with administrator review, hashed storage, per-key quotas, and expiry; an API playground; per-class rate limits (key, portal UI, anonymous); batched request logging; a dashboard of latency percentiles, traffic, errors, upstream health, and host figures; request-log filtering and CSV export; an audit trail; a mail outbox for undelivered messages; and grouped settings for appearance (default meteo@uniparthenope palette and logo), authentication, e-mail, API policy, archive paths, and logging. Response bodies are forwarded unchanged;
- binds every portal API key requested through the portal to one website origin (fully qualified domain name, checked against `Origin` or else `Referer`) or one mobile application ID (checked against `X-App-Id`); a key used elsewhere receives `403 api_key_binding`, the signed-in owner may still test it in the playground, administrators can change bindings, and existing databases gain the columns on start. Adds administrator-set map-browser defaults (product, domain, variable, initial extent; default `wrf5`/`d01`/`T2C`), moves the base URL of e-mailed links to **Settings ▸ E-mail ▸ Links**, and adds `flask … portal` commands to create users, request and review keys, list keys, and read or set settings;
- adds administrator powers to the DataTiles Portal (0.2.0): role CRUD under **Administration ▸ Roles** with new permissions `roles.manage`, `keys.reveal`, and `users.impersonate` (built-in `administrator` and `user` roles cannot be renamed or deleted; holders without `*` grant only permissions and roles they hold); issuing active, optionally unbound keys for any user and editing a key's name, motivation, and binding; Fernet-encrypted storage of new API-key secrets under a separate key-encryption key (`PORTAL_KEY_ENCRYPTION_KEY` or `<state>/key-encryption-key`, new `cryptography` dependency), with eye and copy icons that fetch a complete key on demand through an audited, CSRF-protected, `no-store` `POST /admin/keys/{id}/secret` (keys issued earlier remain digest-only and are marked not recoverable); and audited impersonation of active users (`sudo -u`-like) with a banner, **Return to my account**, audit actors `<administrator> as <user>`, and no password changes meanwhile. Existing databases gain the `secret_encrypted` column on start;
- adds an optional API-key setting to the DataTiles Weather Explorer WordPress plugin, sent in `X-API-Key` with every discovery, frame, and tile request;
- masks direct-NetCDF cells that equal a declared CF `_FillValue` or `missing_value` at float32 precision, read from both the variable attributes and its xarray decoding encoding, and names the rule in a new `DataTiles-Nodata-Rule` response header (`non-finite-outside-extent-or-cf-fill-equal-at-float32-v1`). Previously the exact float64 comparison only read attributes, so float64 variables whose stored fill differs from the declaration in the last digits (for example Meteo@UniParthenope `aiq3` `sfconc`) were served with fill values such as `9.999999933815813e36` as data;
- lets the Online Delivery server (1.4.0) read an optional `DATATILES_RUNTIME_CONFIG` JSON file whose absolute `netcdf_root` overrides `DATATILES_NETCDF_ROOT` per request, and validates it in `/readyz`;
- adds the DataTiles Weather Explorer WordPress 7 plugin (`plugins/wordpress`): a dynamic block and `[datatiles_weather]` shortcode providing a layer menu, wind particles, isolines, forecast timeline and playback, model-domain selection, unit switching, point inspection with a point-forecast series, and a provenance panel, all portrayed in the browser from DNT1 numeric tiles of the direct NetCDF endpoint (server 1.3 inline frames or 1.4 per-day frame listings) without requesting image tiles; includes container-query layout, cooperative scroll/touch gestures, catalogue-declared valid ranges (used to mask the undeclared `ww33` land fill value), development cache-busting, a Docker Compose WordPress 7.1 development site, administrator settings with no default server, catalogue validation, a byte-identical vendored DNT1 decoder, a deterministic packaging script, Node/PHP regression tests, and CI syntax checks.
- extends the DataTiles Weather Explorer to multiple models (catalogue profile `datatiles-weather-catalogue-v2` with `models`, domains and native zooms; bundled layers for `wrf5`, `ww33`, `rms3`, `wcm3` and `aiq3`): automatic nesting of model domains while zooming (each domain requested only up to its native zoom; finer finite values replace coarser ones), optional bilinear interpolation of stored values when a domain is enlarged (with nearest-cell fallback at nodata; never for categorical layers or point values), stepped palettes for categorical layers, coverage memory for nested and sparse domains, size-container and `ResizeObserver` layout (width and height breakpoints, timeline label thinning, aspect-ratio option), administrator and per-instance appearance (theme, accent, radius, font, panel opacity, scale, hidden controls, basemap blending), light/dark presets that follow portal selectors, page background or system preference, a `DataTilesWeather.setTheme` API and `datatiles-weather:theme` event, and regression tests for the mosaic, interpolation, catalogue models and appearance configuration.
- adds a full-screen mode to the DataTiles Weather Explorer (Fullscreen API with a full-window fallback for browsers or iframes that lack or refuse it, or by configuration), an always-visible full-screen button, direct gestures while expanded, and map heights relative to the browser window (`20vh`–`100vh`).
- adds to the DataTiles Weather Explorer a settings-page action that creates a demo page (draft or published) with the default demonstrator, a full-width wind map following the site settings, a feature guide and the non-navigation notice, restricted to administrators who can publish pages and protected by a nonce; and fixes wide and full alignment, where the map's fixed `width: 100%` turned the theme's negative margins into a sideways shift;
- releases the DataTiles Weather Explorer plugin as 0.2.0 and fixes its server-URL validation, which used `wp_http_validate_url()` and therefore rejected servers on ports other than 80, 443 and 8080 (for example `:8300`) with “The DataTiles server URL must be an absolute http(s) URL”; the plugin now validates scheme, host, port, path and the absence of credentials, query and fragment itself.
- adds an optional relay to the DataTiles Weather Explorer: with “Relay through this site”, browsers request discovery, frame listings and DNT1 tiles from `/wp-json/datatiles-weather/v1/relay/api/netcdf…`, and WordPress forwards only those allowlisted requests to the configured server (adding the API key and the site's origin server-side), returning status, bytes, media type, validators, cache directives and `DataTiles-*` headers unchanged, with media-type restriction, `nosniff` and a sandboxing CSP. This allows an HTTP-only or non-public DataTiles server behind an HTTPS site and keeps the key out of pages; client URLs support plain permalinks; with PHP-harness and Node regression tests.
- adds an optional weather-station overlay to the DataTiles Weather Explorer: administrator settings (portal URL, real-time or timeline mode, refresh interval, history window, marker quantity, station list, attribution) and a shortcode `stations` attribute; a server-side REST proxy (`/wp-json/datatiles-weather/v1/observations`) that discovers stations of a meteo@uniparthenope-type sensor-network portal, retrieves their public snapshots in parallel, normalises units without changing values, drops air-quality quantities, and caches results with partial-result marking and stale-while-revalidate; markers with wind arrows, palette colouring only for matching units, station cards comparing observed and stored model values, history charts, and selection of the stored sample nearest the timeline time without interpolation; with PHP-harness and Node regression tests. Also rebuilds outdated observation copies in the request where WP-Cron does not run, breaks station charts at gaps in the record, reports the server's explanation when discovery is refused (for example an API key bound to another site), and versions every browser module through the WordPress import map so that an update cannot pair new and cached modules.
- bounds direct-NetCDF discovery in the Online Delivery server (1.4.0): `GET /api/netcdf` now reports configured products, variables, and archive `domains` instead of recursively globbing every archived frame, which exceeded the request timeout on multi-year hourly archives held on network file systems; the new `GET /api/netcdf/{product}/{domain}/frames?date=YYYYMMDD` enumerates exactly one day directory and, without `date`, returns the most recent populated day after at most 366 day-directory probes. The `frames` member of the discovery response is removed (breaking). The browser preview selects a day before listing frames;
- fixes installed console scripts (`datatiles-profile`, `datatiles-serve`, `datatiles-demo`, `datatiles-drm`, `datatiles-integrity`) silently discarding their results: logging was configured only under `__main__`, so entry-point invocations lost all `INFO` output. A shared configuration now routes informational records to standard output and warnings/errors to standard error for every entry point;
- fixes the scientific playground's integrity and commercial evidence panels, whose functions had been appended after `</html>` and were therefore displayed as page text and never defined; adds a regression check that every invoked loader is defined;
- escapes collection names, titles, and centre coordinates substituted into the playground template, derives the OpenAPI and `Server` versions from the package version, routes request logs through `logging`, converts unexpected handler faults into JSON `500` responses, and returns `404` instead of `400` when a requested `nautical-items` or `ports` vector variable is absent;
- hardens the Online Delivery server (1.3.0): FastAPI lifespan shutdown replaces the deprecated event hook, Pillow mode inference replaces the deprecated `mode` argument, admission time-outs are caught on Python 3.10, stacked DNT1 slices are rejected with `422` rather than failing during portrayal, cache coalescing uses a bounded striped-lock pool, and `If-None-Match` honours validator lists, weak validators, and `*`;
- prevents script injection through server- or NetCDF-supplied strings in the direct NetCDF preview and removes its large-array argument spread; the weather demo requests tiles only inside the importer-declared extent and zoom range and reports nodata cells explicitly on inspection;
- requires the locked byte count, as well as SHA-256, before the NetCDF demo acquisition reuses or installs a frame;
- corrects the Gaeta-to-Maratea reproducibility protocol, whose `data/config.json` workspace resolved the tracked `../../resources/ports.json` outside the repository; the documented workspace is now `data/gaeta-to-maratea/`, missing port resources fail with an explicit message, and the configuration binding of source locks is documented;
- corrects the documented cache lifetime of direct NetCDF responses (60 s) in the server guide.
- adds allowlisted, read-only DNT1 delivery directly from product/domain/date-partitioned NetCDF archives, including frame discovery, strict path validation, explicit CRS and nearest-neighbour derivation metadata, a file/HTTP-aware browser preview, regression coverage, and a checksum-locked Meteo@UniParthenope demonstration;
- adds the optional Online Delivery profile, scientific DNT1 and derived PNG/WebP delivery, TileJSON discovery, bounded multi-process/thread rendering, atomic portrayal caching, browser adapters, and Store served-preview integration;
- adds dependency-free GeoJSON, CSV, XML, GPX, and newline-delimited GeoJSON feature importers with deterministic WGS 84 tiling, TMS storage, checksums, provenance, validation, and fail-clean output;
- adds the supplied 1,140-feature `resources/ports.json` collection and integrates the ports inside the Gaeta-to-Maratea demonstration bounds as an unofficial, provenance-linked tiled-GeoJSON slice with client-side nautical portrayal;
- vendors Bootstrap 5.3.8 CSS/JavaScript for a responsive, locally served PWA shell;
- adds administrator-managed Store name, tagline, validated/normalized logo upload, and bounded Bootstrap colour, card, background, text, border, radius, shadow, and font settings;
- adds Bearer-authenticated logo API parity, dynamic branding in the PWA manifest, security validation, regression tests, and updated Store documentation/visual evidence.
- adds a hardened Docker/Gunicorn image, persistent-volume Docker Compose deployment, container operations documentation, and the Montella–Foster 2010 environmental-data cloud-storage citation in the stated historical lineage toward Zarr.
- fixes the complete CI matrix by installing the declared `integrity` and `drm` extras required by the Ed25519 and encrypted-package tests.
- adds an atomic `meteouniparthenope2datatiles.py` importer for local, HTTP(S), and OPeNDAP NetCDF sources, time-partitioned `.mbtiles` output, multi-model/domain slices, explicit nearest-neighbour provenance, checksums, and numeric DNT1 storage, with dedicated CI utility testing and inclusion in release component archives.
- extends the Meteo@UniParthenope importer with quoted-glob expansion, comma-separated variables, inclusive zoom ranges, resolution-derived domain selection, product/time filenames, default per-frame storage and explicit single-file storage; adds a reproducible checksum-registered zoom-10 U10M/V10M wind derivation centred on 40° N, 14° E.
- permits the provider-specific Meteo@UniParthenope command to inherit an omitted derived-dataset licence URI from the explicitly supplied source terms URI, while retaining separate mandatory source and derived licence expressions.
- makes repeated attachment of identical tile-level provenance idempotent, allowing an existing DataTiles frame to be safely extended with additional zooms or variables.
- adds a reproducible, checksum-registered zoom-10 `CLDFRA_TOTAL` portrayal centred on 40° N, 14° E, explicitly retaining the unresolved fraction-like values versus `%` source-unit declaration.
- derives an optimal Meteo@UniParthenope zoom range from NetCDF coordinate resolution and latitude when `--zoom` is omitted, records the selection algorithm and exact domain mapping, and standardizes Python command diagnostics on the `logging` framework instead of direct `print()` calls.
- adds a runnable `demo/weather` FastAPI and Leaflet application that discovers the generated WRF frame, serves exact DNT1 tiles, switches domains using importer metadata, provides variable selection and point inspection, and uses the reusable Leaflet DataTiles plugin for browser-side portrayal.
- replaces fine-domain-only weather pyramids with provenance-linked nested numeric mosaics: d02 is surrounded by d01 and d03 by d02, finite finer samples override nearest-neighbour coarser samples without boundary blending, and the ordered composition is explicit in coordinates, schemas, metadata, activities, and tile lineage.
- keeps weather-demo configuration discovery independent of the optional FastAPI server dependency so the dependency-free core test matrix can collect and exercise it.
- fixes server and Store CI/runtime dependency declarations for Starlette's `httpx2` test client and Authlib's Requests integration.
- aligns the Store image's default database, catalog, and branding paths with its writable non-root `/data` directories and adds a container-default regression check.
- revises the main, architecture, getting-started, profile, operations, examples, and documentation-index material for the Online Delivery server, including its complete endpoint surface, layer configuration, exact-dimension behavior, DNT1 portrayal limits, cache semantics, concurrency, observability, security, deployment, and scientific boundaries.
- adds a cross-document visual tour using the registered full scientific-playground and Store captures plus a newly executed OpenLayers Online Delivery client screenshot, with checksum-identified inputs, portrayal parameters, scientific boundaries, and regression coverage for the visual register.

## 0.20.0 — 2026-08-29

- consolidates revision-8 semantic, FAIR, integrity, commercial-policy, and immutable-release tables into the normative specification and synchronizes the HTTP/OpenAPI contract;
- corrects Store inspection of current revision-8 dimension, content, signature, and commercial-product columns and adds regression coverage using a real DataTiles container;
- replaces the Store's remote basemap preview with exact selected-slice retrieval and bounded client-side DNT1 portrayal while retaining explicit image-portrayal handling;
- adds Store architecture, access-gate, and preview-pipeline SVG figures plus verified catalog, scientific-preview, and agreement screenshots with provenance;
- aligns Store, demo, playground, utilities, tutorials, API documentation, release metadata, and visual registers with the revision-8 implementation.

## 0.19.0 — 2026-08-29

- advances the DataTiles schema to revision 8 with CF-first semantic variables, FAIR publication metadata, provenance, rights, optional integrity signatures, optional protected distribution, and immutable release identity;
- adds deterministic NetCDF, GRIB2, and Zarr scientific import utilities that preserve numeric DNT1 values and record source and conversion provenance;
- adds the optional Flask/SQLAlchemy DataTiles Store PWA, API, authentication, agreement enforcement, provider-neutral commerce, user libraries, and update discovery;
- expands the normative specification, migration addenda, source-citation register, white paper, tutorials, and regression coverage for revisions 4 through 8.

## 0.10.0 — 2026-08-27

- adds a command-line static-demo exporter, a Safari-compatible client-side numeric/vector portrayal, the full scientific playground toolset (relief, contours, smart labels, profile, compound query, and interactive 3D mesh), embedded checksum-identified data for direct `file://` use, an offline OpenLayers bundle, and an optional loopback-only launcher;
- renames the reference workflow directory to `demo/from-gaeta-to-maratea/` and aligns its default artifact identifier and filenames;
- expands the reference use case to the explicitly bounded Gaeta-to-Maratea corridor and retains approximately native 1/16 arc-minute EMODnet sampling through Web Mercator zoom 12;
- widens the western publication bound to `12.85° E` to include Palmarola, Ponza, Zannone, Ventotene, and Santo Stefano while preserving sampling density and rejecting insufficient frozen regional inputs;
- adds a checksum-validated Mediterranean Chart Builder import for its native EMODnet and OpenStreetMap acquisitions, crops the acquisition halo geospatially, and documents the remaining shallow-water resolution limit;
- imports and checksum-locks all seven JammeGaia22 grids, applies finest-finite selection with EMODnet fallback, and enforces a separately derived GSHHG 2.3.7 full-resolution land mask;
- documents the explicit permission/licence acceptance gate, private acquisition ledger, credential exclusion, FAIR access conditions, and Gaeta-to-Maratea island scope;
- improves shallow-water portrayal with bounded 96 × 72 surface sampling, adaptive contour spacing and hierarchy, a restrained scientific depth palette, lighter seabed patterns, reduced relief saturation, and shallow-prioritized depth labels;
- adds seven independent playground layer switches for depth color, seabed classification, shadow relief, isolines, smart depth samples, bathymetry source coverage, and stored OpenSeaMap-ecosystem vector items;
- recaptures every documented playground screenshot from the widened Gaeta-to-Maratea container and records current image, container, source-lock, runtime, profile, and query evidence;
- checksum-locks OpenStreetMap `seamark:*` acquisition, stores its deterministic CRS84 GeoJSON tiles under an explicit vector content profile, and exposes a bounded stored-feature endpoint without substituting a remote portrayal;
- restores Python 3.10 CI compatibility by using the test-only `tomli` backport when `tomllib` is unavailable;
- fixes two-point profile drawing by preventing the array index from being passed as an OpenLayers projection argument;
- documents an executed end-to-end Bay of Naples acquisition, double build, local service, API evidence capture, and scientific-playground protocol with provenance-registered screenshots;
- displays an actionable warning when the playground server template is opened directly through a `file://` URL and clarifies the required local HTTP launch procedure;
- adds accessible, reviewable SVG figures for the information model, DNT1 decoding, and reproducibility evidence chain, with an explicit figure-provenance register;
- restores the documented CI and protected release workflows and excludes local IDE, build, and generated DataTiles artifacts from version control;
- adds deterministic `export-mbtiles` fallback with physical standard tables for conservative OpenLayers adapters;
- rejects DNT1 and other non-representable encodings instead of relabeling scientific bytes as map portrayals;
- rewrites the normative specification as a self-contained human- and agent-implementable contract with schema, algorithms, limits, conformance classes, test vectors, and implementation recipe;
- adds an onboard marine/automotive edge-intelligence manifesto and white paper with an AI evidence contract and explicit safety boundaries;
- adds software and scientific-lineage citation guidance to the main README and expands the verified bibliography;
- extends tutorial and regression coverage for legacy MBTiles fallback and specification/documentation coherence.

## 0.9.0 — 2026-08-27

- adds a five-lesson `docs/tutorial` zero-to-hero curriculum with strong theoretical treatment and executable laboratories;
- adds a deterministic, offline tutorial dataset containing numeric raster matrices and vector features;
- exercises exact retrieval, slicing, content profiles, HTTP analysis, FAIR evidence, provenance, and reproducibility in the course;
- adds a supported metadata API and `datatiles set-metadata` command so tutorials and producers do not bypass invariants;
- adds automated documentation-link, version/schema synchronization, tutorial double-build, and policy-coherence tests;
- requires all documentation to remain correct against code and specification, and all demos to remain coherent with code, documentation, and specification.

## 0.8.0 — 2026-08-27

- defines DataTiles concisely as MBTiles-compatible multidimensional raster-matrix and vector-feature storage;
- introduces schema revision 3 content profiles with explicit `raster`/`vector`, media type, encoding, and schema;
- projects selected raster and vector profiles correctly into MBTiles `format` and `json` metadata;
- adds MVT+gzip, tiled GeoJSON, mixed-content validation, content discovery, and CLI declarations;
- migrates revision 2 containers to revision 3 and canonicalizes coordinate identity by dimension name;
- opens HTTP-served containers read-only and rejects missing, unrelated, or unsupported SQLite files;
- rejects empty intervals, invalid non-Boolean values, unknown DNT1 headers, oversized encodings, and malformed numeric metadata;
- adds GitHub community, security, citation, dependency-update, and issue-template files.

## 0.7.0 — 2026-08-27

- expands tests across numeric security, CLI, HTTP, OpenAPI, playground, FAIR, packaging, and deterministic-build contracts;
- adds Python 3.10–3.13 CI, browser validation, isolated wheel installation, and reproducibility gates;
- adds tag-gated GitHub Release, build provenance, checksums, and PyPI Trusted Publishing delivery;
- adds an academic-grade testing and protected-release protocol.

## 0.6.0 — 2026-08-27

- adds a bounded, checksummed coincident depth/class surface API;
- adds live gradient-derived shadow relief with adjustable light azimuth;
- adds depth color combined with deterministic seabed-class textures;
- adds a rotatable 3D bathymetric wireframe with adjustable vertical exaggeration;
- adds repository-level contributor instructions and a Markdown Apache-2.0 license notice;
- documents the numeric-to-visual derivation pipeline and its scientific limitations.

## 0.5.0 — 2026-08-27

- establishes a normative FAIR-by-design publication and validation profile;
- adds an OpenLayers scientific playground with cursor inspection, profiles, live contours, and compound spatial predicates;
- adds point, contour, and GeoJSON query derivation APIs over decoded DNT1 values;
- adds a provenance-declared north-west land-interception shelter proxy;
- separates exact demo reproducibility from independent-dataset replicability documentation.

## 0.4.0 — 2026-08-27

- Added on-demand two-point great-circle depth transects decoded from DNT1 numeric arrays.
- Added paired sampling of the `depth_below_lat_m` and `seafloor_class` multidimensional variables.
- Added per-sample spatial coordinates, cumulative distance, tile/pixel evidence, depth, class code, and class label.
- Added deterministic SVG profiles whose seabed fill color follows the sampled classification.
- Added JSON and CSV profile representations with a canonical profile SHA-256.
- Added the interactive `/demo/profile` browser application and `/collections/{id}/profile` API.
- Added the offline `datatiles-profile` command.

## 0.3.0 — 2026-08-27

- Renamed the complete project and format namespace from the early Diles-derived working name to DataTiles.
- Changed the package, commands, SQLite tables, metadata keys, media type, application ID, and file extension consistently.
- Added the reproducible Bay of Naples EMODnet reference workflow.
- Added DTM 2024 bathymetry, Geology substrate, and EUSeaMap 2025 habitat acquisition.
- Added deterministic substrate/habitat classification and versioned fusion.
- Added raw source locks, runtime locks, manifests, checksum verification, and deterministic evidence bundles.
- Added byte-identical two-build verification with controlled geospatial fixtures.

## 0.2.0 — 2026-08-27

- Added point, interval, and point-or-interval dimensions with typed indexed bounds.
- Added structured horizontal, vertical, temporal, compound, and engineering CRS records.
- Added PROV-inspired agents, activities, entities, relations, checksums, and tile provenance links.
- Added the dependency-free DNT1 numeric-array encoding.
- Added a read-only OGC API – Tiles façade and generated OpenAPI description.
- Added dimensions, CRS, and provenance HTTP resources.

## 0.1.0 — 2026-08-26

- Initial multidimensional MBTiles-compatible reference implementation.

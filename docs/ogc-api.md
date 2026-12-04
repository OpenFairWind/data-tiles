# HTTP and OGC API exposure

Run `datatiles-serve FILE --host 127.0.0.1 --port 8080`. The server is read-only.

| Resource | Purpose |
|---|---|
| `/` | landing page |
| `/conformance` | implemented OGC conformance declarations |
| `/api` | OpenAPI 3.0 description |
| `/collections` | collection list |
| `/collections/{id}` | collection, dimensions, CRS, and extent |
| `/collections/{id}/dimensions` | typed point/interval dimensions |
| `/collections/{id}/crs` | scientific CRS records |
| `/collections/{id}/contents` | raster/vector types, media types, encodings, schemas, and coordinate selectors |
| `/collections/{id}/variables` | semantic variable registry and external identifiers |
| `/collections/{id}/rights` | structured dataset, metadata, source, portrayal, and software rights |
| `/collections/{id}/provenance` | provenance graph |
| `/collections/{id}/datacite` | DataCite-shaped publication metadata; not a DOI-registration claim |
| `/collections/{id}/fair` | principle-level container and external-evidence assessment |
| `/collections/{id}/integrity` | logical-manifest and signature status |
| `/collections/{id}/commercial` | optional commercial-policy metadata; never secret keys |
| `/collections/{id}/release` | stable product identity and monotonic release sequence |
| `/collections/{id}/profile` | numeric two-point depth transect as JSON, CSV, or SVG |
| `/playground` | OpenLayers multidimensional scientific playground |
| `/collections/{id}/point` | cursor values with source tile and pixel evidence |
| `/collections/{id}/contours` | live GeoJSON bathymetric isolines |
| `/collections/{id}/nautical-items` | stored tiled-GeoJSON OpenStreetMap seamark features used by the OpenSeaMap ecosystem; `404` when the container stores no such vector variable |
| `/collections/{id}/ports` | stored tiled-GeoJSON unofficial port points; `404` when the container stores no `ports` vector variable |
| `/collections/{id}/query` | compound numeric, categorical, and mask predicates |
| `/collections/{id}/tiles` | tileset list |
| `/collections/{id}/tiles/WebMercatorQuad/{z}/{x}/{y}` | tile retrieval |

Point dimensions are supplied as query parameters. Interval dimensions use ISO 8601 interval syntax `lower/upper`; numeric intervals use the same separator. The reference server resolves complete coordinate sets exactly. Partial queries, nearest-neighbor selection, and interpolation are intentionally rejected by the storage layer.

Tile responses use the media type declared by the resolved multidimensional content profile, so a single DataTiles collection may expose numeric raster matrices, raster portrayals, MVT, and GeoJSON at different coordinates. The implementation uses OGC API – Tiles patterns and `WebMercatorQuad`. It is an interoperability profile and has not undergone OGC compliance certification.

The contour resource accepts a positive `interval` and optional `adaptive=true`. Adaptive mode uses the interval through 50 m depth, at least twice that spacing through 200 m, and at least ten times that spacing in deeper water, with floors of 10 m and 50 m respectively. Responses label contours as `minor`, `index`, or `major` and declare the applied spacing rule. This is a portrayal-oriented derivation over stored values, not additional bathymetric information.

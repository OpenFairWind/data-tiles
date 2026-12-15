/*
 * DataTiles Weather Explorer — DOM-free scientific core.
 *
 * Every function in this module is deterministic and free of browser APIs so
 * that it can be exercised by `node --test`. Nothing here creates or consumes
 * image tiles: inputs are decoded DNT1 numeric arrays and outputs are numbers,
 * RGBA bytes, or vector line segments that the map engine draws on a canvas.
 */

export const TILE_SIZE = 256;
export const MAX_MERCATOR_LAT = 85.0511287798066;
export const ENDPOINT = "/api/netcdf/{product}/{domain}/{time}/tiles/{z}/{x}/{y}?variable={variable}";

/* ------------------------------------------------------------------ */
/* WebMercatorQuad geometry (normalised world coordinates in [0, 1]).  */
/* ------------------------------------------------------------------ */

export function lonLatToWorld(lon, lat) {
  const clamped = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
  const s = Math.sin((clamped * Math.PI) / 180);
  return {
    x: (lon + 180) / 360,
    y: 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI),
  };
}

export function worldToLonLat(x, y) {
  const lon = x * 360 - 180;
  const n = Math.PI - 2 * Math.PI * y;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { lon, lat };
}

/** Locate the XYZ tile and integer pixel that contain a world position. */
export function worldToTilePixel(x, y, z, size = TILE_SIZE) {
  const n = 2 ** z;
  const gx = x * n;
  const gy = y * n;
  let tx = Math.floor(gx);
  const ty = Math.floor(gy);
  const px = Math.min(size - 1, Math.floor((gx - tx) * size));
  const py = Math.min(size - 1, Math.floor((gy - ty) * size));
  tx = ((tx % n) + n) % n;
  return { z, x: tx, y: ty, px, py, valid: ty >= 0 && ty < n };
}

/** Parse the server's `YYYYMMDDZhhmm` frame identifier as a UTC instant. */
export function parseFrameTime(stamp) {
  const m = /^(\d{4})(\d{2})(\d{2})Z(\d{2})(\d{2})$/.exec(String(stamp));
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return Number.isFinite(t) ? new Date(t) : null;
}

export function formatFrameTime(stamp, locale = "en", options = {}) {
  const date = parseFrameTime(stamp);
  if (!date) return String(stamp);
  return new Intl.DateTimeFormat(locale, {
    weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
    hour12: false, timeZone: "UTC", ...options,
  }).format(date) + " UTC";
}

/** Build the DNT1 tile URL. Only numeric data endpoints are ever addressed. */
/**
 * URL of a server path. The base is either a server root or a WordPress REST
 * base; with plain permalinks the latter is `index.php?rest_route=/…`, whose
 * query value the path continues, and parameters then follow with `&`.
 */
export function apiUrl(base, path, params = {}) {
  const root = String(base || "").replace(/\/+$/, "");
  const enc = encodeURIComponent;
  const qs = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${enc(k)}=${enc(v)}`)
    .join("&");
  return `${root}${path}${qs ? (root.includes("?") ? "&" : "?") + qs : ""}`;
}

export function tileUrl(base, { product, domain, time, variable, z, x, y }) {
  const enc = encodeURIComponent;
  return apiUrl(base, `/api/netcdf/${enc(product)}/${enc(domain)}/${enc(time)}/tiles/${z}/${x}/${y}`, { variable });
}

/* ------------------------------------------------------------------ */
/* Stored-value access.                                               */
/* ------------------------------------------------------------------ */

/** Return a reader translating raw stored elements into physical values or NaN. */
export function valueReader(decoded) {
  const h = decoded.header;
  const shape = h.shape;
  if (!Array.isArray(shape) || shape.length < 2) throw new Error("a 2-D DNT1 tile is required");
  const lead = shape.slice(0, -2).reduce((a, b) => a * b, 1);
  if (lead !== 1) throw new Error("a single 2-D DNT1 slice is required");
  const height = shape[shape.length - 2];
  const width = shape[shape.length - 1];
  const scale = h.scale ?? 1;
  const offset = h.offset ?? 0;
  const hasNodata = h.nodata !== null && h.nodata !== undefined;
  const nodata = hasNodata ? Number(h.nodata) : NaN;
  const values = decoded.values;
  const at = (i) => {
    const raw = Number(values[i]);
    if (!Number.isFinite(raw) || (hasNodata && raw === nodata)) return NaN;
    return raw * scale + offset;
  };
  return { width, height, unit: h.unit ?? null, at, get: (px, py) => at(py * width + px) };
}

/** Materialise physical values into a Float32Array with NaN for nodata. */
export function physicalField(decoded) {
  const r = valueReader(decoded);
  const out = new Float32Array(r.width * r.height);
  for (let i = 0; i < out.length; i++) out[i] = r.at(i);
  return { width: r.width, height: r.height, unit: r.unit, data: out };
}

/**
 * Treat physical values outside a declared closed range as missing (in place).
 * Used only for ranges declared in the layer catalogue, e.g. a source's CF
 * valid_min/valid_max when the server has not applied them. Returns the count.
 */
export function maskOutsideRange(field, range) {
  if (!Array.isArray(range) || range.length !== 2) return 0;
  const [lo, hi] = range.map(Number);
  let n = 0;
  for (let i = 0; i < field.data.length; i++) {
    const v = field.data[i];
    if (Number.isFinite(v) && (v < lo || v > hi)) { field.data[i] = NaN; n++; }
  }
  return n;
}

/** Wind speed (vector magnitude) derived cell-by-cell from co-registered u, v. */
export function vectorMagnitude(u, v) {
  if (u.width !== v.width || u.height !== v.height) throw new Error("u and v tiles must share a shape");
  const out = new Float32Array(u.data.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.hypot(u.data[i], v.data[i]);
  return { width: u.width, height: u.height, unit: u.unit, data: out };
}

/** Meteorological direction the wind blows FROM, degrees clockwise from north. */
export function windFromDirection(u, v) {
  if (!Number.isFinite(u) || !Number.isFinite(v)) return NaN;
  const deg = (Math.atan2(-u, -v) * 180) / Math.PI;
  return (deg + 360) % 360;
}

export function compass(deg) {
  if (!Number.isFinite(deg)) return "";
  const names = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  return names[Math.round(deg / 22.5) % 16];
}

/* ------------------------------------------------------------------ */
/* Palettes.                                                          */
/* ------------------------------------------------------------------ */

export function parseColor(s) {
  const h = String(s).replace(/^#/, "");
  if (!/^([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(h)) throw new Error(`unsupported colour ${s}`);
  const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  c.push(h.length === 8 ? parseInt(h.slice(6, 8), 16) : 255);
  return c;
}

/**
 * Compile palette stops `[[value, "#rrggbb[aa]"], ...]` into a function that
 * maps a physical value to RGBA with linear interpolation and edge clamping.
 */
export function compilePalette(stops, options = {}) {
  if (!Array.isArray(stops) || stops.length === 0) throw new Error("palette requires at least one stop");
  const sorted = stops
    .map(([v, c]) => [Number(v), parseColor(c)])
    .filter(([v]) => Number.isFinite(v))
    .sort((a, b) => a[0] - b[0]);
  if (!sorted.length) throw new Error("palette has no finite stops");
  const values = sorted.map((s) => s[0]);
  const colors = sorted.map((s) => s[1]);
  const last = sorted.length - 1;
  const step = Boolean(options.step);
  const fn = (value) => {
    if (!Number.isFinite(value)) return null;
    if (value <= values[0]) return colors[0];
    if (value >= values[last]) return colors[last];
    if (step) {
      // Categorical: the colour of the greatest stop not above the value.
      let k = 0;
      while (k < last && values[k + 1] <= value) k++;
      return colors[k];
    }
    let lo = 0;
    let hi = last;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (values[mid] <= value) lo = mid; else hi = mid;
    }
    const t = (value - values[lo]) / (values[hi] - values[lo] || 1);
    const a = colors[lo];
    const b = colors[hi];
    return [0, 1, 2, 3].map((j) => Math.round(a[j] + (b[j] - a[j]) * t));
  };
  fn.min = values[0];
  fn.max = values[last];
  fn.stops = sorted.map(([v, c]) => [v, c]);
  return fn;
}

/** Colourise a physical field into RGBA bytes (nodata stays fully transparent). */
export function colorizeField(field, palette, target = new Uint8ClampedArray(field.data.length * 4)) {
  const lut = buildLut(palette);
  const { min, span, table, steps } = lut;
  for (let i = 0; i < field.data.length; i++) {
    const v = field.data[i];
    const p = i * 4;
    if (!Number.isFinite(v)) { target[p + 3] = 0; continue; }
    let k = Math.round(((v - min) / span) * (steps - 1));
    if (k < 0) k = 0; else if (k >= steps) k = steps - 1;
    const q = k * 4;
    target[p] = table[q]; target[p + 1] = table[q + 1]; target[p + 2] = table[q + 2]; target[p + 3] = table[q + 3];
  }
  return target;
}

/**
 * A 1024-entry lookup table sampled from the palette. The quantisation step is
 * (max - min) / 1023 of the palette domain and is declared in the provenance panel.
 */
export function buildLut(palette, steps = 1024) {
  const min = palette.min;
  const span = palette.max - palette.min || 1;
  const table = new Uint8ClampedArray(steps * 4);
  for (let k = 0; k < steps; k++) table.set(palette(min + (span * k) / (steps - 1)), k * 4);
  return { min, span, table, steps };
}

/* ------------------------------------------------------------------ */
/* Display units: explicit, reversible, declared transformations.     */
/* ------------------------------------------------------------------ */

export const UNIT_CONVERSIONS = {
  "m s-1": [
    { id: "m/s", label: "m/s", factor: 1, offset: 0 },
    { id: "kt", label: "kt", factor: 1.9438444924406046, offset: 0 },
    { id: "km/h", label: "km/h", factor: 3.6, offset: 0 },
  ],
  degC: [
    { id: "°C", label: "°C", factor: 1, offset: 0 },
    { id: "°F", label: "°F", factor: 1.8, offset: 32 },
  ],
  hPa: [
    { id: "hPa", label: "hPa", factor: 1, offset: 0 },
    { id: "inHg", label: "inHg", factor: 0.029529983071445, offset: 0 },
  ],
  m: [
    { id: "m", label: "m", factor: 1, offset: 0 },
    { id: "ft", label: "ft", factor: 3.280839895013123, offset: 0 },
  ],
};

/** Canonicalise the unit strings actually found in source metadata. */
export function canonicalUnit(unit) {
  if (unit === null || unit === undefined) return null;
  const u = String(unit).trim();
  const key = u.toLowerCase().replace(/\s+/g, " ");
  const aliases = {
    "m s-1": "m s-1", "m/s": "m s-1", "m s^-1": "m s-1", "ms-1": "m s-1",
    "meter second-1": "m s-1", "meters second-1": "m s-1", "metre second-1": "m s-1", "m.s-1": "m s-1",
    meter: "m", meters: "m", metre: "m", metres: "m",
    c: "degC", degc: "degC", "°c": "degC", celsius: "degC", "deg_c": "degC",
    hpa: "hPa", mb: "hPa", mbar: "hPa",
    m: "m", "%": "%", mm: "mm", degree: "degree", degrees: "degree",
  };
  return aliases[key] ?? u;
}

/**
 * Return the display conversions applicable to a stored unit. A conversion is
 * offered only when the DNT1 header unit is recognised; otherwise the stored
 * value is shown unchanged with its declared unit.
 */
export function unitOptions(storedUnit) {
  const canonical = canonicalUnit(storedUnit);
  const list = UNIT_CONVERSIONS[canonical];
  if (list) return list;
  return [{ id: storedUnit ?? "", label: storedUnit ?? "", factor: 1, offset: 0 }];
}

export function convert(value, option) {
  return Number.isFinite(value) ? value * option.factor + option.offset : NaN;
}

export function formatValue(value, digits = 1) {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const d = abs >= 100 ? Math.max(0, digits - 1) : abs < 1 && abs !== 0 ? digits + 1 : digits;
  return value.toFixed(d);
}

/** Pick legend ticks in display units that fall within the palette domain. */
export function legendTicks(palette, option, count = 6) {
  const lo = convert(palette.min, option);
  const hi = convert(palette.max, option);
  const span = hi - lo;
  if (!(span > 0)) return [{ value: lo, position: 0 }];
  const raw = span / Math.max(1, count - 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const ticks = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) {
    ticks.push({ value: Number(v.toFixed(10)), position: (v - lo) / span });
  }
  return ticks;
}

/* ------------------------------------------------------------------ */
/* Isolines: marching squares on a single tile.                       */
/* ------------------------------------------------------------------ */

/**
 * Compute isoline segments for levels `base + k * interval` on a physical
 * field. Segments are returned in tile-pixel coordinates (cell centres at
 * i + 0.5). Cells containing nodata are skipped, so no line is invented
 * across missing data.
 */
export function isolineSegments(field, interval, base = 0, stride = 1) {
  if (!(interval > 0)) return [];
  const { width, height, data } = field;
  const segments = [];
  const s = Math.max(1, Math.floor(stride));
  for (let y = 0; y + s < height; y += s) {
    for (let x = 0; x + s < width; x += s) {
      const a = data[y * width + x];
      const b = data[y * width + x + s];
      const c = data[(y + s) * width + x + s];
      const d = data[(y + s) * width + x];
      if (!(Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c) && Number.isFinite(d))) continue;
      const lo = Math.min(a, b, c, d);
      const hi = Math.max(a, b, c, d);
      // Only levels strictly inside (lo, hi) cross the cell; this avoids degenerate
      // zero-length segments where a corner equals a level exactly.
      const kStart = Math.floor((lo - base) / interval) + 1;
      const kEnd = Math.ceil((hi - base) / interval) - 1;
      for (let k = kStart; k <= kEnd; k++) {
        const level = base + k * interval;
        const pts = [];
        const edge = (v0, v1, x0, y0, x1, y1) => {
          if ((v0 < level) !== (v1 < level)) {
            const t = (level - v0) / (v1 - v0);
            pts.push([x0 + (x1 - x0) * t + 0.5, y0 + (y1 - y0) * t + 0.5]);
          }
        };
        edge(a, b, x, y, x + s, y);
        edge(b, c, x + s, y, x + s, y + s);
        edge(c, d, x + s, y + s, x, y + s);
        edge(d, a, x, y + s, x, y);
        if (pts.length === 2) segments.push([pts[0][0], pts[0][1], pts[1][0], pts[1][1], level]);
        else if (pts.length === 4) {
          segments.push([pts[0][0], pts[0][1], pts[1][0], pts[1][1], level]);
          segments.push([pts[2][0], pts[2][1], pts[3][0], pts[3][1], level]);
        }
      }
    }
  }
  return segments;
}

/* ------------------------------------------------------------------ */
/* Layer catalogue resolution against server discovery.               */
/* ------------------------------------------------------------------ */

/**
 * Keep only catalogue layers whose product and every required variable are
 * declared by `/api/netcdf` and whose product has at least one archive domain.
 * Server 1.4 reports `domains`; server 1.3 reported inline `frames`.
 */
export function availableLayers(catalogue, products) {
  const byId = new Map((products || []).map((p) => [p.id, p]));
  return (catalogue || []).filter((layer) => {
    const product = byId.get(layer.product);
    if (!product || !Array.isArray(product.variables) || domainsFor(product).length === 0) return false;
    return layerVariables(layer).every((v) => product.variables.includes(v));
  });
}

export function layerVariables(layer) {
  return layer.kind === "vector" ? [layer.u, layer.v] : [layer.variable];
}

/** Sorted unique frame stamps of one product/domain from inline (1.3) discovery. */
export function framesFor(product, domain) {
  if (!product || !Array.isArray(product.frames)) return [];
  const set = new Set(product.frames.filter((f) => f.domain === domain).map((f) => f.time));
  return [...set].sort();
}

export function domainsFor(product) {
  if (!product) return [];
  if (Array.isArray(product.domains)) return [...new Set(product.domains.map(String))].sort();
  if (Array.isArray(product.frames)) return [...new Set(product.frames.map((f) => f.domain))].sort();
  return [];
}

/** `YYYYMMDD` for a UTC instant. */
export function dayStamp(date) {
  return date.toISOString().slice(0, 10).replaceAll("-", "");
}

function dayToDate(day) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(day));
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
}

/**
 * Archive days to list for the timeline, given the latest populated day.
 * When `now` falls inside the archive, the window starts today (forecast
 * view); otherwise it ends at the latest day (archive view).
 */
export function timelineDays(latestDay, now = new Date(), maxDays = 7) {
  const latest = dayToDate(latestDay);
  if (!latest) return [];
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const n = Math.max(1, Math.floor(maxDays));
  const start = today <= latest ? today : new Date(latest.getTime() - (n - 1) * 86400000);
  const days = [];
  for (let t = start.getTime(); t <= latest.getTime() && days.length < n; t += 86400000) days.push(dayStamp(new Date(t)));
  return days;
}

/**
 * Resolve the models used by catalogue layers against server discovery.
 * Domains keep the catalogue order (coarse to fine) and are limited to those the
 * server archives; server domains missing from the catalogue are appended with
 * `defaultMaxZoom`. Returns a Map productId -> {id, label, domains}.
 */
export function resolveModels(catalogueModels, products, defaultMaxZoom = 7) {
  const declared = new Map((catalogueModels || []).map((m) => [m.id, m]));
  const out = new Map();
  for (const product of products || []) {
    const server = domainsFor(product);
    if (!server.length) continue;
    const model = declared.get(product.id);
    const listed = (model?.domains || []).filter((d) => server.includes(d.id)).map((d) => ({ id: d.id, maxZoom: Number(d.maxZoom) }));
    for (const id of server) if (!listed.some((d) => d.id === id)) listed.push({ id, maxZoom: defaultMaxZoom });
    out.set(product.id, { id: product.id, label: model?.label || product.id, domains: listed });
  }
  return out;
}

/** Choose the frame nearest to a target instant (used when switching layers). */
export function nearestFrame(frames, stamp) {
  if (!frames.length) return null;
  if (frames.includes(stamp)) return stamp;
  const target = parseFrameTime(stamp)?.getTime();
  if (!Number.isFinite(target)) return frames[0];
  let best = frames[0];
  let bestDelta = Infinity;
  for (const f of frames) {
    const d = Math.abs((parseFrameTime(f)?.getTime() ?? Infinity) - target);
    if (d < bestDelta) { best = f; bestDelta = d; }
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* Small deterministic pseudo-random generator for particle seeding.  */
/* ------------------------------------------------------------------ */

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Bounded least-recently-used cache. */
export class LruCache {
  constructor(limit = 128) { this.limit = limit; this.map = new Map(); }
  get(key) {
    if (!this.map.has(key)) return undefined;
    const v = this.map.get(key);
    this.map.delete(key); this.map.set(key, v);
    return v;
  }
  set(key, value) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.limit) this.map.delete(this.map.keys().next().value);
    return value;
  }
  has(key) { return this.map.has(key); }
  clear() { this.map.clear(); }
}

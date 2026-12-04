/* DataTiles Portal map browser.
 * Fetches numeric DNT1 tiles through the portal gateway and portrays them in the browser.
 * The decoded arrays are kept per tile so that the cursor readout reports stored values.
 */
import { decodeDNT1 } from '/js/datatiles-client.js';

const $ = id => document.getElementById(id);
const PALETTES = {
  viridis: ['#440154', '#3b528b', '#21918c', '#5ec962', '#fde725'],
  thermal: ['#313695', '#4575b4', '#abd9e9', '#ffffbf', '#fdae61', '#d73027', '#a50026'],
  turbo: ['#30123b', '#4662d7', '#36aaf9', '#1ae4b6', '#72fe5e', '#c8ef34', '#faba39', '#f66b19', '#ca2a04', '#7a0403'],
  ocean: ['#03051a', '#0b3a70', '#1663a8', '#2a91eb', '#7fc8f8', '#e0f3ff'],
  precipitation: ['#ffffff00', '#a6dcf5', '#4aa3df', '#2a62c9', '#7b3fbf', '#d6249f', '#ff0040'],
  greys: ['#000000', '#ffffff'],
};
// Conventional starting ranges and palettes for frequently used variables; anything else is fitted.
const HINTS = {
  T2C: ['thermal', -10, 40], TC850: ['thermal', -25, 25], TC500: ['thermal', -45, 0], RH2: ['ocean', 0, 100],
  SLP: ['turbo', 980, 1040], WSPD10: ['turbo', 0, 30], DELTA_RAIN: ['precipitation', 0, 20], DAILY_RAIN: ['precipitation', 0, 80],
  CLDFRA_TOTAL: ['greys', 0, 1], hs: ['turbo', 0, 6], tempSurface: ['thermal', 10, 30], saltSurface: ['viridis', 36, 39],
};
const state = { products: [], frames: [], decoded: new Map(), palette: null, timer: null, loading: 0, failed: 0 };
const MAX_DECODED = 600;

// ------------------------------------------------------------------ map
const osm = new ol.layer.Tile({ source: new ol.source.OSM(), className: 'dt-basemap' });
const source = new ol.source.XYZ({ maxZoom: 12, tileSize: 256, transition: 0, tileLoadFunction: loadTile, tileUrlFunction: tileUrl });
const dataLayer = new ol.layer.Tile({ source, opacity: 0.8 });
const view = new ol.View({ center: ol.proj.fromLonLat([14.25, 40.85]), zoom: 6, maxZoom: 14 });
const map = new ol.Map({ target: 'map', layers: [osm, dataLayer], view,
  controls: ol.control.defaults.defaults().extend([new ol.control.ScaleLine()]) });

function selection() {
  return { p: $('product').value, d: $('domain').value, t: $('frame').value, v: $('variable').value };
}

function tileUrl(coord) {
  const s = selection();
  if (!s.p || !s.d || !s.t || !s.v) return undefined;
  const [z, x, y] = coord;
  return `/api/netcdf/${encodeURIComponent(s.p)}/${encodeURIComponent(s.d)}/${s.t}/tiles/${z}/${x}/${y}?variable=${encodeURIComponent(s.v)}`;
}

// The source key encodes selection and portrayal, so OpenLayers re-requests every visible tile when
// either changes; decoded arrays are reused from the cache, so a portrayal change costs no network.
function redraw() {
  const s = selection();
  source.setTileUrlFunction(tileUrl, [s.p, s.d, s.t, s.v, $('palette').value, $('min').value, $('max').value].join('|'));
}

function tileKey(url) { return url.replace(/[?&]_=\d+/, ''); }

function remember(url, decoded) {
  state.decoded.set(url, decoded);
  if (state.decoded.size > MAX_DECODED) state.decoded.delete(state.decoded.keys().next().value);
}

function setStatus() {
  const badge = $('status');
  const parts = [];
  if (state.loading > 0) parts.push(`Loading ${state.loading} tile${state.loading > 1 ? 's' : ''}…`);
  if (state.failed > 0) parts.push(`${state.failed} failed`);
  badge.textContent = parts.join(' · ');
  badge.classList.toggle('d-none', !parts.length);
}

async function loadTile(tile, url) {
  const image = tile.getImage();
  const key = tileKey(url);
  let decoded = state.decoded.get(key);
  if (!decoded) {
    state.loading++; setStatus();
    try {
      const response = await fetch(url, { credentials: 'same-origin' });
      if (response.status === 404) { decoded = null; }
      else if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
      else decoded = await decodeDNT1(await response.arrayBuffer());
      if (decoded) remember(key, decoded);
    } catch (error) {
      state.failed++;
      console.warn('tile failed', url, error);
    } finally { state.loading--; setStatus(); scheduleAutoFit(); }
  }
  if (!decoded) { image.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw='; return; }
  if ($('autoRange').checked && $('min').value === '' ) fitRange(false);
  image.src = render(decoded).toDataURL();
}

// ------------------------------------------------------------------ portrayal
function parseColor(hex) {
  const h = hex.replace('#', '');
  return [0, 2, 4, 6].map(i => i < h.length ? parseInt(h.slice(i, i + 2), 16) : 255);
}

function buildRamp(name) {
  const stops = PALETTES[name].map(parseColor);
  const ramp = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const f = i / 255 * (stops.length - 1), k = Math.min(stops.length - 2, Math.floor(f)), t = f - k;
    for (let c = 0; c < 4; c++) ramp[i * 4 + c] = stops[k][c] + (stops[k + 1][c] - stops[k][c]) * t;
  }
  return ramp;
}

function valuesOf(decoded) {
  const h = decoded.header, scale = h.scale ?? 1, offset = h.offset ?? 0, nodata = h.nodata;
  return { h, scale, offset, nodata, width: h.shape.at(-1), height: h.shape.at(-2) };
}

function physical(decoded, index) {
  const { scale, offset, nodata } = valuesOf(decoded);
  const raw = Number(decoded.values[index]);
  if (!Number.isFinite(raw) || (nodata !== null && nodata !== undefined && raw === Number(nodata))) return null;
  return raw * scale + offset;
}

function render(decoded) {
  const { width, height } = valuesOf(decoded);
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(width, height);
  const lo = parseFloat($('min').value), hi = parseFloat($('max').value);
  const span = (hi - lo) || 1, ramp = state.palette;
  for (let i = 0; i < width * height; i++) {
    const value = physical(decoded, i);
    if (value === null || !Number.isFinite(lo)) continue;
    const k = Math.max(0, Math.min(255, Math.round((value - lo) / span * 255))) * 4;
    image.data[i * 4] = ramp[k]; image.data[i * 4 + 1] = ramp[k + 1]; image.data[i * 4 + 2] = ramp[k + 2]; image.data[i * 4 + 3] = ramp[k + 3];
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function currentKeys() {
  const s = selection();
  const prefix = `/api/netcdf/${encodeURIComponent(s.p)}/${encodeURIComponent(s.d)}/${s.t}/tiles/`;
  const suffix = `?variable=${encodeURIComponent(s.v)}`;
  return [...state.decoded.keys()].filter(k => k.startsWith(prefix) && k.endsWith(suffix));
}

function fitRange(refreshTiles = true) {
  let lo = Infinity, hi = -Infinity;
  for (const key of currentKeys()) {
    const decoded = state.decoded.get(key), n = decoded.values.length;
    for (let i = 0; i < n; i++) { const v = physical(decoded, i); if (v !== null) { if (v < lo) lo = v; if (v > hi) hi = v; } }
  }
  if (!Number.isFinite(lo)) return false;
  if (lo === hi) { lo -= 0.5; hi += 0.5; }
  const digits = Math.max(0, 3 - Math.floor(Math.log10(Math.max(Math.abs(hi - lo), 1e-9))));
  $('min').value = lo.toFixed(Math.min(6, digits)); $('max').value = hi.toFixed(Math.min(6, digits));
  drawLegend();
  if (refreshTiles) redraw();
  return true;
}

let fitTimer = null;
function scheduleAutoFit() {
  if (!$('autoRange').checked || state.loading > 0) return;
  clearTimeout(fitTimer);
  fitTimer = setTimeout(() => {
    const before = [$('min').value, $('max').value].join();
    fitRange(false);
    if ([$('min').value, $('max').value].join() !== before) redraw();
  }, 400);
}

function drawLegend() {
  const canvas = $('legendBar'), ctx = canvas.getContext('2d'), image = ctx.createImageData(256, 12);
  for (let x = 0; x < 256; x++) for (let y = 0; y < 12; y++) image.data.set(state.palette.subarray(x * 4, x * 4 + 4), (y * 256 + x) * 4);
  ctx.putImageData(image, 0, 0);
  const sample = state.decoded.get(currentKeys()[0]);
  $('legendTitle').textContent = $('variable').value || '—';
  $('legendUnit').textContent = sample?.header.unit || '';
  $('legendMin').textContent = $('min').value; $('legendMax').textContent = $('max').value;
}

// ------------------------------------------------------------------ readout
map.on('pointermove', event => {
  if (event.dragging) return;
  const [lon, lat] = ol.proj.toLonLat(event.coordinate);
  const grid = source.getTileGrid();
  const z = Math.min(source.getTileGrid().getMaxZoom(), grid.getZForResolution(view.getResolution()));
  const coord = grid.getTileCoordForCoordAndZ(event.coordinate, z);
  const url = tileUrl(coord);
  const decoded = url && state.decoded.get(url);
  const where = `${lat.toFixed(4)}°, ${lon.toFixed(4)}°`;
  if (!decoded) { $('readout').textContent = `${where} · no tile loaded`; return; }
  const extent = grid.getTileCoordExtent(coord), { width, height } = valuesOf(decoded);
  const col = Math.min(width - 1, Math.floor((event.coordinate[0] - extent[0]) / (extent[2] - extent[0]) * width));
  const row = Math.min(height - 1, Math.floor((extent[3] - event.coordinate[1]) / (extent[3] - extent[1]) * height));
  const value = physical(decoded, row * width + col);
  $('readout').textContent = `${where} · ${$('variable').value} = ${value === null ? 'no data' : `${+value.toPrecision(6)} ${decoded.header.unit || ''}`}`;
});

// ------------------------------------------------------------------ selection
function fill(select, values, label = v => v, keep) {
  const previous = keep ?? select.value;
  select.replaceChildren(...values.map(v => new Option(label(v), v)));
  if (values.includes(previous)) select.value = previous;
}

function formatStamp(stamp) { return `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)} ${stamp.slice(9, 11)}:${stamp.slice(11, 13)}`; }

async function json(url) {
  const response = await fetch(url, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`${response.status} ${(await response.text()).slice(0, 200)}`);
  return response.json();
}

async function loadProducts(initial) {
  try {
    state.products = (await json('/api/netcdf')).products;
  } catch (error) { $('readout').textContent = `Discovery failed: ${error.message}`; return; }
  fill($('product'), state.products.map(p => p.id), v => v, initial.p);
  await selectProduct(initial);
}

async function selectProduct(initial = {}) {
  const product = state.products.find(p => p.id === $('product').value);
  fill($('domain'), product?.domains || [], v => v, initial.d);
  fill($('variable'), product?.variables || [], v => v, initial.v);
  applyHint();
  await loadFrames(initial.day, initial.t);
}

function nowStamp() {
  const iso = new Date().toISOString();
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}Z${iso.slice(11, 13)}00`;
}

async function loadFrames(day, keepFrame) {
  const s = selection();
  if (!s.p || !s.d) return;
  const base = `/api/netcdf/${encodeURIComponent(s.p)}/${encodeURIComponent(s.d)}/frames`;
  try {
    // Without an explicit day, start from today (UTC); fall back to the most recent archived day.
    let body = await json(day ? `${base}?date=${day.replaceAll('-', '')}` : `${base}?date=${nowStamp().slice(0, 8)}`);
    if (!day && !body.frames.length) body = await json(base);
    state.frames = body.frames;
    if (body.date) $('day').value = `${body.date.slice(0, 4)}-${body.date.slice(4, 6)}-${body.date.slice(6, 8)}`;
    fill($('frame'), state.frames, formatStamp, keepFrame);
    if (!state.frames.includes(keepFrame) && state.frames.length) {
      const past = state.frames.filter(frame => frame <= nowStamp());
      $('frame').value = past.length ? past.at(-1) : state.frames[0];
    }
  } catch (error) {
    state.frames = [];
    fill($('frame'), []);
    $('readout').textContent = `Frame listing failed: ${error.message}`;
  }
  changed();
}

function applyHint() {
  const hint = HINTS[$('variable').value];
  if (hint) { $('palette').value = hint[0]; $('min').value = hint[1]; $('max').value = hint[2]; $('autoRange').checked = false; }
  else { $('min').value = ''; $('max').value = ''; $('autoRange').checked = true; }
  state.palette = buildRamp($('palette').value);
}

function changed() {
  const s = selection();
  $('template').textContent = s.t ? `GET /api/netcdf/${s.p}/${s.d}/${s.t}/tiles/{z}/{x}/{y}?variable=${s.v}` : 'No frame selected';
  if ($('autoRange').checked) { $('min').value = ''; $('max').value = ''; }
  state.failed = 0; setStatus();
  redraw();
  drawLegend();
  writeHash();
}

function step(delta) {
  const i = state.frames.indexOf($('frame').value);
  if (i < 0) return;
  const j = i + delta;
  if (j >= 0 && j < state.frames.length) { $('frame').value = state.frames[j]; changed(); return; }
  const day = new Date(`${$('day').value}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + Math.sign(delta));
  loadFrames(day.toISOString().slice(0, 10)).then(() => {
    if (state.frames.length) { $('frame').value = delta > 0 ? state.frames[0] : state.frames.at(-1); changed(); }
  });
}

function writeHash() {
  const s = selection(), c = ol.proj.toLonLat(view.getCenter());
  const params = new URLSearchParams({ p: s.p, d: s.d, v: s.v, t: s.t, z: view.getZoom().toFixed(2), c: `${c[1].toFixed(4)},${c[0].toFixed(4)}` });
  history.replaceState(null, '', `#${params}`);
}

// Administrator defaults (Settings ▸ Appearance ▸ Map browser) apply when the link does not say otherwise.
function readHash() {
  const params = new URLSearchParams(location.hash.slice(1));
  const defaults = $('browser').dataset;
  const out = Object.fromEntries(params);
  out.p ??= defaults.defaultProduct || undefined;
  out.d ??= defaults.defaultDomain || undefined;
  out.v ??= defaults.defaultVariable || undefined;
  const extent = (defaults.defaultExtent || '').split(',').map(Number);
  if (!out.c && !out.z && extent.length === 4 && extent.every(Number.isFinite)) {
    view.fit(ol.proj.transformExtent(extent, 'EPSG:4326', 'EPSG:3857'), { padding: [16, 16, 16, 16] });
  }
  if (out.t) out.day = `${out.t.slice(0, 4)}-${out.t.slice(4, 6)}-${out.t.slice(6, 8)}`;
  if (out.c) { const [lat, lon] = out.c.split(',').map(Number); if (Number.isFinite(lat) && Number.isFinite(lon)) view.setCenter(ol.proj.fromLonLat([lon, lat])); }
  if (out.z && Number.isFinite(+out.z)) view.setZoom(+out.z);
  return out;
}

// ------------------------------------------------------------------ wiring
fill($('palette'), Object.keys(PALETTES));
$('palette').value = 'viridis';
state.palette = buildRamp('viridis');
$('product').addEventListener('change', () => selectProduct());
$('domain').addEventListener('change', () => loadFrames($('day').value, $('frame').value));
$('variable').addEventListener('change', () => { applyHint(); changed(); });
$('day').addEventListener('change', () => loadFrames($('day').value));
$('frame').addEventListener('change', changed);
$('prev').addEventListener('click', () => step(-1));
$('next').addEventListener('click', () => step(1));
$('play').addEventListener('click', () => {
  if (state.timer) { clearInterval(state.timer); state.timer = null; $('play').textContent = 'Play'; return; }
  $('play').textContent = 'Pause';
  state.timer = setInterval(() => { if (state.loading === 0) step(1); }, 1500);
});
$('palette').addEventListener('change', () => { state.palette = buildRamp($('palette').value); drawLegend(); redraw(); });
for (const id of ['min', 'max']) $(id).addEventListener('change', () => { $('autoRange').checked = false; drawLegend(); redraw(); });
$('autoRange').addEventListener('change', () => { if ($('autoRange').checked) fitRange(); });
$('fit').addEventListener('click', () => { $('autoRange').checked = false; fitRange(); });
$('opacity').addEventListener('input', () => dataLayer.setOpacity(+$('opacity').value));
$('basemap').addEventListener('change', () => osm.setVisible($('basemap').checked));
$('panelOpen').addEventListener('click', () => $('browser').classList.add('panel-open'));
$('panelClose').addEventListener('click', () => $('browser').classList.remove('panel-open'));
map.on('moveend', writeHash);
loadProducts(readHash());

/* API playground: sends requests through the gateway with the user's key and shows the raw result. */
import { decodeDNT1 } from '/js/datatiles-client.js';

const $ = id => document.getElementById(id);
let products = [];

function fill(select, values, label = v => v) {
  const previous = select.value;
  select.replaceChildren(...values.map(v => new Option(label(v), v)));
  if (values.includes(previous)) select.value = previous;
}

function headers() {
  const key = $('key').value.trim(), app = $('appId').value.trim();
  return { ...(key ? { 'X-API-Key': key } : {}), ...(app ? { 'X-App-Id': app } : {}) };
}

async function getJSON(path) {
  const response = await fetch(path, { headers: headers(), credentials: 'same-origin' });
  return response.ok ? response.json() : null;
}

function buildUrl() {
  const p = encodeURIComponent($('product').value), d = encodeURIComponent($('domain').value);
  switch ($('op').value) {
    case 'discovery': return '/api/netcdf';
    case 'layers': return '/maps';
    case 'frames': return `/api/netcdf/${p}/${d}/frames${$('day').value ? `?date=${$('day').value.replaceAll('-', '')}` : ''}`;
    default: return `/api/netcdf/${p}/${d}/${$('frame').value}/tiles/${$('z').value}/${$('x').value}/${$('y').value}?variable=${encodeURIComponent($('variable').value)}`;
  }
}

function refreshUrl() { $('url').value = buildUrl(); }

async function loadProducts() {
  const body = await getJSON('/api/netcdf');
  products = body?.products || [];
  fill($('product'), products.map(p => p.id));
  await selectProduct();
}

async function selectProduct() {
  const product = products.find(p => p.id === $('product').value);
  fill($('domain'), product?.domains || []);
  fill($('variable'), product?.variables || []);
  await loadFrames();
}

async function loadFrames() {
  if (!$('product').value || !$('domain').value) return refreshUrl();
  const query = $('day').value ? `?date=${$('day').value.replaceAll('-', '')}` : '';
  const body = await getJSON(`/api/netcdf/${encodeURIComponent($('product').value)}/${encodeURIComponent($('domain').value)}/frames${query}`);
  if (body?.date) $('day').value = `${body.date.slice(0, 4)}-${body.date.slice(4, 6)}-${body.date.slice(6, 8)}`;
  fill($('frame'), body?.frames || []);
  refreshUrl();
}

function show(id, text) { $(id).textContent = text; }

async function send() {
  const url = $('url').value.trim();
  if (!url.startsWith('/api') && !url.startsWith('/maps')) { show('body', 'Only /api and /maps paths can be tested here.'); return; }
  const started = performance.now();
  let response;
  try { response = await fetch(url, { headers: headers(), credentials: 'same-origin', cache: 'no-store' }); }
  catch (error) { show('body', `Network error: ${error.message}`); return; }
  const buffer = await response.arrayBuffer();
  const elapsed = performance.now() - started;
  const meta = $('meta');
  meta.replaceChildren();
  for (const [label, value, cls] of [['Status', `${response.status} ${response.statusText}`, response.ok ? 'text-success' : 'text-danger'],
    ['Time', `${elapsed.toFixed(0)} ms`], ['Size', `${buffer.byteLength.toLocaleString()} bytes`],
    ['Quota left', response.headers.get('X-RateLimit-Remaining') ?? '—']]) {
    const span = document.createElement('span');
    span.innerHTML = '<span class="text-body-secondary"></span> <strong></strong>';
    span.firstChild.textContent = label + ':';
    span.lastChild.textContent = value;
    if (cls) span.lastChild.className = cls;
    meta.append(span);
  }
  show('headers', [...response.headers].map(([k, v]) => `${k}: ${v}`).join('\n'));
  const ctx = $('preview').getContext('2d');
  ctx.clearRect(0, 0, 256, 256);
  const type = response.headers.get('Content-Type') || '';
  if (type.includes('application/vnd.datatiles.dnt1')) {
    try {
      const tile = await decodeDNT1(buffer);
      const { header, values } = tile;
      const nodata = header.nodata, scale = header.scale ?? 1, offset = header.offset ?? 0;
      let lo = Infinity, hi = -Infinity, valid = 0;
      for (const raw of values) { const n = Number(raw); if (Number.isFinite(n) && n !== nodata) { const v = n * scale + offset; valid++; if (v < lo) lo = v; if (v > hi) hi = v; } }
      show('body', JSON.stringify({ header, cells: values.length, valid, min: valid ? lo : null, max: valid ? hi : null }, null, 2));
      const [h, w] = header.shape.slice(-2), canvas = $('preview');
      canvas.width = w; canvas.height = h;
      const image = ctx.createImageData(w, h);
      values.forEach((raw, i) => {
        const n = Number(raw);
        if (!Number.isFinite(n) || n === nodata) return;
        const f = ((n * scale + offset) - lo) / ((hi - lo) || 1);
        image.data.set([Math.round(68 + 185 * f), Math.round(1 + 230 * f), Math.round(84 + 50 * (1 - f)), 255], i * 4);
      });
      ctx.putImageData(image, 0, 0);
    } catch (error) { show('body', `DNT1 decoding failed: ${error.message}`); }
  } else {
    const text = new TextDecoder().decode(buffer);
    try { show('body', JSON.stringify(JSON.parse(text), null, 2)); } catch { show('body', text.slice(0, 20000)); }
  }
}

$('op').addEventListener('change', refreshUrl);
$('product').addEventListener('change', selectProduct);
$('domain').addEventListener('change', loadFrames);
$('day').addEventListener('change', loadFrames);
for (const id of ['frame', 'variable', 'z', 'x', 'y']) $(id).addEventListener('change', refreshUrl);
$('send').addEventListener('click', send);
$('curl').addEventListener('click', () => {
  const key = $('key').value.trim();
  const app = $('appId').value.trim();
  const command = `curl -sS ${key ? `-H 'X-API-Key: ${key}' ` : ''}${app ? `-H 'X-App-Id: ${app}' ` : ''}'${location.origin}${$('url').value}'`;
  navigator.clipboard.writeText(command).then(() => { $('curl').textContent = 'Copied'; setTimeout(() => { $('curl').textContent = 'Copy as curl'; }, 1500); });
});
loadProducts();

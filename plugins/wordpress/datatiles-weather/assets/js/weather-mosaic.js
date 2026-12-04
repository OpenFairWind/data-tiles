/*
 * DataTiles Weather Explorer — DOM-free multi-domain mosaic.
 *
 * A view tile (dz, x, y) is filled from one or more model domains ordered from
 * coarse to fine. Each domain is requested at its own capped zoom zD =
 * min(dz, domain.maxZoom); the view tile then covers a 2^-(dz-zD) sub-square of
 * that source tile, which is resampled onto the view grid either by nearest
 * neighbour (cells shown as stored) or, when enabled, by bilinear interpolation
 * of the physical values. Finite values of finer domains overwrite coarser ones,
 * reproducing the nested-mosaic rule already used by the repository importer.
 */
import { TILE_SIZE } from "./weather-core.js";

/** Source tile and sub-square of a view tile for a domain capped at zD. */
export function sourceRegion(dz, x, y, zD, size = TILE_SIZE) {
  const shift = Math.max(0, dz - zD);
  const f = 2 ** shift;
  const z = dz - shift;
  return {
    z, x: Math.floor(x / f), y: Math.floor(y / f), shift,
    ox: ((x % f) * size) / f, oy: ((y % f) * size) / f, span: size / f,
  };
}

/** Whether the domain at `index` participates at data zoom dz. */
export function domainActive(domains, index, dz, mode = "auto") {
  if (mode !== "auto") return domains[index].id === mode;
  if (index === 0) return true;
  return dz > domains[index - 1].maxZoom;
}

/** Domains (with their index) participating at data zoom dz. */
export function activeDomains(domains, dz, mode = "auto") {
  return domains.map((d, i) => ({ ...d, index: i })).filter((d) => domainActive(domains, d.index, dz, mode));
}

/**
 * Resample a source field region onto a view-sized output.
 * Writes only where the sampled value is finite; returns the count written.
 * `interpolate` applies bilinear interpolation of physical values when the
 * region is enlarged; a sample whose four neighbours are not all finite falls
 * back to the nearest stored cell so that no value is invented across nodata.
 */
export function resampleInto(out, domainOut, domainIndex, field, region, interpolate, size = TILE_SIZE) {
  const { width: w, height: h, data } = field;
  const sx = (region.span * w) / size / size;
  const sy = (region.span * h) / size / size;
  const ox = (region.ox * w) / size;
  const oy = (region.oy * h) / size;
  const bilinear = interpolate && region.shift > 0;
  let written = 0;
  for (let py = 0; py < size; py++) {
    const fy = oy + (py + 0.5) * sy;
    const ny = Math.min(h - 1, Math.floor(fy));
    for (let px = 0; px < size; px++) {
      const fx = ox + (px + 0.5) * sx;
      const nx = Math.min(w - 1, Math.floor(fx));
      let v = data[ny * w + nx];
      if (bilinear) {
        const gx = Math.min(w - 1, Math.max(0, fx - 0.5));
        const gy = Math.min(h - 1, Math.max(0, fy - 0.5));
        const x0 = Math.floor(gx);
        const y0 = Math.floor(gy);
        const x1 = Math.min(w - 1, x0 + 1);
        const y1 = Math.min(h - 1, y0 + 1);
        const a = data[y0 * w + x0];
        const b = data[y0 * w + x1];
        const c = data[y1 * w + x0];
        const d = data[y1 * w + x1];
        if (Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c) && Number.isFinite(d)) {
          const tx = gx - x0;
          const ty = gy - y0;
          v = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
        }
      }
      if (Number.isFinite(v)) {
        const i = py * size + px;
        out[i] = v;
        if (domainOut) domainOut[i] = domainIndex;
        written++;
      }
    }
  }
  return written;
}

/** Whether a field has no finite value (the domain does not cover the tile). */
export function isEmptyField(field) {
  if (!field) return true;
  for (let i = 0; i < field.data.length; i++) if (Number.isFinite(field.data[i])) return false;
  return true;
}

/** Coverage memory: tiles known to hold no finite value, and their descendants. */
export class CoverageIndex {
  constructor() { this.empty = new Set(); }
  key(scope, z, x, y) { return `${scope}|${z}/${x}/${y}`; }
  markEmpty(scope, z, x, y) { this.empty.add(this.key(scope, z, x, y)); }
  /**
   * True if this tile, or an ancestor at zoom >= trustZoom, is known to be
   * empty. Coarse tiles sample cell centres sparsely and may miss small or
   * sparse features, so their emptiness is trusted for descendants only from
   * trustZoom (about the domain's native resolution) upwards.
   */
  knownEmpty(scope, z, x, y, trustZoom = z) {
    if (this.empty.has(this.key(scope, z, x, y))) return true;
    for (let zz = z - 1, xx = x >> 1, yy = y >> 1; zz >= trustZoom; zz--, xx >>= 1, yy >>= 1) {
      if (this.empty.has(this.key(scope, zz, xx, yy))) return true;
    }
    return false;
  }
}

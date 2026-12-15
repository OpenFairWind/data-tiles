/*
 * DataTiles Weather Explorer — numeric tile source.
 *
 * Fetches `application/vnd.datatiles.dnt1` tiles from the DataTiles server's
 * direct NetCDF endpoint, decodes them with the repository's reference DNT1
 * decoder, and caches physical values. No image tile is requested.
 */
import { decodeDNT1 } from "./vendor/datatiles-client.js";
import { LruCache, apiUrl, maskOutsideRange, physicalField, tileUrl } from "./weather-core.js";

export const DNT1_MEDIA_TYPE = "application/vnd.datatiles.dnt1";

/** The server's own explanation of a refused request (e.g. an API key bound to another site), if it gives one. */
async function errorDetail(response) {
  try {
    const body = await response.json();
    const detail = typeof body?.detail === "string" ? body.detail : typeof body?.error === "string" ? body.error : "";
    return detail ? ` (${detail.slice(0, 200)})` : "";
  } catch {
    return "";
  }
}

export class NetCDFTileSource {
  constructor(baseUrl, options = {}) {
    this.baseUrl = String(baseUrl || "").replace(/\/+$/, "");
    this.fetch = options.fetch || globalThis.fetch.bind(globalThis);
    // A DataTiles Portal API key, bound to this site's origin by the portal. It is visible
    // to visitors, so the binding (not secrecy) is what keeps other sites from using it.
    this.apiKey = String(options.apiKey || "").trim();
    this.cache = new LruCache(options.cacheSize ?? 160);
    this.inflight = new Map();
    this.provenance = null;
    // Map "product|variable" -> [min, max] declared by the layer catalogue.
    this.validRanges = options.validRanges || new Map();
    this.maxConcurrent = options.maxConcurrent ?? 8;
    this.active = 0;
    this.queue = [];
  }

  headers(accept) {
    return this.apiKey ? { Accept: accept, "X-API-Key": this.apiKey } : { Accept: accept };
  }

  /** Request options: no cookies, so that relayed responses stay cacheable and anonymous. */
  init(accept) {
    return { headers: this.headers(accept), credentials: "omit" };
  }

  async discover() {
    const r = await this.fetch(apiUrl(this.baseUrl, "/api/netcdf"), this.init("application/json"));
    if (!r.ok) throw new Error(`discovery failed: HTTP ${r.status}${await errorDetail(r)}`);
    const body = await r.json();
    if (!body || !Array.isArray(body.products)) throw new Error("discovery response has no products list");
    return body.products;
  }

  /**
   * Frames of one archive day (server 1.4 `/frames`); without `date`, the
   * server answers with its most recent populated day.
   */
  async frames(product, domain, date) {
    const enc = encodeURIComponent;
    const r = await this.fetch(apiUrl(this.baseUrl, `/api/netcdf/${enc(product)}/${enc(domain)}/frames`, { date }), this.init("application/json"));
    if (r.status === 404) return { date: date || null, frames: [] };
    if (!r.ok) throw new Error(`frame listing failed: HTTP ${r.status}`);
    const body = await r.json();
    return { date: body.date ?? null, frames: Array.isArray(body.frames) ? body.frames.map(String) : [] };
  }

  key(q) {
    return `${q.product}|${q.domain}|${q.time}|${q.variable}|${q.z}/${q.x}/${q.y}`;
  }

  /** Cached physical field, or undefined when not yet loaded. */
  peek(q) {
    return this.cache.get(this.key(q));
  }

  /** Load one variable tile; resolves to a field or `null` when the server has none. */
  load(q) {
    const key = this.key(q);
    if (this.cache.has(key)) return Promise.resolve(this.cache.get(key));
    if (this.inflight.has(key)) return this.inflight.get(key);
    const p = this.schedule(() => this.request(q))
      .then((field) => {
        this.cache.set(key, field);
        return field;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  schedule(task) {
    return new Promise((resolve, reject) => {
      const run = () => {
        this.active++;
        task().then(resolve, reject).finally(() => {
          this.active--;
          const next = this.queue.shift();
          if (next) next.run();
        });
      };
      if (this.active < this.maxConcurrent) run(); else this.queue.push({ run, reject });
    });
  }

  /** Reject queued (not yet started) requests, e.g. after the user moved on. */
  cancelPending() {
    const dropped = this.queue.splice(0);
    for (const job of dropped) job.reject(new CancelledError());
  }

  async request(q) {
    const url = tileUrl(this.baseUrl, q);
    const r = await this.fetch(url, this.init(DNT1_MEDIA_TYPE));
    if (r.status === 404) return null;
    if (!r.ok) {
      let detail = "";
      try { detail = (await r.json()).detail || ""; } catch { /* non-JSON error body */ }
      throw new Error(`DNT1 tile HTTP ${r.status}${detail ? `: ${detail}` : ""}`);
    }
    const media = (r.headers.get("content-type") || "").split(";")[0].trim();
    if (media && media !== DNT1_MEDIA_TYPE) throw new Error(`unexpected media type ${media}`);
    this.provenance = {
      sourceCrs: r.headers.get("DataTiles-Source-CRS"),
      outputCrs: r.headers.get("DataTiles-Output-CRS"),
      algorithm: r.headers.get("DataTiles-Algorithm"),
      etag: r.headers.get("ETag"),
      url,
    };
    const decoded = await decodeDNT1(await r.arrayBuffer());
    const field = physicalField(decoded);
    field.masked = maskOutsideRange(field, this.validRanges.get(`${q.product}|${q.variable}`));
    return field;
  }
}

export class CancelledError extends Error {
  constructor() { super("request superseded"); this.name = "CancelledError"; }
}

/*
 * DataTiles Weather Explorer — weather-station observations.
 *
 * Station observations are point measurements relayed by the WordPress site
 * from a sensor-network portal. They are drawn as markers above the model
 * field and are never interpolated, assimilated or blended into it. In
 * real-time mode a marker shows the station's latest observation; in timeline
 * mode it shows the stored sample nearest the forecast time on the timeline,
 * provided that sample lies within a tolerance derived from the sampling
 * interval. The functions above StationOverlay are DOM-free and unit-tested.
 */
import { canonicalUnit, lonLatToWorld } from "./weather-core.js";

export const STATION_KEYS = ["temperature", "humidity", "pressure", "wind_speed", "wind_direction", "rain_rate"];

/** Marker quantity for a layer: explicit setting, or derived from the layer. */
export function markerVariable(setting, layer) {
  if (setting && setting !== "auto") return setting;
  if (!layer) return "temperature";
  if (layer.kind === "vector" && layer.product === "wrf5") return "wind";
  const byVariable = { T2C: "temperature", SLP: "pressure", RH2: "humidity", DELTA_RAIN: "rain_rate" };
  return byVariable[layer.variable] || "temperature";
}

export function parseTime(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : NaN;
}

/** Tolerance for "observation at time t": 1.5 × the median sampling interval, at least 30 min. */
export function sampleTolerance(times) {
  const ms = times.map(parseTime).filter(Number.isFinite);
  const gaps = [];
  for (let i = 1; i < ms.length; i++) if (ms[i] > ms[i - 1]) gaps.push(ms[i] - ms[i - 1]);
  gaps.sort((a, b) => a - b);
  const median = gaps.length ? gaps[gaps.length >> 1] : 0;
  return Math.max(30 * 60e3, 1.5 * median);
}

/**
 * The stored sample nearest a target instant, or null when none lies within
 * the tolerance or the value is missing. No value is interpolated.
 */
export function nearestSample(series, targetMs, tolerance = sampleTolerance(series?.t || [])) {
  if (!series || !Array.isArray(series.t) || !Number.isFinite(targetMs)) return null;
  let best = -1;
  let bestDelta = Infinity;
  for (let i = 0; i < series.t.length; i++) {
    const d = Math.abs(parseTime(series.t[i]) - targetMs);
    if (d < bestDelta) { bestDelta = d; best = i; }
  }
  if (best < 0 || bestDelta > tolerance) return null;
  const value = series.v[best];
  return Number.isFinite(value) ? { value, time: series.t[best], deltaMs: parseTime(series.t[best]) - targetMs } : null;
}

/**
 * Runs of consecutive finite samples, split at missing values and wherever two
 * samples lie further apart than the tolerance, so that a chart draws no line
 * across a gap in the record. Each run is a list of [timeMs, value].
 */
export function seriesSegments(series, tolerance = sampleTolerance(series?.t || [])) {
  const runs = [];
  let run = [];
  let last = NaN;
  for (let i = 0; i < (series?.t?.length || 0); i++) {
    const t = parseTime(series.t[i]);
    const v = series.v[i];
    if (!Number.isFinite(t) || !Number.isFinite(v)) { if (run.length) runs.push(run); run = []; last = NaN; continue; }
    if (run.length && !(t - last <= tolerance)) { runs.push(run); run = []; }
    run.push([t, v]);
    last = t;
  }
  if (run.length) runs.push(run);
  return runs;
}

/** Values of one station at an instant (timeline) or latest (realtime). */
export function stationReading(station, mode, targetMs) {
  const out = {};
  if (mode === "timeline") {
    for (const key of STATION_KEYS) {
      const s = station.series?.[key];
      const sample = nearestSample(s, targetMs);
      if (sample) out[key] = { ...sample, unit: s.unit };
    }
  } else {
    for (const key of STATION_KEYS) {
      const v = station.values?.[key];
      if (v && Number.isFinite(v.value)) out[key] = { value: v.value, time: station.last, deltaMs: 0, unit: v.unit };
    }
  }
  return out;
}

/** Whether an observation unit equals a layer's palette unit (so the palette colour applies). */
export function compatibleUnit(observedUnit, layerUnit) {
  return Boolean(observedUnit) && canonicalUnit(observedUnit) === canonicalUnit(layerUnit);
}

/** Screen position of a station, choosing the world copy nearest the view centre. */
export function stationScreen(map, station) {
  const w = lonLatToWorld(station.lon, station.lat);
  const dx = Math.round(map.center.x - w.x);
  return map.worldToScreen(w.x + dx, w.y);
}

/* ------------------------------------------------------------------ */

export class StationOverlay {
  /**
   * @param {object} cfg   stations configuration from WordPress
   * @param {object} hooks { onData(), onError(message) }
   */
  constructor(cfg, hooks) {
    this.cfg = cfg;
    this.hooks = hooks;
    this.latest = null;
    this.history = new Map();
    this.visible = true;
    this.timer = null;
  }

  url(window, series) {
    const u = new URL(this.cfg.endpoint, location.href);
    u.searchParams.set("window", window);
    u.searchParams.set("series", series ? "1" : "0");
    return u.toString();
  }

  async fetchJson(window, series) {
    const r = await fetch(this.url(window, series), { headers: { Accept: "application/json" }, credentials: "omit" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const body = await r.json();
    if (!body || !Array.isArray(body.stations)) throw new Error("unexpected response");
    return body;
  }

  /** Load the data the current mode needs and schedule refreshes. */
  start() {
    const load = async () => {
      if (document.hidden) return;
      try {
        if (this.cfg.mode === "timeline") {
          // The past hour arrives quickly; the past week (slow to build upstream) replaces it.
          if (!this.latest) {
            this.latest = await this.windowData("hour", true);
            this.hooks.onData();
          }
          this.latest = await this.windowData("week", true);
        } else {
          this.latest = await this.fetchJson("hour", false);
        }
        this.loadedAt = Date.now();
        this.hooks.onData();
        if (this.latest.complete === false || this.latest.stale) {
          // Some stations were unavailable upstream: try again sooner than the regular refresh.
          clearTimeout(this.retry);
          this.retry = setTimeout(() => { this.history.clear(); load(); }, 90e3);
        }
      } catch (err) {
        this.hooks.onError(err.message);
      }
    };
    load();
    const every = this.cfg.mode === "timeline" ? 15 * 60 : Math.max(60, this.cfg.refresh || 120);
    this.timer = setInterval(() => { this.history.clear(); load(); }, every * 1000);
    this.onVisible = () => { if (!document.hidden && Date.now() - (this.loadedAt || 0) > every * 1000) load(); };
    document.addEventListener("visibilitychange", this.onVisible);
  }

  /** Observations with series for a history window (memoised until the next refresh). */
  windowData(window, series = true) {
    const key = `${window}|${series}`;
    if (!this.history.has(key)) {
      const p = this.fetchJson(window, series).catch((err) => { this.history.delete(key); throw err; });
      this.history.set(key, p);
    }
    return this.history.get(key);
  }

  stations() {
    return this.latest?.stations || [];
  }

  /** Station under a screen point, if any (markers are 15 px in radius). */
  hit(map, sx, sy) {
    let best = null;
    let bestD = 18;
    for (const st of this.stations()) {
      const p = stationScreen(map, st);
      const d = Math.hypot(p.x - sx, p.y - sy);
      if (d < bestD) { best = st; bestD = d; }
    }
    return best;
  }

  stop() {
    clearInterval(this.timer);
    clearTimeout(this.retry);
    document.removeEventListener("visibilitychange", this.onVisible);
  }
}

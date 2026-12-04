/*
 * DataTiles Weather Explorer — interactive client.
 *
 * Mounts every `.dtw-root[data-dtw-config]` element rendered by the WordPress
 * block or shortcode. All portrayal happens here, in the browser, from decoded
 * DNT1 numeric arrays served by the DataTiles server; the server is never asked
 * for an image tile.
 */
import {
  ENDPOINT, TILE_SIZE, availableLayers, buildLut, canonicalUnit, colorizeField, compass, compilePalette,
  convert, domainsFor, formatFrameTime, formatValue, framesFor, isolineSegments, layerVariables,
  legendTicks, LruCache, mulberry32, nearestFrame, parseFrameTime, timelineDays, unitOptions, vectorMagnitude,
  windFromDirection, worldToTilePixel,
} from "./weather-core.js";
import { NetCDFTileSource } from "./weather-data.js";
import { SlippyMap, clamp } from "./weather-map.js";

const STRINGS = {
  loading: "Loading numeric tiles…",
  discoveryFailed: "The DataTiles server could not be reached or declared no NetCDF products.",
  noLayers: "No configured layer matches the products and variables declared by the DataTiles server.",
  play: "Play forecast", pause: "Pause", layers: "Layers", particles: "Particles", isolines: "Isolines",
  smooth: "Smooth display", info: "About this layer", close: "Close", zoomIn: "Zoom in", zoomOut: "Zoom out",
  fullscreen: "Full screen", model: "Model", timeline: "Forecast time", unit: "Change unit",
  noData: "No data at this location", noFrames: "The DataTiles server lists no frames for this model domain.", notice: "Uncertified numerical model output. Not for navigation.",
  source: "Source", storedUnit: "Stored unit", serverDerivation: "Server derivation", clientPortrayal: "Client portrayal",
  hintWheel: "Use Ctrl + scroll to zoom the map", hintWheelMac: "Use ⌘ + scroll to zoom the map",
  hintTouch: "Use two fingers to move the map", pointForecast: "Point forecast", from: "from", map: "Interactive weather map", tileError: "Some tiles failed to load",
};

const ICONS = {
  wind: "M3 8h11a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h8",
  thermometer: "M14 14.8V5a2 2 0 1 0-4 0v9.8a4 4 0 1 0 4 0zM12 9v7",
  gauge: "M12 20a8 8 0 1 1 8-8M12 12l4-4M6 12h1M12 6v1M17 12h1",
  droplet: "M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z",
  cloud: "M7 18h10a4 4 0 0 0 0-8 6 6 0 0 0-11.6 1.5A3.3 3.3 0 0 0 7 18z",
  rain: "M7 14h10a4 4 0 0 0 0-8 6 6 0 0 0-11.6 1.5A3.3 3.3 0 0 0 7 14zM8 17l-1 3M12 17l-1 3M16 17l-1 3",
  wave: "M2 12c2.5 0 2.5-3 5-3s2.5 3 5 3 2.5-3 5-3 2.5 3 5 3M2 17c2.5 0 2.5-3 5-3s2.5 3 5 3 2.5-3 5-3 2.5 3 5 3",
  layers: "M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5",
  info: "M12 8h.01M11 12h1v5h1M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z",
  play: "M8 5v14l11-7z", pause: "M7 5h4v14H7zM13 5h4v14h-4z",
  plus: "M12 5v14M5 12h14", minus: "M5 12h14", expand: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  close: "M6 6l12 12M18 6L6 18",
};

/* ------------------------------------------------------------------ */
/* DOM helpers (no HTML parsing of server- or admin-supplied strings). */
/* ------------------------------------------------------------------ */

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "dtw-icon");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[name] || ICONS.layers);
  svg.appendChild(path);
  return svg;
}

const UNIT_LABELS = { "m s-1": "m/s", degC: "°C", hPa: "hPa", "%": "%", m: "m", mm: "mm", degree: "°" };

/* ------------------------------------------------------------------ */
/* Explorer.                                                          */
/* ------------------------------------------------------------------ */

export class WeatherExplorer {
  constructor(root, config) {
    this.root = root;
    this.cfg = normaliseConfig(config);
    this.t = (k) => this.cfg.i18n[k] ?? STRINGS[k] ?? k;
    const validRanges = new Map();
    for (const layer of this.cfg.layers) {
      if (Array.isArray(layer.validRange)) for (const v of layerVariables(layer)) validRanges.set(`${layer.product}|${v}`, layer.validRange);
    }
    this.source = new NetCDFTileSource(this.cfg.serverUrl, { cacheSize: this.cfg.cacheTiles, validRanges });
    this.colorized = new LruCache(this.cfg.cacheTiles);
    this.stale = new Map();
    this.isoCache = new LruCache(96);
    this.state = {
      products: [], layers: [], layer: null, domain: null, frames: [], frame: null, playing: false,
      particles: this.cfg.particles && !matchMedia("(prefers-reduced-motion: reduce)").matches,
      isolines: null, smooth: this.cfg.smooth, units: loadUnits(), storedUnit: {}, pending: 0, errors: 0,
    };
    this.buildDom();
    this.map = new SlippyMap(this.mapEl, {
      center: this.cfg.center, zoom: this.cfg.zoom, minZoom: this.cfg.minZoom, maxZoom: this.cfg.maxZoom,
      basemap: this.cfg.basemap.enabled ? this.cfg.basemap : null, cooperative: this.cfg.cooperative,
    });
    this.map.on("render", () => this.render());
    this.map.on("move", () => { this.clearParticles(); this.placePicker(); });
    this.map.on("click", (e) => this.pick(e));
    this.map.on("hint", (kind) => this.showHint(kind));
    this.start();
  }

  /* ---------------- DOM ---------------- */

  buildDom() {
    const t = this.t;
    this.root.classList.add("dtw");
    this.root.replaceChildren();
    this.mapEl = h("div", { class: "dtw-mapbox", role: "application", "aria-label": t("map") });

    this.layerList = h("div", { class: "dtw-layer-list", role: "radiogroup", "aria-label": t("layers") });
    this.toggleParticles = switchControl(t("particles"), (on) => { this.state.particles = on; this.clearParticles(); this.syncParticles(); });
    this.toggleIsolines = switchControl(t("isolines"), (on) => { this.state.isolines = on; this.map.changed(); });
    this.toggleSmooth = switchControl(t("smooth"), (on) => { this.state.smooth = on; this.map.changed(); });
    this.menuButton = h("button", { class: "dtw-btn dtw-menu-toggle", type: "button", "aria-expanded": "false", "aria-label": t("layers"),
      onclick: () => this.toggleMenu() }, icon("layers"));
    this.menu = h("nav", { class: "dtw-ui dtw-menu", "aria-label": t("layers") },
      this.menuButton,
      h("div", { class: "dtw-menu-body" }, this.layerList,
        h("div", { class: "dtw-toggles" }, this.toggleParticles.el, this.toggleIsolines.el, this.toggleSmooth.el),
        h("button", { class: "dtw-btn dtw-info-btn", type: "button", onclick: () => this.toggleInfo(true) }, icon("info"), h("span", {}, t("info")))));

    this.modelSelect = h("select", { class: "dtw-select", "aria-label": t("model"), onchange: () => this.setDomain(this.modelSelect.value) });
    this.title = h("div", { class: "dtw-title" });
    this.header = h("div", { class: "dtw-ui dtw-header" },
      h("div", { class: "dtw-brand" }, this.cfg.title), this.title,
      h("label", { class: "dtw-model" }, h("span", {}, t("model")), this.modelSelect));

    this.zoomBox = h("div", { class: "dtw-ui dtw-zoom" },
      h("button", { class: "dtw-btn", type: "button", "aria-label": t("zoomIn"), onclick: () => this.zoomBy(1) }, icon("plus")),
      h("button", { class: "dtw-btn", type: "button", "aria-label": t("zoomOut"), onclick: () => this.zoomBy(-1) }, icon("minus")),
      h("button", { class: "dtw-btn", type: "button", "aria-label": t("fullscreen"), onclick: () => this.fullscreen() }, icon("expand")));

    this.legendCanvas = h("canvas", { class: "dtw-legend-bar", width: 256, height: 1, "aria-hidden": "true" });
    this.legendTicks = h("div", { class: "dtw-legend-ticks", "aria-hidden": "true" });
    this.unitButton = h("button", { class: "dtw-unit", type: "button", title: t("unit"), onclick: () => this.cycleUnit() });
    this.legendWarn = h("div", { class: "dtw-legend-warn", hidden: true });
    this.legend = h("div", { class: "dtw-ui dtw-legend" }, h("div", { class: "dtw-legend-row" }, this.unitButton,
      h("div", { class: "dtw-legend-scale" }, this.legendCanvas, this.legendTicks)), this.legendWarn);

    this.playButton = h("button", { class: "dtw-btn dtw-play", type: "button", "aria-label": t("play"), onclick: () => this.togglePlay() }, icon("play"));
    this.trackDays = h("div", { class: "dtw-track-days", "aria-hidden": "true" });
    this.trackTicks = h("div", { class: "dtw-track-ticks", "aria-hidden": "true" });
    this.handle = h("div", { class: "dtw-handle" }, h("span", { class: "dtw-handle-label" }));
    this.track = h("div", { class: "dtw-track", role: "slider", tabindex: 0, "aria-label": t("timeline"), "aria-valuemin": 0 },
      this.trackDays, this.trackTicks, this.handle);
    this.timeline = h("div", { class: "dtw-ui dtw-timeline" }, this.playButton, this.track);
    this.bindTimeline();

    this.picker = h("div", { class: "dtw-ui dtw-picker", hidden: true, role: "dialog", "aria-live": "polite" });
    this.info = h("aside", { class: "dtw-ui dtw-info", hidden: true, "aria-label": t("info") });
    this.progress = h("div", { class: "dtw-progress", "aria-hidden": "true" });
    this.status = h("div", { class: "dtw-status", role: "status", "aria-live": "polite" });
    this.hint = h("div", { class: "dtw-hint", "aria-hidden": "true" });
    const credits = [this.cfg.attribution, this.cfg.basemap.enabled ? this.cfg.basemap.attribution : ""].filter(Boolean).join(" · ");
    this.footer = h("div", { class: "dtw-ui dtw-footer" }, h("strong", {}, t("notice")), credits ? h("span", {}, credits) : null);

    this.root.append(this.mapEl, this.progress, this.header, this.menu, this.zoomBox, this.legend,
      this.timeline, this.picker, this.info, this.hint, this.status, this.footer);
    this.root.addEventListener("keydown", (e) => { if (e.key === "Escape") { this.closePicker(); this.toggleInfo(false); } });
  }

  toggleMenu(force) {
    const open = force ?? !this.menu.classList.contains("dtw-open");
    this.menu.classList.toggle("dtw-open", open);
    this.menuButton.setAttribute("aria-expanded", String(open));
  }

  zoomBy(d) {
    this.map.zoomAround(this.map.width / 2, this.map.height / 2, Math.round(this.map.zoom) + d);
  }

  fullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else this.root.requestFullscreen?.();
  }

  showHint(kind) {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
    this.hint.textContent = kind === "touch" ? this.t("hintTouch") : this.t(mac ? "hintWheelMac" : "hintWheel");
    this.hint.classList.add("dtw-visible");
    clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => this.hint.classList.remove("dtw-visible"), 1400);
  }

  setStatus(text, kind = "info") {
    this.status.textContent = text || "";
    this.status.dataset.kind = kind;
    this.status.hidden = !text;
  }

  /* ---------------- discovery ---------------- */

  async start() {
    this.setStatus(this.t("loading"));
    try {
      this.state.products = await this.source.discover();
    } catch (err) {
      this.setStatus(`${this.t("discoveryFailed")} (${err.message})`, "error");
      return;
    }
    this.state.layers = availableLayers(this.cfg.layers, this.state.products);
    if (!this.state.layers.length) { this.setStatus(this.t("noLayers"), "error"); return; }
    this.layerList.replaceChildren(...this.state.layers.map((layer) => {
      const b = h("button", { class: "dtw-layer", type: "button", role: "radio", "aria-checked": "false", "data-layer": layer.id,
        onclick: () => this.setLayer(layer.id) }, icon(layer.icon), h("span", {}, layer.label));
      return b;
    }));
    const initial = this.state.layers.find((l) => l.id === this.cfg.initialLayer) || this.state.layers[0];
    this.setStatus("");
    this.setLayer(initial.id);
    this.particleLoop();
  }

  product(id = this.state.layer?.product) {
    return this.state.products.find((p) => p.id === id);
  }

  setLayer(id) {
    const layer = this.state.layers.find((l) => l.id === id);
    if (!layer) return;
    const previousTime = this.state.frame;
    this.state.layer = layer;
    this.palette = compilePalette(layer.palette);
    this.lut = buildLut(this.palette);
    this.state.isolines = layer.isolines ? Boolean(layer.isolines.default) : false;
    this.toggleIsolines.set(this.state.isolines, !layer.isolines);
    this.toggleParticles.set(this.state.particles, layer.kind !== "vector");
    this.toggleSmooth.set(this.state.smooth, false);
    for (const b of this.layerList.children) b.setAttribute("aria-checked", String(b.dataset.layer === id));
    this.title.textContent = layer.quantity || layer.label;
    const product = this.product();
    const domains = domainsFor(product);
    const domain = domains.includes(this.state.domain) ? this.state.domain
      : domains.includes(this.cfg.domain) ? this.cfg.domain : domains[0];
    this.modelSelect.replaceChildren(...domains.map((d) => h("option", { value: d }, `${layer.product} · ${d}`)));
    this.setDomain(domain, previousTime);
    this.renderLegend();
    this.closePicker();
    if (!this.info.hidden) this.renderInfo();
  }

  async setDomain(domain, preferredTime = this.state.frame) {
    const token = (this.domainToken = (this.domainToken || 0) + 1);
    this.state.domain = domain;
    this.modelSelect.value = domain;
    this.stopPlay();
    let frames;
    try {
      frames = await this.listFrames(this.state.layer.product, domain);
    } catch (err) {
      if (token === this.domainToken) this.setStatus(`${this.t("discoveryFailed")} (${err.message})`, "error");
      return;
    }
    if (token !== this.domainToken) return;
    this.state.frames = frames;
    if (!frames.length) {
      this.setStatus(this.t("noFrames"), "error");
      return;
    }
    this.setStatus("");
    const useConfigured = !this.started && this.cfg.initialTime && frames.includes(this.cfg.initialTime);
    this.started = true;
    const initial = useConfigured ? this.cfg.initialTime : nearestFrame(frames, preferredTime ?? nowStamp());
    this.renderTimeline();
    this.setFrame(initial);
  }

  /** Frame stamps for the timeline: inline (server 1.3) or per-day listings (server 1.4). */
  async listFrames(productId, domain) {
    const key = `${productId}|${domain}`;
    this.frameCache = this.frameCache || new Map();
    if (this.frameCache.has(key)) return this.frameCache.get(key);
    const product = this.product(productId);
    let frames;
    if (Array.isArray(product?.frames)) {
      frames = framesFor(product, domain);
    } else {
      const latest = await this.source.frames(productId, domain);
      const days = timelineDays(latest.date, new Date(), this.cfg.maxDays);
      const lists = await Promise.all(days.map((d) => (d === latest.date ? latest : this.source.frames(productId, domain, d))));
      frames = [...new Set(lists.flatMap((l) => l.frames))].sort();
    }
    this.frameCache.set(key, frames);
    return frames;
  }

  setFrame(time) {
    if (!time) return;
    this.state.frame = time;
    const i = this.state.frames.indexOf(time);
    const n = this.state.frames.length;
    const pos = n > 1 ? i / (n - 1) : 0.5;
    this.handle.style.left = `${pos * 100}%`;
    const label = formatFrameTime(time, this.cfg.locale);
    this.handle.firstChild.textContent = label;
    this.track.setAttribute("aria-valuemax", String(Math.max(0, n - 1)));
    this.track.setAttribute("aria-valuenow", String(i));
    this.track.setAttribute("aria-valuetext", label);
    this.source.cancelPending();
    this.clearParticles();
    this.map.changed();
    if (this.pickState) this.updatePicker();
    if (!this.info.hidden) this.renderInfo();
  }

  /* ---------------- timeline ---------------- */

  renderTimeline() {
    const frames = this.state.frames;
    const n = frames.length;
    this.trackTicks.replaceChildren(...frames.map((f, i) => h("span", { style: `left:${n > 1 ? (100 * i) / (n - 1) : 50}%` })));
    const days = [];
    let lastDay = null;
    frames.forEach((f, i) => {
      const d = parseFrameTime(f);
      const key = d ? d.toISOString().slice(0, 10) : f;
      if (key !== lastDay) {
        lastDay = key;
        const label = d ? new Intl.DateTimeFormat(this.cfg.locale, { weekday: "short", day: "2-digit", timeZone: "UTC" }).format(d) : f;
        days.push(h("span", { style: `left:${n > 1 ? (100 * i) / (n - 1) : 50}%` }, label));
      }
    });
    this.trackDays.replaceChildren(...days);
    this.playButton.disabled = n < 2;
    this.timeline.classList.toggle("dtw-single", n < 2);
  }

  bindTimeline() {
    const fromEvent = (e) => {
      const r = this.track.getBoundingClientRect();
      const n = this.state.frames.length;
      if (!n) return;
      const i = Math.round(clamp((e.clientX - r.left) / r.width, 0, 1) * (n - 1));
      if (this.state.frames[i] !== this.state.frame) this.setFrame(this.state.frames[i]);
    };
    let dragging = false;
    this.track.addEventListener("pointerdown", (e) => { dragging = true; this.track.setPointerCapture(e.pointerId); this.stopPlay(); fromEvent(e); });
    this.track.addEventListener("pointermove", (e) => { if (dragging) fromEvent(e); });
    this.track.addEventListener("pointerup", () => { dragging = false; });
    this.track.addEventListener("keydown", (e) => {
      const i = this.state.frames.indexOf(this.state.frame);
      const map = { ArrowLeft: i - 1, ArrowDown: i - 1, ArrowRight: i + 1, ArrowUp: i + 1, Home: 0, End: this.state.frames.length - 1 };
      if (e.key === " ") { e.preventDefault(); this.togglePlay(); return; }
      if (!(e.key in map)) return;
      e.preventDefault();
      this.stopPlay();
      const j = clamp(map[e.key], 0, this.state.frames.length - 1);
      this.setFrame(this.state.frames[j]);
    });
  }

  togglePlay() { if (this.state.playing) this.stopPlay(); else this.play(); }

  stopPlay() {
    this.state.playing = false;
    this.playButton.replaceChildren(icon("play"));
    this.playButton.setAttribute("aria-label", this.t("play"));
  }

  async play() {
    if (this.state.frames.length < 2) return;
    this.state.playing = true;
    this.playButton.replaceChildren(icon("pause"));
    this.playButton.setAttribute("aria-label", this.t("pause"));
    while (this.state.playing) {
      const frames = this.state.frames;
      const next = frames[(frames.indexOf(this.state.frame) + 1) % frames.length];
      const started = performance.now();
      await Promise.race([this.preload(next), new Promise((r) => setTimeout(r, 6000))]);
      const wait = this.cfg.playbackMs - (performance.now() - started);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (!this.state.playing) break;
      this.setFrame(next);
    }
  }

  /** Load every visible tile of a frame before the timeline advances to it. */
  preload(time) {
    const z = this.dataZoom();
    const jobs = [];
    for (const t of this.map.visibleTiles(z)) {
      for (const variable of layerVariables(this.state.layer)) jobs.push(this.loadField(variable, time, t).catch(() => null));
    }
    return Promise.all(jobs);
  }

  /* ---------------- data access ---------------- */

  dataZoom() {
    return clamp(Math.floor(this.map.zoom + 0.3), this.cfg.minDataZoom, this.cfg.maxDataZoom);
  }

  query(variable, time, t) {
    return { product: this.state.layer.product, domain: this.state.domain, time, variable, z: t.z, x: t.x, y: t.y };
  }

  loadField(variable, time, t) {
    const q = this.query(variable, time, t);
    if (this.source.peek(q) !== undefined) return Promise.resolve(this.source.peek(q));
    this.state.pending++;
    this.updateProgress();
    return this.source.load(q).then((field) => {
      if (field && field.unit !== undefined) this.noteStoredUnit(variable, field.unit);
      return field;
    }).catch((err) => {
      if (err.name !== "CancelledError") {
        this.state.errors++;
        this.setStatus(`${this.t("tileError")}: ${err.message}`, "error");
      }
      throw err;
    }).finally(() => {
      this.state.pending--;
      this.updateProgress();
      this.map.changed();
    });
  }

  noteStoredUnit(variable, unit) {
    if (this.state.storedUnit[variable] === unit) return;
    this.state.storedUnit[variable] = unit;
    this.renderLegend();
  }

  updateProgress() {
    this.progress.classList.toggle("dtw-active", this.state.pending > 0);
  }

  /** Return the physical field (or derived magnitude) for the active layer, or undefined. */
  layerField(time, t) {
    const layer = this.state.layer;
    if (layer.kind === "vector") {
      const u = this.source.peek(this.query(layer.u, time, t));
      const v = this.source.peek(this.query(layer.v, time, t));
      if (u === null || v === null) return null;
      if (!u || !v) return undefined;
      return { u, v, scalar: vectorMagnitude(u, v) };
    }
    const f = this.source.peek(this.query(layer.variable, time, t));
    if (f === null) return null;
    return f ? { scalar: f } : undefined;
  }

  ensureLayerTiles(time, t) {
    for (const variable of layerVariables(this.state.layer)) {
      if (this.source.peek(this.query(variable, time, t)) === undefined) this.loadField(variable, time, t).catch(() => {});
    }
  }

  /* ---------------- rendering ---------------- */

  render() {
    if (!this.state.layer || !this.state.frame) return;
    const map = this.map;
    const { ctx } = map.layer("field");
    ctx.clearRect(0, 0, map.width, map.height);
    ctx.imageSmoothingEnabled = this.state.smooth;
    ctx.imageSmoothingQuality = "high";
    ctx.globalAlpha = this.cfg.opacity;
    const z = this.dataZoom();
    const time = this.state.frame;
    const layerKey = `${this.state.layer.id}|${this.state.domain}`;
    const tiles = map.visibleTiles(z);
    const iso = map.layer("isolines").ctx;
    iso.clearRect(0, 0, map.width, map.height);
    const drawIso = this.state.isolines && this.state.layer.isolines;

    for (const t of tiles) {
      const r = map.tileRect(t.z, t.ux, t.y);
      const pos = `${t.z}/${t.x}/${t.y}`;
      const key = `${layerKey}|${time}|${pos}`;
      let canvas = this.colorized.get(key);
      if (!canvas) {
        const f = this.layerField(time, t);
        if (f === undefined) this.ensureLayerTiles(time, t);
        else if (f) canvas = this.colorized.set(key, this.colorize(f.scalar));
      }
      if (canvas) {
        this.stale.set(`${layerKey}|${pos}`, canvas);
        ctx.drawImage(canvas, r.x, r.y, r.size + 0.5, r.size + 0.5);
      } else {
        const fallback = this.stale.get(`${layerKey}|${pos}`) || this.ancestor(layerKey, time, t);
        if (fallback) ctx.drawImage(fallback.canvas || fallback, ...(fallback.src || []), r.x, r.y, r.size + 0.5, r.size + 0.5);
      }
      if (drawIso) this.drawIsolines(iso, time, t, r);
    }
    ctx.globalAlpha = 1;
    if (this.stale.size > 512) this.stale.clear();
    this.syncParticles();
  }

  /** A cached coarser tile of the same frame covering tile t, with its source rectangle. */
  ancestor(layerKey, time, t) {
    for (let up = 1; up <= 3 && t.z - up >= 0; up++) {
      const f = 2 ** up;
      const px = Math.floor(t.x / f);
      const py = Math.floor(t.y / f);
      const c = this.colorized.get(`${layerKey}|${time}|${t.z - up}/${px}/${py}`);
      if (c) {
        const s = TILE_SIZE / f;
        return { canvas: c, src: [(t.x % f) * s, (t.y % f) * s, s, s] };
      }
    }
    return null;
  }

  colorize(field) {
    const canvas = document.createElement("canvas");
    canvas.width = field.width;
    canvas.height = field.height;
    const ctx = canvas.getContext("2d");
    const image = ctx.createImageData(field.width, field.height);
    colorizeField(field, this.palette, image.data);
    ctx.putImageData(image, 0, 0);
    return canvas;
  }

  drawIsolines(ctx, time, t, r) {
    const spec = this.state.layer.isolines;
    const f = this.layerField(time, t);
    if (!f) return;
    const pxScreen = r.size / f.scalar.width;
    const stride = this.isolineStride(pxScreen);
    const key = `${this.state.layer.id}|${this.state.domain}|${time}|${t.z}/${t.x}/${t.y}|${stride}`;
    let segs = this.isoCache.get(key);
    if (!segs) segs = this.isoCache.set(key, isolineSegments(f.scalar, spec.interval, spec.base ?? 0, stride));
    if (!segs.length) return;
    const k = r.size / f.scalar.width;
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.size, r.size);
    ctx.clip();
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(255,255,255,0.72)";
    ctx.beginPath();
    for (const s of segs) {
      ctx.moveTo(r.x + s[0] * k, r.y + s[1] * k);
      ctx.lineTo(r.x + s[2] * k, r.y + s[3] * k);
    }
    ctx.stroke();
    // One label per level per tile, at the first segment encountered.
    ctx.font = "600 11px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const option = this.unitOption();
    const seen = new Set();
    for (const s of segs) {
      if (seen.has(s[4])) continue;
      seen.add(s[4]);
      const x = r.x + ((s[0] + s[2]) / 2) * k;
      const y = r.y + ((s[1] + s[3]) / 2) * k;
      if (x < r.x + 12 || x > r.x + r.size - 12 || y < r.y + 8 || y > r.y + r.size - 8) continue;
      const text = formatValue(convert(s[4], option), option.factor < 0.1 ? 2 : 0);
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(20,28,38,0.75)";
      ctx.strokeText(text, x, y);
      ctx.fillStyle = "#fff";
      ctx.fillText(text, x, y);
    }
    ctx.restore();
  }

  /** Sampling stride in tile pixels: at least the configured value and about 3 screen pixels. */
  isolineStride(pxScreen) {
    return Math.max(this.cfg.isolineStride, Math.ceil(3 / pxScreen));
  }

  /* ---------------- particles ---------------- */

  syncParticles() {
    const active = this.state.particles && this.state.layer?.kind === "vector";
    if (!active) this.clearParticles(true);
  }

  clearParticles(all = false) {
    const p = this.map?.layer("particles");
    if (p) p.ctx.clearRect(0, 0, this.map.width, this.map.height);
    if (all) this.particles = null;
  }

  seedParticles() {
    const rnd = mulberry32(0x5eed);
    const count = Math.min(this.cfg.particleMax, Math.round((this.map.width * this.map.height) / 1400));
    this.random = rnd;
    this.particles = Array.from({ length: count }, () => this.spawn({}));
  }

  spawn(p) {
    p.x = this.random() * this.map.width;
    p.y = this.random() * this.map.height;
    p.age = Math.floor(this.random() * 80);
    p.life = 40 + Math.floor(this.random() * 60);
    return p;
  }

  sampleVector(sx, sy) {
    const z = this.dataZoom();
    const w = this.map.screenToWorld(sx, sy);
    const tp = worldToTilePixel(w.x, w.y, z);
    if (!tp.valid) return null;
    const layer = this.state.layer;
    const u = this.source.peek(this.query(layer.u, this.state.frame, tp));
    const v = this.source.peek(this.query(layer.v, this.state.frame, tp));
    if (!u || !v) return null;
    const i = Math.floor((tp.py * u.height) / TILE_SIZE) * u.width + Math.floor((tp.px * u.width) / TILE_SIZE);
    const uu = u.data[i];
    const vv = v.data[i];
    return Number.isFinite(uu) && Number.isFinite(vv) ? [uu, vv] : null;
  }

  particleLoop() {
    const step = () => {
      this.particleFrame = requestAnimationFrame(step);
      if (document.hidden || !this.state.particles || this.state.layer?.kind !== "vector" || this.map.pointers.size) return;
      if (!this.particles) this.seedParticles();
      const { ctx } = this.map.layer("particles");
      const w = this.map.width;
      const hgt = this.map.height;
      ctx.save();
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = "rgba(0,0,0,0.92)";
      ctx.fillRect(0, 0, w, hgt);
      ctx.restore();
      ctx.lineWidth = 1.1;
      ctx.strokeStyle = "rgba(255,255,255,0.82)";
      ctx.beginPath();
      const k = this.cfg.particleSpeed;
      for (const p of this.particles) {
        const vec = p.age < p.life ? this.sampleVector(p.x, p.y) : null;
        if (!vec) { this.spawn(p); p.age = 0; continue; }
        const nx = p.x + vec[0] * k;
        const ny = p.y - vec[1] * k;
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(nx, ny);
        p.x = nx; p.y = ny; p.age++;
        if (nx < 0 || ny < 0 || nx > w || ny > hgt) p.age = p.life;
      }
      ctx.stroke();
    };
    this.particleFrame = requestAnimationFrame(step);
  }

  /* ---------------- units and legend ---------------- */

  storedUnit() {
    const layer = this.state.layer;
    const variable = layer.kind === "vector" ? layer.u : layer.variable;
    return this.state.storedUnit[variable] ?? layer.unit;
  }

  unitOption() {
    const options = unitOptions(this.storedUnit());
    const chosen = this.state.units[this.state.layer.id];
    return options.find((o) => o.id === chosen) || options[0];
  }

  cycleUnit() {
    const options = unitOptions(this.storedUnit());
    const i = options.indexOf(this.unitOption());
    this.state.units[this.state.layer.id] = options[(i + 1) % options.length].id;
    saveUnits(this.state.units);
    this.renderLegend();
    this.map.changed();
    if (this.pickState) this.updatePicker();
    if (!this.info.hidden) this.renderInfo();
  }

  displayUnitLabel(option = this.unitOption()) {
    return option.label || UNIT_LABELS[canonicalUnit(this.storedUnit())] || this.storedUnit() || "";
  }

  renderLegend() {
    const layer = this.state.layer;
    if (!layer) return;
    const ctx = this.legendCanvas.getContext("2d");
    const img = ctx.createImageData(256, 1);
    for (let i = 0; i < 256; i++) img.data.set(this.lut.table.subarray(i * 4 * 4, i * 4 * 4 + 4), i * 4);
    ctx.putImageData(img, 0, 0);
    const option = this.unitOption();
    this.unitButton.textContent = UNIT_LABELS[option.label] || option.label || this.storedUnit() || "";
    this.legendTicks.replaceChildren(...legendTicks(this.palette, option, 6).map((tk) =>
      h("span", { style: `left:${(tk.position * 100).toFixed(2)}%` }, formatValue(tk.value, 0))));
    const mismatch = this.unitMismatch();
    this.legendWarn.hidden = !mismatch && !layer.note;
    this.legendWarn.textContent = mismatch || layer.note || "";
    this.legendWarn.title = this.legendWarn.textContent;
  }

  unitMismatch() {
    const layer = this.state.layer;
    const stored = this.storedUnit();
    if (canonicalUnit(stored) === canonicalUnit(layer.unit)) return "";
    return `Stored unit “${stored}” differs from the palette unit “${layer.unit}”.`;
  }

  /* ---------------- picker ---------------- */

  pick(e) {
    if (!this.state.layer) return;
    this.pickState = { world: e.world, lonLat: e.lonLat, series: null };
    this.updatePicker();
  }

  closePicker() {
    this.pickState = null;
    this.picker.hidden = true;
  }

  placePicker() {
    if (!this.pickState) return;
    const s = this.map.worldToScreen(this.pickState.world.x, this.pickState.world.y);
    this.picker.style.transform = `translate(${Math.round(s.x)}px, ${Math.round(s.y)}px)`;
    // Open below the point when the card would be clipped by the map's top edge.
    const card = this.picker.firstChild;
    const needed = (card && card.offsetHeight ? card.offsetHeight : 200) + 70;
    this.picker.classList.toggle("dtw-below", s.y < needed);
  }

  async valuesAt(time, world) {
    const z = this.dataZoom();
    const tp = worldToTilePixel(((world.x % 1) + 1) % 1, world.y, z);
    if (!tp.valid) return null;
    const layer = this.state.layer;
    const fields = await Promise.all(layerVariables(layer).map((v) => this.loadField(v, time, tp).catch(() => null)));
    if (fields.some((f) => !f)) return { tp, value: NaN };
    const idx = (f) => Math.floor((tp.py * f.height) / TILE_SIZE) * f.width + Math.floor((tp.px * f.width) / TILE_SIZE);
    if (layer.kind === "vector") {
      const u = fields[0].data[idx(fields[0])];
      const v = fields[1].data[idx(fields[1])];
      return { tp, value: Math.hypot(u, v), u, v, dir: windFromDirection(u, v) };
    }
    return { tp, value: fields[0].data[idx(fields[0])] };
  }

  async updatePicker() {
    const ps = this.pickState;
    if (!ps) return;
    const token = (this.pickToken = (this.pickToken || 0) + 1);
    const time = this.state.frame;
    const result = await this.valuesAt(time, ps.world);
    if (token !== this.pickToken || this.pickState !== ps) return;
    const option = this.unitOption();
    const t = this.t;
    const lat = ps.lonLat.lat.toFixed(3);
    const lon = ps.lonLat.lon.toFixed(3);
    const children = [];
    if (!result || !Number.isFinite(result.value)) {
      children.push(h("div", { class: "dtw-pick-value dtw-nodata" }, t("noData")));
    } else {
      const main = h("div", { class: "dtw-pick-value" }, formatValue(convert(result.value, option)), h("small", {}, ` ${this.displayUnitLabel(option)}`));
      children.push(main);
      if (Number.isFinite(result.dir)) {
        const arrow = h("span", { class: "dtw-arrow", style: `transform:rotate(${(result.dir + 180) % 360}deg)`, "aria-hidden": "true" }, "↑");
        children.push(h("div", { class: "dtw-pick-dir" }, arrow, ` ${t("from")} ${compass(result.dir)} ${Math.round(result.dir)}°`));
      }
    }
    const tp = result?.tp;
    children.push(h("div", { class: "dtw-pick-meta" }, `${lat}°, ${lon}°`),
      h("div", { class: "dtw-pick-meta" }, formatFrameTime(time, this.cfg.locale)),
      tp ? h("div", { class: "dtw-pick-meta" }, `DNT1 ${tp.z}/${tp.x}/${tp.y} · px ${tp.px},${tp.py}`) : null);
    this.sparkCanvas = this.state.frames.length > 1 ? h("canvas", { class: "dtw-spark", width: 220, height: 56, "aria-label": t("pointForecast") }) : null;
    const close = h("button", { class: "dtw-pick-close", type: "button", "aria-label": t("close"), onclick: () => this.closePicker() }, icon("close"));
    this.picker.replaceChildren(h("div", { class: "dtw-pick-card" }, close, ...children,
      this.sparkCanvas ? h("div", { class: "dtw-pick-spark" }, h("div", { class: "dtw-pick-meta" }, t("pointForecast")), this.sparkCanvas) : null));
    this.picker.hidden = false;
    this.placePicker();
    if (this.sparkCanvas) this.drawSeries(ps, token);
  }

  async drawSeries(ps, token) {
    const frames = this.state.frames.slice(0, this.cfg.seriesMax);
    if (!ps.series || ps.seriesLayer !== this.state.layer.id || ps.seriesDomain !== this.state.domain) {
      ps.series = new Array(frames.length).fill(NaN);
      ps.seriesLayer = this.state.layer.id;
      ps.seriesDomain = this.state.domain;
      ps.seriesLoaded = false;
    }
    this.paintSeries(ps, frames);
    if (ps.seriesLoaded) return;
    for (let i = 0; i < frames.length; i++) {
      if (Number.isFinite(ps.series[i])) continue;
      const r = await this.valuesAt(frames[i], ps.world);
      if (this.pickState !== ps) return;
      ps.series[i] = r ? r.value : NaN;
      if (token === this.pickToken) this.paintSeries(ps, frames);
    }
    ps.seriesLoaded = true;
  }

  paintSeries(ps, frames) {
    const c = this.sparkCanvas;
    if (!c) return;
    const ctx = c.getContext("2d");
    const W = c.width;
    const H = c.height;
    ctx.clearRect(0, 0, W, H);
    const option = this.unitOption();
    const vals = ps.series.map((v) => convert(v, option));
    const finite = vals.filter(Number.isFinite);
    if (!finite.length) return;
    const lo = Math.min(...finite);
    const hi = Math.max(...finite);
    const span = hi - lo || 1;
    const x = (i) => 4 + ((W - 8) * i) / Math.max(1, frames.length - 1);
    const y = (v) => H - 14 - ((H - 22) * (v - lo)) / span;
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let pen = false;
    vals.forEach((v, i) => {
      if (!Number.isFinite(v)) { pen = false; return; }
      if (pen) ctx.lineTo(x(i), y(v)); else ctx.moveTo(x(i), y(v));
      pen = true;
    });
    ctx.stroke();
    const cur = frames.indexOf(this.state.frame);
    if (cur >= 0) {
      ctx.fillStyle = "#ffd166";
      ctx.fillRect(x(cur) - 0.75, 2, 1.5, H - 14);
    }
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    ctx.font = "10px system-ui, sans-serif";
    ctx.textBaseline = "bottom";
    ctx.fillText(`${formatValue(lo)}–${formatValue(hi)} ${this.displayUnitLabel(option)}`, 4, H);
  }

  /* ---------------- provenance panel ---------------- */

  toggleInfo(open) {
    this.info.hidden = !open;
    if (open) this.renderInfo();
  }

  renderInfo() {
    const t = this.t;
    const layer = this.state.layer;
    if (!layer) return;
    const prov = this.source.provenance || {};
    const option = this.unitOption();
    const vars = layerVariables(layer).join(", ");
    const dl = (pairs) => h("dl", {}, ...pairs.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v ?? "—")]));
    const portrayal = [
      ["Palette", `${layer.palette.length} stops, ${this.palette.min}…${this.palette.max} ${layer.unit}; linear RGBA interpolation sampled into a 1024-entry table; nodata transparent; opacity ${this.cfg.opacity}`],
      ["Display interpolation", this.state.smooth ? "browser bilinear smoothing of coloured cells (display only)" : "none (cells drawn as stored)"],
      ["Display unit", option.factor === 1 && option.offset === 0 ? `${this.displayUnitLabel(option)} (as stored)` : `${this.displayUnitLabel(option)} = stored × ${option.factor}${option.offset ? ` + ${option.offset}` : ""}`],
    ];
    if (layer.kind === "vector") {
      portrayal.unshift(["Derived quantity", `speed = √(${layer.u}² + ${layer.v}²) per co-registered cell; direction = atan2(−u, −v) (meteorological, from)`]);
      portrayal.push(["Particles", this.state.particles ? `visual cue only: screen displacement ${this.cfg.particleSpeed} px per (m s⁻¹) per frame from the nearest stored cell; not trajectories` : "off"]);
    }
    if (Array.isArray(layer.validRange)) portrayal.unshift(["Valid range", `values outside [${layer.validRange[0]}, ${layer.validRange[1]}] ${layer.unit} are treated as missing (declared by the layer catalogue)`]);
    if (layer.isolines) portrayal.push(["Isolines", this.state.isolines ? `marching squares on every ${this.cfg.isolineStride}th tile pixel or coarser (about 3 screen px), interval ${layer.isolines.interval} ${layer.unit}, linear interpolation along cell edges, cells containing nodata skipped` : "off"]);
    this.info.replaceChildren(...[
      h("button", { class: "dtw-info-close", type: "button", "aria-label": t("close"), onclick: () => this.toggleInfo(false) }, icon("close")),
      h("h3", {}, layer.quantity || layer.label),
      h("h4", {}, t("source")),
      dl([
        ["Server", this.cfg.serverUrl || location.origin],
        ["Endpoint", ENDPOINT],
        ["Product / domain", `${layer.product} / ${this.state.domain}`],
        ["Frame", this.state.frame],
        ["Variables", vars],
        [t("storedUnit"), String(this.storedUnit() ?? "—")],
        ["Media type", "application/vnd.datatiles.dnt1 (numeric)"],
      ]),
      h("h4", {}, t("serverDerivation")),
      dl([["Algorithm", prov.algorithm], ["Source CRS", prov.sourceCrs], ["Output grid", prov.outputCrs], ["Data zoom", String(this.dataZoom())]]),
      h("h4", {}, t("clientPortrayal")),
      dl(portrayal),
      layer.note ? h("p", { class: "dtw-note" }, layer.note) : null,
      this.unitMismatch() ? h("p", { class: "dtw-note" }, this.unitMismatch()) : null,
      this.cfg.attribution ? h("p", {}, this.cfg.attribution) : null,
      h("p", { class: "dtw-warning" }, t("notice")),
    ].filter(Boolean));
  }

  destroy() {
    this.state.playing = false;
    cancelAnimationFrame(this.particleFrame);
    this.map.destroy();
  }
}

/* ------------------------------------------------------------------ */

function switchControl(label, onchange) {
  const input = h("input", { type: "checkbox", role: "switch" });
  input.addEventListener("change", () => onchange(input.checked));
  const el = h("label", { class: "dtw-switch" }, input, h("span", { class: "dtw-switch-track", "aria-hidden": "true" }), h("span", {}, label));
  return {
    el,
    set(on, disabled) { input.checked = Boolean(on); input.disabled = Boolean(disabled); el.hidden = Boolean(disabled); },
  };
}

/** Current UTC instant as a `YYYYMMDDZhhmm` frame stamp. */
function nowStamp(now = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}Z${p(now.getUTCHours())}${p(now.getUTCMinutes())}`;
}

function loadUnits() {
  try { return JSON.parse(localStorage.getItem("datatiles-weather-units") || "{}") || {}; } catch { return {}; }
}

function saveUnits(units) {
  try { localStorage.setItem("datatiles-weather-units", JSON.stringify(units)); } catch { /* storage unavailable */ }
}

export function normaliseConfig(c = {}) {
  const num = (v, d) => (Number.isFinite(Number(v)) && v !== "" && v !== null ? Number(v) : d);
  const center = Array.isArray(c.center) && c.center.length === 2 ? c.center.map(Number) : [40.8, 14.25];
  return {
    serverUrl: String(c.serverUrl ?? "").replace(/\/+$/, ""),
    title: c.title || "DataTiles Weather",
    layers: Array.isArray(c.layers) ? c.layers : [],
    initialLayer: c.initialLayer || null,
    initialTime: c.initialTime || null,
    domain: c.domain || null,
    center,
    zoom: num(c.zoom, 5),
    minZoom: num(c.minZoom, 2),
    maxZoom: num(c.maxZoom, 11),
    minDataZoom: num(c.minDataZoom, 0),
    maxDataZoom: num(c.maxDataZoom, 7),
    opacity: clamp(num(c.opacity, 0.85), 0.1, 1),
    particles: c.particles !== false,
    particleMax: num(c.particleMax, 4000),
    particleSpeed: num(c.particleSpeed, 0.25),
    smooth: c.smooth !== false,
    cooperative: c.cooperative !== false,
    playbackMs: num(c.playbackMs, 900),
    maxDays: clamp(num(c.maxDays, 7), 1, 31),
    isolineStride: clamp(Math.round(num(c.isolineStride, 4)), 1, 32),
    seriesMax: num(c.seriesMax, 72),
    cacheTiles: num(c.cacheTiles, 160),
    basemap: { enabled: Boolean(c.basemap?.enabled && c.basemap?.url), url: c.basemap?.url || "", attribution: c.basemap?.attribution || "", maxZoom: num(c.basemap?.maxZoom, 19) },
    attribution: c.attribution || "",
    locale: c.locale || (typeof document !== "undefined" ? document.documentElement.lang : "") || "en",
    i18n: c.i18n || {},
  };
}

export function mountAll(scope = document) {
  const instances = [];
  for (const root of scope.querySelectorAll(".dtw-root[data-dtw-config]")) {
    if (root.dataset.dtwMounted) continue;
    root.dataset.dtwMounted = "1";
    try {
      instances.push(new WeatherExplorer(root, JSON.parse(root.dataset.dtwConfig)));
    } catch (err) {
      root.textContent = `DataTiles Weather could not start: ${err.message}`;
    }
  }
  return instances;
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => mountAll());
  else mountAll();
}

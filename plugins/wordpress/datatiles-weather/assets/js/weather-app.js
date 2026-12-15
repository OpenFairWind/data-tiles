/*
 * DataTiles Weather Explorer — interactive client.
 *
 * Mounts every `.dtw-root[data-dtw-config]` element rendered by the WordPress
 * block or shortcode. All portrayal happens here, in the browser, from decoded
 * DNT1 numeric arrays served by the DataTiles server; the server is never asked
 * for an image tile.
 */
import {
  ENDPOINT, TILE_SIZE, availableLayers, lonLatToWorld, buildLut, canonicalUnit, colorizeField, compass, compilePalette,
  convert, formatFrameTime, formatValue, framesFor, isolineSegments, layerVariables, legendTicks, LruCache,
  mulberry32, nearestFrame, parseFrameTime, resolveModels, timelineDays, unitOptions, vectorMagnitude,
  windFromDirection, worldToTilePixel,
} from "./weather-core.js";
import { NetCDFTileSource } from "./weather-data.js";
import { SlippyMap, clamp } from "./weather-map.js";
import { CoverageIndex, activeDomains, isEmptyField, resampleInto, sourceRegion } from "./weather-mosaic.js";
import { followTheme } from "./weather-theme.js";
import { STATION_KEYS, StationOverlay, compatibleUnit, markerVariable, parseTime, seriesSegments, stationReading, stationScreen } from "./weather-stations.js";

const STRINGS = {
  loading: "Loading numeric tiles…",
  discoveryFailed: "The DataTiles server could not be reached or declared no NetCDF products.",
  noLayers: "No configured layer matches the products and variables declared by the DataTiles server.",
  play: "Play forecast", pause: "Pause", layers: "Layers", particles: "Particles", isolines: "Isolines",
  smooth: "Interpolate when zooming", info: "About this layer", close: "Close", zoomIn: "Zoom in", zoomOut: "Zoom out",
  fullscreen: "Full screen", exitFullscreen: "Exit full screen", model: "Domain", auto: "Auto", timeline: "Forecast time", unit: "Change unit",
  noData: "No data at this location", noFrames: "The DataTiles server lists no frames for this model domain.",
  notice: "Uncertified numerical model output. Not for navigation.",
  source: "Source", storedUnit: "Stored unit", serverDerivation: "Server derivation", clientPortrayal: "Client portrayal",
  hintWheel: "Use Ctrl + scroll to zoom the map", hintWheelMac: "Use ⌘ + scroll to zoom the map",
  hintTouch: "Use two fingers to move the map", pointForecast: "Point forecast", from: "from",
  map: "Interactive weather map", tileError: "Some tiles failed to load",
  stations: "Stations", observed: "Observed", noObservation: "No observation near this time", stationHistory: "Station history",
  stationsFailed: "Station observations could not be loaded", latest: "Latest", forecastHere: "Forecast here",
};

const ICONS = {
  wind: "M3 8h11a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h8",
  thermometer: "M14 14.8V5a2 2 0 1 0-4 0v9.8a4 4 0 1 0 4 0zM12 9v7",
  gauge: "M12 20a8 8 0 1 1 8-8M12 12l4-4M6 12h1M12 6v1M17 12h1",
  droplet: "M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z",
  cloud: "M7 18h10a4 4 0 0 0 0-8 6 6 0 0 0-11.6 1.5A3.3 3.3 0 0 0 7 18z",
  rain: "M7 14h10a4 4 0 0 0 0-8 6 6 0 0 0-11.6 1.5A3.3 3.3 0 0 0 7 14zM8 17l-1 3M12 17l-1 3M16 17l-1 3",
  wave: "M2 12c2.5 0 2.5-3 5-3s2.5 3 5 3 2.5-3 5-3 2.5 3 5 3M2 17c2.5 0 2.5-3 5-3s2.5 3 5 3 2.5-3 5-3 2.5 3 5 3",
  current: "M3 7h13l-3-3M3 7l0 0M21 17H8l3 3M5 12h14",
  particles: "M6 7h.01M12 5h.01M18 8h.01M8 13h.01M15 12h.01M5 18h.01M11 18h.01M18 17h.01",
  layers: "M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5",
  info: "M12 8h.01M11 12h1v5h1M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z",
  play: "M8 5v14l11-7z", pause: "M7 5h4v14H7zM13 5h4v14h-4z",
  plus: "M12 5v14M5 12h14", minus: "M5 12h14", expand: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  collapse: "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5",
  close: "M6 6l12 12M18 6L6 18",
};

const UNIT_LABELS = { "m s-1": "m/s", degC: "°C", hPa: "hPa", "%": "%", m: "m", mm: "mm", degree: "°", s: "s", 1: "1", "mm h-1": "mm/h" };
const STATION_LABELS = { temperature: "Temperature", humidity: "Humidity", pressure: "Pressure", wind_speed: "Wind speed", wind_direction: "Wind direction", rain_rate: "Rain rate" };
const CONTROLS = ["title", "layers", "model", "legend", "timeline", "zoom", "info", "fullscreen"];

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

const sameUnit = (a, b) => (canonicalUnit(a || "") || "") === (canonicalUnit(b || "") || "");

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
    this.source = new NetCDFTileSource(this.cfg.serverUrl, { cacheSize: this.cfg.cacheTiles, validRanges, apiKey: this.cfg.apiKey });
    this.coverage = new CoverageIndex();
    this.composites = new LruCache(this.cfg.cacheTiles);
    this.colorized = new LruCache(this.cfg.cacheTiles);
    this.stale = new Map();
    this.isoCache = new LruCache(96);
    this.state = {
      products: [], models: new Map(), layers: [], layer: null, model: null, domainMode: this.cfg.domain || "auto",
      frames: [], domainFrames: new Map(), frame: null, playing: false, shownDomain: null,
      particles: this.cfg.particles && !matchMedia("(prefers-reduced-motion: reduce)").matches,
      isolines: null, interpolate: this.cfg.interpolate, units: loadUnits(), storedUnit: {}, pending: 0,
    };
    this.applyAppearance();
    this.buildDom();
    this.theme = followTheme(root, () => this.themeMode || this.cfg.appearance.theme, this.cfg.appearance, () => this.map?.changed());
    this.map = new SlippyMap(this.mapEl, {
      center: this.cfg.center, zoom: this.cfg.zoom, minZoom: this.cfg.minZoom, maxZoom: this.cfg.maxZoom,
      basemap: this.cfg.basemap.enabled ? this.cfg.basemap : null, cooperative: this.cfg.cooperative,
    });
    this.map.on("render", () => this.render());
    this.map.on("move", () => { this.clearParticles(); this.placePicker(); });
    this.map.on("click", (e) => this.pick(e));
    this.map.on("hint", (kind) => this.showHint(kind));
    this.state.stationsVisible = Boolean(this.cfg.stations);
    this.toggleStations.set(this.state.stationsVisible, !this.cfg.stations);
    if (this.cfg.stations) {
      this.map.addCanvas("stations");
      this.map.resize();
      this.stations = new StationOverlay(this.cfg.stations, {
        onData: () => { this.map.changed(); if (this.pickState?.station) this.updatePicker(); this.refreshInfo(); },
        onError: (message) => this.setStatus(`${this.t("stationsFailed")}: ${message}`, "error"),
      });
      this.stations.start();
    }
    this.resizeObserver = new ResizeObserver(() => this.onResize());
    this.resizeObserver.observe(this.root);
    this.start();
  }

  /* ---------------- appearance ---------------- */

  applyAppearance() {
    const a = this.cfg.appearance;
    const style = this.root.style;
    if (a.accent) style.setProperty("--dtw-accent", a.accent);
    if (a.accentText) style.setProperty("--dtw-accent-fg", a.accentText);
    if (a.radius !== null) style.setProperty("--dtw-radius", `${a.radius}px`);
    if (a.font) style.setProperty("--dtw-font", a.font);
    if (a.panelOpacity !== null) style.setProperty("--dtw-panel-alpha", String(a.panelOpacity));
    if (a.scale !== null) style.setProperty("--dtw-scale", String(a.scale));
    for (const c of CONTROLS) this.root.classList.toggle(`dtw-no-${c}`, a.controls[c] === false);
    this.root.classList.toggle("dtw-no-basemap-blend", a.basemapBlend === false);
  }

  /** Programmatic theme override: "light" | "dark" | "auto" | "system" | null (configured mode). */
  setTheme(mode) {
    this.themeMode = mode || null;
    this.theme.apply();
  }

  /* ---------------- DOM ---------------- */

  buildDom() {
    const t = this.t;
    this.root.classList.add("dtw");
    this.root.replaceChildren();
    this.mapEl = h("div", { class: "dtw-mapbox", role: "application", "aria-label": t("map") });

    this.layerList = h("div", { class: "dtw-layer-list", role: "radiogroup", "aria-label": t("layers") });
    this.toggleParticles = switchControl(t("particles"), (on) => { this.state.particles = on; this.clearParticles(true); });
    this.toggleIsolines = switchControl(t("isolines"), (on) => { this.state.isolines = on; this.map.changed(); });
    this.toggleSmooth = switchControl(t("smooth"), (on) => { this.state.interpolate = on; this.refreshInfo(); this.map.changed(); });
    this.toggleStations = switchControl(t("stations"), (on) => { this.state.stationsVisible = on; if (!on && this.pickState?.station) this.closePicker(); this.map.changed(); });
    this.menuButton = h("button", { class: "dtw-btn dtw-menu-toggle", type: "button", "aria-expanded": "false", "aria-label": t("layers"),
      onclick: () => this.toggleMenu() }, icon("layers"));
    this.infoButton = h("button", { class: "dtw-btn dtw-info-btn", type: "button", onclick: () => this.toggleInfo(true) }, icon("info"), h("span", {}, t("info")));
    this.expandButton = h("button", { class: "dtw-btn dtw-expand", type: "button", "aria-label": t("fullscreen"), "aria-pressed": "false",
      title: t("fullscreen"), onclick: () => this.toggleExpanded() }, icon("expand"));
    this.menu = h("nav", { class: "dtw-ui dtw-menu", "aria-label": t("layers") },
      h("div", { class: "dtw-menu-top" }, this.expandButton, this.menuButton),
      h("div", { class: "dtw-menu-body" }, this.layerList,
        h("div", { class: "dtw-toggles" }, this.toggleParticles.el, this.toggleIsolines.el, this.toggleSmooth.el, this.toggleStations.el),
        this.infoButton));

    this.modelName = h("span", { class: "dtw-model-name" });
    this.domainShown = h("span", { class: "dtw-domain-shown", "aria-live": "polite" });
    this.modelSelect = h("select", { class: "dtw-select", "aria-label": t("model"), onchange: () => this.setDomainMode(this.modelSelect.value) });
    this.title = h("div", { class: "dtw-title" });
    this.header = h("div", { class: "dtw-ui dtw-header" },
      h("div", { class: "dtw-brand" }, this.cfg.title), this.title,
      h("label", { class: "dtw-model" }, this.modelName, this.modelSelect, this.domainShown));

    this.zoomBox = h("div", { class: "dtw-ui dtw-zoom" },
      h("button", { class: "dtw-btn", type: "button", "aria-label": t("zoomIn"), onclick: () => this.zoomBy(1) }, icon("plus")),
      h("button", { class: "dtw-btn", type: "button", "aria-label": t("zoomOut"), onclick: () => this.zoomBy(-1) }, icon("minus")));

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
    this.status = h("div", { class: "dtw-status", role: "status", "aria-live": "polite", hidden: true });
    this.hint = h("div", { class: "dtw-hint", "aria-hidden": "true" });
    const credits = [this.cfg.attribution, this.cfg.stations?.attribution, this.cfg.basemap.enabled ? this.cfg.basemap.attribution : ""].filter(Boolean).join(" · ");
    this.footer = h("div", { class: "dtw-ui dtw-footer" }, h("strong", {}, t("notice")), credits ? h("span", {}, credits) : null);

    this.root.append(this.mapEl, this.progress, this.header, this.menu, this.zoomBox, this.legend,
      this.timeline, this.picker, this.info, this.hint, this.status, this.footer);
    this.root.addEventListener("keydown", (e) => { if (e.key === "Escape") { this.closePicker(); this.toggleInfo(false); this.toggleMenu(false); } });
    this.onFullscreenChange = () => this.syncExpanded();
    document.addEventListener("fullscreenchange", this.onFullscreenChange);
    document.addEventListener("webkitfullscreenchange", this.onFullscreenChange);
    this.onWindowKey = (e) => { if (e.key === "Escape" && this.windowMode) this.setWindowMode(false); };
    document.addEventListener("keydown", this.onWindowKey);
  }

  onResize() {
    const w = this.root.clientWidth;
    this.root.classList.toggle("dtw-compact", w <= 720);
    if (w > 720) this.toggleMenu(false);
    this.layoutTimeline();
    this.particles = null;
    this.placePicker();
  }

  toggleMenu(force) {
    const open = force ?? !this.menu.classList.contains("dtw-open");
    this.menu.classList.toggle("dtw-open", open);
    this.menuButton.setAttribute("aria-expanded", String(open));
  }

  zoomBy(d) {
    this.map.zoomAround(this.map.width / 2, this.map.height / 2, Math.round(this.map.zoom) + d);
  }

  /* ---------------- full screen and full window ---------------- */

  fullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }

  isExpanded() {
    return this.windowMode || this.fullscreenElement() === this.root;
  }

  /**
   * Expand to the whole screen with the Fullscreen API ("screen", default) or
   * to the whole browser window ("window"). Where the Fullscreen API is absent
   * (for example iPhone Safari) or refused (for example an iframe without
   * allow="fullscreen"), the map falls back to the full browser window.
   */
  async toggleExpanded(force) {
    const expand = force ?? !this.isExpanded();
    if (!expand) {
      if (this.windowMode) this.setWindowMode(false);
      if (this.fullscreenElement()) await (document.exitFullscreen?.() || document.webkitExitFullscreen?.());
      return;
    }
    const request = this.root.requestFullscreen || this.root.webkitRequestFullscreen;
    const enabled = document.fullscreenEnabled ?? document.webkitFullscreenEnabled ?? Boolean(request);
    if (this.cfg.fullscreen === "screen" && request && enabled) {
      // Some embedded browsers neither grant nor refuse the request; after a
      // short wait the full-window mode is used and a late grant is undone.
      const granted = await Promise.race([
        Promise.resolve(request.call(this.root, { navigationUI: "hide" })).then(() => true, () => false),
        new Promise((r) => setTimeout(() => r(false), 1200)),
      ]);
      if (granted && this.fullscreenElement() === this.root) return;
      this.fullscreenAbandoned = true;
    }
    this.setWindowMode(true);
  }

  /** Full-window mode: the map is moved to <body> and fixed over the page. */
  setWindowMode(on) {
    if (Boolean(this.windowMode) === on) return;
    this.windowMode = on;
    if (on) {
      // A placeholder keeps the page layout; moving to <body> escapes ancestors
      // whose transform, filter or overflow would otherwise clip a fixed box.
      this.placeholder = h("div", { class: "dtw-placeholder", "aria-hidden": "true" });
      this.placeholder.style.height = `${this.root.offsetHeight}px`;
      this.root.replaceWith(this.placeholder);
      document.body.append(this.root);
      document.documentElement.classList.add("dtw-scroll-lock");
    } else {
      this.fullscreenAbandoned = false;
      this.placeholder?.replaceWith(this.root);
      this.placeholder = null;
      if (!instances.some((i) => i !== this && i.windowMode)) document.documentElement.classList.remove("dtw-scroll-lock");
    }
    this.syncExpanded();
    this.expandButton.focus({ preventScroll: true });
    if (!on) this.root.scrollIntoView({ block: "nearest" });
  }

  syncExpanded() {
    if (this.fullscreenAbandoned && this.windowMode && this.fullscreenElement() === this.root) {
      this.fullscreenAbandoned = false;
      (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
    }
    const expanded = this.isExpanded();
    this.root.classList.toggle("dtw-maximized", Boolean(this.windowMode));
    this.root.classList.toggle("dtw-expanded", expanded);
    if (this.map) this.map.forceDirect = expanded;
    const label = this.t(expanded ? "exitFullscreen" : "fullscreen");
    this.expandButton.replaceChildren(icon(expanded ? "collapse" : "expand"));
    this.expandButton.setAttribute("aria-pressed", String(expanded));
    this.expandButton.setAttribute("aria-label", label);
    this.expandButton.title = label;
    this.theme?.apply();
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
    this.state.models = resolveModels(this.cfg.models, this.state.products, this.cfg.maxDataZoom);
    this.state.layers = availableLayers(this.cfg.layers, this.state.products);
    if (!this.state.layers.length) { this.setStatus(this.t("noLayers"), "error"); return; }
    const groups = [];
    for (const layer of this.state.layers) {
      let g = groups.find((x) => x.product === layer.product);
      if (!g) groups.push((g = { product: layer.product, layers: [] }));
      g.layers.push(layer);
    }
    this.layerList.replaceChildren(...groups.flatMap((g) => [
      groups.length > 1 ? h("div", { class: "dtw-group", role: "presentation" }, this.state.models.get(g.product)?.label || g.product) : null,
      ...g.layers.map((layer) => h("button", { class: "dtw-layer", type: "button", role: "radio", "aria-checked": "false",
        "data-layer": layer.id, onclick: () => { this.setLayer(layer.id); if (this.root.classList.contains("dtw-compact")) this.toggleMenu(false); } },
      icon(layer.icon), h("span", {}, layer.label))),
    ]).filter(Boolean));
    const initial = this.state.layers.find((l) => l.id === this.cfg.initialLayer) || this.state.layers[0];
    this.setStatus("");
    this.setLayer(initial.id);
    this.particleLoop();
  }

  product(id = this.state.layer?.product) {
    return this.state.products.find((p) => p.id === id);
  }

  model() {
    return this.state.models.get(this.state.layer.product);
  }

  setLayer(id) {
    const layer = this.state.layers.find((l) => l.id === id);
    if (!layer) return;
    const previousTime = this.state.frame;
    const modelChanged = !this.state.layer || this.state.layer.product !== layer.product;
    this.state.layer = layer;
    this.palette = compilePalette(layer.palette, { step: layer.categorical });
    this.lut = buildLut(this.palette);
    this.state.isolines = layer.isolines ? Boolean(layer.isolines.default) : false;
    this.toggleIsolines.set(this.state.isolines, !layer.isolines);
    this.toggleParticles.set(this.state.particles, layer.kind !== "vector");
    this.toggleSmooth.set(this.state.interpolate, Boolean(layer.categorical));
    for (const b of this.layerList.querySelectorAll(".dtw-layer")) b.setAttribute("aria-checked", String(b.dataset.layer === id));
    this.title.textContent = layer.quantity || layer.label;
    const model = this.model();
    this.modelName.textContent = model.label;
    const options = [{ value: "auto", label: model.domains.length > 1 ? `${this.t("auto")} (${model.domains.map((d) => d.id).join(" → ")})` : this.t("auto") }]
      .concat(model.domains.map((d) => ({ value: d.id, label: d.id })));
    this.modelSelect.replaceChildren(...options.map((o) => h("option", { value: o.value }, o.label)));
    if (modelChanged && this.state.domainMode !== "auto" && !model.domains.some((d) => d.id === this.state.domainMode)) this.state.domainMode = "auto";
    this.modelSelect.value = this.state.domainMode;
    this.modelSelect.parentElement.classList.toggle("dtw-single-domain", model.domains.length < 2);
    this.renderLegend();
    this.closePicker();
    this.clearParticles(true);
    if (modelChanged) this.loadFrames(previousTime);
    else { this.map.changed(); this.refreshInfo(); }
  }

  setDomainMode(mode) {
    this.state.domainMode = mode;
    this.loadFrames(this.state.frame);
  }

  /** Frames of every domain; the timeline follows the coarsest participating domain. */
  async loadFrames(preferredTime) {
    const token = (this.frameToken = (this.frameToken || 0) + 1);
    this.stopPlay();
    const model = this.model();
    let lists;
    try {
      lists = await Promise.all(model.domains.map((d) => this.listFrames(model.id, d.id)));
    } catch (err) {
      if (token === this.frameToken) this.setStatus(`${this.t("discoveryFailed")} (${err.message})`, "error");
      return;
    }
    if (token !== this.frameToken) return;
    this.state.domainFrames = new Map(model.domains.map((d, i) => [d.id, new Set(lists[i])]));
    const base = this.state.domainMode === "auto" ? lists.find((l) => l.length) || [] : lists[model.domains.findIndex((d) => d.id === this.state.domainMode)] || [];
    this.state.frames = base;
    if (!base.length) { this.setStatus(this.t("noFrames"), "error"); return; }
    this.setStatus("");
    const useConfigured = !this.started && this.cfg.initialTime && base.includes(this.cfg.initialTime);
    this.started = true;
    this.renderTimeline();
    this.setFrame(useConfigured ? this.cfg.initialTime : nearestFrame(base, preferredTime ?? nowStamp()));
  }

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
      const all = await Promise.all(days.map((d) => (d === latest.date ? latest : this.source.frames(productId, domain, d))));
      frames = [...new Set(all.flatMap((l) => l.frames))].sort();
    }
    this.frameCache.set(key, frames);
    return frames;
  }

  setFrame(time) {
    if (!time) return;
    this.state.frame = time;
    const i = this.state.frames.indexOf(time);
    const n = this.state.frames.length;
    this.handle.style.left = `${(n > 1 ? i / (n - 1) : 0.5) * 100}%`;
    const label = formatFrameTime(time, this.cfg.locale);
    this.handle.firstChild.textContent = label;
    this.track.setAttribute("aria-valuemax", String(Math.max(0, n - 1)));
    this.track.setAttribute("aria-valuenow", String(i));
    this.track.setAttribute("aria-valuetext", label);
    this.source.cancelPending();
    this.clearParticles();
    this.map.changed();
    if (this.pickState) this.updatePicker();
    this.refreshInfo();
  }

  /* ---------------- timeline ---------------- */

  renderTimeline() {
    const frames = this.state.frames;
    const n = frames.length;
    const pos = (i) => `left:${n > 1 ? (100 * i) / (n - 1) : 50}%`;
    this.trackTicks.replaceChildren(...frames.map((f, i) => h("span", { style: pos(i) })));
    const days = [];
    let lastDay = null;
    frames.forEach((f, i) => {
      const d = parseFrameTime(f);
      const key = d ? d.toISOString().slice(0, 10) : f;
      if (key !== lastDay) {
        lastDay = key;
        const label = d ? new Intl.DateTimeFormat(this.cfg.locale, { weekday: "short", day: "2-digit", timeZone: "UTC" }).format(d) : f;
        days.push(h("span", { style: pos(i), "data-index": i }, label));
      }
    });
    this.trackDays.replaceChildren(...days);
    this.playButton.disabled = n < 2;
    this.timeline.classList.toggle("dtw-single", n < 2);
    this.layoutTimeline();
  }

  /** Hide day labels that would overlap at the current width (responsive thinning). */
  layoutTimeline() {
    const width = this.track.clientWidth;
    const labels = [...this.trackDays.children];
    if (!labels.length || !width) return;
    const n = Math.max(1, this.state.frames.length - 1);
    for (const el of labels) el.hidden = false;
    const widths = labels.map((el) => el.offsetWidth || el.textContent.length * 7 + 6);
    let lastRight = -Infinity;
    labels.forEach((el, i) => {
      const x = (Number(el.dataset.index) / n) * width;
      const show = x >= lastRight + 6 && (i === 0 || x + widths[i] <= width + 2);
      el.hidden = !show;
      if (show) lastRight = x + widths[i];
    });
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
      this.setFrame(this.state.frames[clamp(map[e.key], 0, this.state.frames.length - 1)]);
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

  preload(time) {
    const dz = this.dataZoom();
    const jobs = [];
    for (const t of this.map.visibleTiles(dz)) {
      for (const d of this.domainsAt(dz, time)) {
        const r = sourceRegion(dz, t.x, t.y, Math.min(dz, d.maxZoom));
        for (const variable of layerVariables(this.state.layer)) jobs.push(this.loadSource(variable, d, time, r).catch(() => null));
      }
    }
    return Promise.all(jobs);
  }

  /* ---------------- data access: domains and mosaic ---------------- */

  dataZoom() {
    return clamp(Math.floor(this.map.zoom + 0.3), this.cfg.minDataZoom, this.cfg.maxViewDataZoom);
  }

  /** Domains participating at data zoom dz for a frame (coarse to fine). */
  domainsAt(dz, time = this.state.frame) {
    const model = this.model();
    const withFrame = model.domains.filter((d) => this.state.domainFrames.get(d.id)?.has(time));
    return activeDomains(withFrame, dz, this.state.domainMode);
  }

  scope(variable, domain) {
    return `${this.state.layer.product}|${domain.id}|${variable}`;
  }

  sourceQuery(variable, domain, time, r) {
    return { product: this.state.layer.product, domain: domain.id, time, variable, z: r.z, x: r.x, y: r.y };
  }

  /** "empty" | undefined (not loaded) | field */
  peekSource(variable, domain, time, r) {
    const trust = this.state.layer.sparse ? r.z : domain.maxZoom - 1;
    if (this.coverage.knownEmpty(this.scope(variable, domain), r.z, r.x, r.y, trust)) return "empty";
    const f = this.source.peek(this.sourceQuery(variable, domain, time, r));
    if (f === null) return "empty";
    return f;
  }

  loadSource(variable, domain, time, r) {
    const peek = this.peekSource(variable, domain, time, r);
    if (peek !== undefined) return Promise.resolve(peek === "empty" ? null : peek);
    this.state.pending++;
    this.updateProgress();
    const scope = this.scope(variable, domain);
    return this.source.load(this.sourceQuery(variable, domain, time, r)).then((field) => {
      if (!field || isEmptyField(field)) { this.coverage.markEmpty(scope, r.z, r.x, r.y); return null; }
      this.noteStoredUnit(variable, field.unit);
      return field;
    }).catch((err) => {
      if (err.name !== "CancelledError") this.setStatus(`${this.t("tileError")}: ${err.message}`, "error");
      throw err;
    }).finally(() => {
      this.state.pending--;
      this.updateProgress();
      this.map.changed();
    });
  }

  /**
   * Composite physical field of one variable on view tile t (zoom dz): finer
   * domains overwrite coarser ones where finite. Returns undefined while no
   * domain has data yet, null when no domain covers the tile.
   */
  composite(variable, time, t) {
    const dz = t.z;
    const domains = this.domainsAt(dz, time);
    const interp = this.state.interpolate && !this.state.layer.categorical;
    const parts = domains.map((d) => {
      const r = sourceRegion(dz, t.x, t.y, Math.min(dz, d.maxZoom));
      const f = this.peekSource(variable, d, time, r);
      if (f === undefined) this.loadSource(variable, d, time, r).catch(() => {});
      return { d, r, f };
    });
    const sig = parts.map((p) => (p.f === undefined ? "P" : p.f === "empty" ? "E" : "L")).join("");
    const key = `${this.state.layer.product}|${variable}|${time}|${dz}/${t.x}/${t.y}|${this.state.domainMode}|${interp ? 1 : 0}`;
    const cached = this.composites.get(key);
    if (cached && cached.sig === sig) return cached.field;
    if (!sig.includes("L")) return sig.includes("P") ? undefined : null;
    const size = TILE_SIZE;
    const data = new Float32Array(size * size).fill(NaN);
    const domainIndex = new Uint8Array(size * size).fill(255);
    for (const p of parts) if (p.f && p.f !== "empty") resampleInto(data, domainIndex, p.d.index, p.f, p.r, interp);
    const field = { width: size, height: size, data, domainIndex, domains: parts.map((p) => p.d), complete: !sig.includes("P"), sig };
    this.composites.set(key, { sig, field });
    return field;
  }

  layerComposite(time, t) {
    const layer = this.state.layer;
    if (layer.kind === "vector") {
      const u = this.composite(layer.u, time, t);
      const v = this.composite(layer.v, time, t);
      if (u === null || v === null) return null;
      if (!u || !v) return undefined;
      const key = `${u.sig}|${v.sig}`;
      if (!u.magnitude || u.magnitudeKey !== key) { u.magnitude = vectorMagnitude(u, v); u.magnitudeKey = key; }
      return { scalar: { ...u.magnitude, domainIndex: u.domainIndex }, u, v, sig: key, complete: u.complete && v.complete, domains: u.domains };
    }
    const f = this.composite(layer.variable, time, t);
    if (!f) return f;
    return { scalar: f, sig: f.sig, complete: f.complete, domains: f.domains };
  }

  noteStoredUnit(variable, unit) {
    if (this.state.storedUnit[variable] === unit) return;
    this.state.storedUnit[variable] = unit;
    this.renderLegend();
  }

  updateProgress() {
    this.progress.classList.toggle("dtw-active", this.state.pending > 0);
  }

  /* ---------------- rendering ---------------- */

  render() {
    if (!this.state.layer || !this.state.frame || !this.state.domainFrames.size) return;
    const map = this.map;
    const { ctx } = map.layer("field");
    ctx.clearRect(0, 0, map.width, map.height);
    ctx.imageSmoothingEnabled = this.state.interpolate && !this.state.layer.categorical;
    ctx.imageSmoothingQuality = "high";
    ctx.globalAlpha = this.cfg.opacity;
    const dz = this.dataZoom();
    const time = this.state.frame;
    const layerKey = `${this.state.layer.id}|${this.state.domainMode}|${this.state.interpolate ? 1 : 0}`;
    const iso = map.layer("isolines").ctx;
    iso.clearRect(0, 0, map.width, map.height);
    const drawIso = this.state.isolines && this.state.layer.isolines;

    for (const t of map.visibleTiles(dz)) {
      const r = map.tileRect(t.z, t.ux, t.y);
      const pos = `${t.z}/${t.x}/${t.y}`;
      const lc = this.layerComposite(time, t);
      let canvas = null;
      if (lc) {
        const key = `${layerKey}|${time}|${pos}|${lc.sig}`;
        canvas = this.colorized.get(key) || this.colorized.set(key, this.colorize(lc.scalar));
      }
      if (canvas) {
        this.stale.set(`${layerKey}|${pos}`, canvas);
        ctx.drawImage(canvas, r.x, r.y, r.size + 0.5, r.size + 0.5);
      } else if (lc === undefined) {
        const fallback = this.stale.get(`${layerKey}|${pos}`);
        if (fallback) ctx.drawImage(fallback, r.x, r.y, r.size + 0.5, r.size + 0.5);
      }
      if (drawIso && lc) this.drawIsolines(iso, lc, t, r);
    }
    ctx.globalAlpha = 1;
    if (this.stale.size > 512) this.stale.clear();
    this.updateDomainShown(dz, time);
    this.drawStations();
  }

  /** Report which domain supplies the value at the view centre. */
  updateDomainShown(dz, time) {
    const c = this.map.center;
    const tp = worldToTilePixel(c.x, c.y, dz);
    const lc = tp.valid ? this.layerComposite(time, tp) : null;
    let label = "";
    if (lc && lc.scalar.domainIndex) {
      const idx = lc.scalar.domainIndex[tp.py * TILE_SIZE + tp.px];
      const d = this.model().domains[idx];
      if (d) label = d.id;
    }
    if (label !== this.state.shownDomain) {
      this.state.shownDomain = label;
      this.domainShown.textContent = label && this.state.domainMode === "auto" ? `▸ ${label}` : "";
      this.refreshInfo();
    }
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

  isolineStride(pxScreen) {
    return Math.max(this.cfg.isolineStride, Math.ceil(3 / pxScreen));
  }

  drawIsolines(ctx, lc, t, r) {
    const spec = this.state.layer.isolines;
    const f = lc.scalar;
    const stride = this.isolineStride(r.size / f.width);
    const key = `${this.state.layer.id}|${lc.sig}|${this.state.frame}|${t.z}/${t.x}/${t.y}|${stride}|${this.state.interpolate}`;
    let segs = this.isoCache.get(key);
    if (!segs) segs = this.isoCache.set(key, isolineSegments(f, spec.interval, spec.base ?? 0, stride));
    if (!segs.length) return;
    const k = r.size / f.width;
    const dark = this.root.dataset.dtwTheme !== "light";
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.size, r.size);
    ctx.clip();
    ctx.lineWidth = 1;
    ctx.strokeStyle = dark ? "rgba(255,255,255,0.72)" : "rgba(20,28,38,0.6)";
    ctx.beginPath();
    for (const s of segs) {
      ctx.moveTo(r.x + s[0] * k, r.y + s[1] * k);
      ctx.lineTo(r.x + s[2] * k, r.y + s[3] * k);
    }
    ctx.stroke();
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
      const digits = option.factor < 0.1 || spec.interval < 1 ? 2 : 0;
      const text = formatValue(convert(s[4], option), digits);
      ctx.lineWidth = 3;
      ctx.strokeStyle = dark ? "rgba(20,28,38,0.75)" : "rgba(255,255,255,0.85)";
      ctx.strokeText(text, x, y);
      ctx.fillStyle = dark ? "#fff" : "#14202b";
      ctx.fillText(text, x, y);
    }
    ctx.restore();
  }

  /* ---------------- particles ---------------- */

  clearParticles(all = false) {
    const p = this.map?.layer("particles");
    if (p) p.ctx.clearRect(0, 0, this.map.width, this.map.height);
    if (all) this.particles = null;
  }

  seedParticles() {
    this.random = mulberry32(0x5eed);
    const count = Math.min(this.cfg.particleMax, Math.round((this.map.width * this.map.height) / 1400));
    this.particles = Array.from({ length: count }, () => this.spawn({}));
  }

  spawn(p) {
    p.x = this.random() * this.map.width;
    p.y = this.random() * this.map.height;
    p.age = Math.floor(this.random() * 80);
    p.life = 40 + Math.floor(this.random() * 60);
    return p;
  }

  /** Displayed (composited, possibly interpolated) vector at a screen point. */
  sampleVector(sx, sy) {
    const dz = this.dataZoom();
    const w = this.map.screenToWorld(sx, sy);
    const tp = worldToTilePixel(w.x, w.y, dz);
    if (!tp.valid) return null;
    const lc = this.layerComposite(this.state.frame, tp);
    if (!lc || !lc.u) return null;
    const i = tp.py * TILE_SIZE + tp.px;
    const uu = lc.u.data[i];
    const vv = lc.v.data[i];
    return Number.isFinite(uu) && Number.isFinite(vv) ? [uu, vv] : null;
  }

  particleLoop() {
    const step = () => {
      this.particleFrame = requestAnimationFrame(step);
      if (document.hidden || !this.state.particles || this.state.layer?.kind !== "vector" || this.map.pointers.size) return;
      if (!this.particles) { this.clearParticles(); this.seedParticles(); }
      const { ctx } = this.map.layer("particles");
      const w = this.map.width;
      const hgt = this.map.height;
      ctx.save();
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = "rgba(0,0,0,0.92)";
      ctx.fillRect(0, 0, w, hgt);
      ctx.restore();
      ctx.lineWidth = 1.1;
      ctx.strokeStyle = this.root.dataset.dtwTheme === "light" ? "rgba(25,35,48,0.7)" : "rgba(255,255,255,0.82)";
      ctx.beginPath();
      const k = this.cfg.particleSpeed * (this.state.layer.particleScale || 1);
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
    this.refreshInfo();
  }

  displayUnitLabel(option = this.unitOption()) {
    return UNIT_LABELS[option.label] ?? option.label ?? "";
  }

  renderLegend() {
    const layer = this.state.layer;
    if (!layer) return;
    const ctx = this.legendCanvas.getContext("2d");
    const img = ctx.createImageData(256, 1);
    for (let i = 0; i < 256; i++) img.data.set(this.lut.table.subarray(i * 16, i * 16 + 4), i * 4);
    ctx.putImageData(img, 0, 0);
    const option = this.unitOption();
    this.unitButton.textContent = this.displayUnitLabel(option) || "—";
    this.unitButton.disabled = unitOptions(this.storedUnit()).length < 2;
    const ticks = layer.categorical
      ? this.palette.stops.map(([v]) => ({ value: v, position: (v - this.palette.min) / (this.palette.max - this.palette.min || 1) }))
      : legendTicks(this.palette, option, 6);
    const digits = this.palette.max - this.palette.min < 5 ? 1 : 0;
    this.legendTicks.replaceChildren(...ticks.map((tk) =>
      h("span", { style: `left:${(tk.position * 100).toFixed(2)}%` }, formatValue(tk.value, digits))));
    const mismatch = this.unitMismatch();
    this.legendWarn.hidden = !mismatch && !layer.note;
    this.legendWarn.textContent = mismatch || layer.note || "";
    this.legendWarn.title = this.legendWarn.textContent;
  }

  unitMismatch() {
    const layer = this.state.layer;
    const stored = this.storedUnit();
    if (sameUnit(stored, layer.unit)) return "";
    return `Stored unit “${stored ?? "none"}” differs from the palette unit “${layer.unit || "none"}”.`;
  }

  /* ---------------- picker ---------------- */

  pick(e) {
    if (!this.state.layer) return;
    const station = this.stations && this.state.stationsVisible && e.screen ? this.stations.hit(this.map, e.screen.x, e.screen.y) : null;
    if (station) {
      const w = lonLatToWorld(station.lon, station.lat);
      this.pickState = { world: w, lonLat: { lat: station.lat, lon: station.lon }, station: station.uuid, window: this.pickState?.window || this.cfg.stations.window };
    } else {
      this.pickState = { world: e.world, lonLat: e.lonLat, series: null };
    }
    this.updatePicker();
  }

  /* ---------------- weather stations ---------------- */

  stationTarget() {
    return parseFrameTime(this.state.frame)?.getTime();
  }

  stationValueText(key, reading) {
    const r = reading[key];
    if (!r) return "—";
    if (key === "wind_direction") return `${compass(r.value)} ${Math.round(r.value)}°`;
    const layer = this.state.layer;
    if (compatibleUnit(r.unit, layer.unit) && unitOptions(layer.unit).length > 1) {
      const option = this.unitOption();
      return `${formatValue(convert(r.value, option))} ${this.displayUnitLabel(option)}`;
    }
    return `${formatValue(r.value)} ${UNIT_LABELS[r.unit] ?? r.unit ?? ""}`.trim();
  }

  drawStations() {
    const entry = this.map.layer("stations");
    if (!entry) return;
    const { ctx } = entry;
    ctx.clearRect(0, 0, this.map.width, this.map.height);
    if (!this.stations || !this.state.stationsVisible || !this.state.layer) return;
    const key = markerVariable(this.cfg.stations.variable, this.state.layer);
    const mode = this.cfg.stations.mode;
    const target = this.stationTarget();
    const dark = this.root.dataset.dtwTheme !== "light";
    const layer = this.state.layer;
    const option = this.unitOption();
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const labelBoxes = [];
    for (const st of this.stations.stations()) {
      const p = stationScreen(this.map, st);
      if (p.x < -30 || p.y < -30 || p.x > this.map.width + 30 || p.y > this.map.height + 30) continue;
      const reading = stationReading(st, mode, target);
      const valueKey = key === "wind" ? "wind_speed" : key;
      const r = reading[valueKey];
      const stale = mode === "realtime" && (!st.last || Date.now() - parseTime(st.last) > 3 * 3600e3);
      let fill = dark ? "rgba(22,30,40,0.92)" : "rgba(250,251,252,0.95)";
      let ink = dark ? "#fff" : "#17222d";
      let text = "–";
      if (r) {
        const colourable = compatibleUnit(r.unit, layer.unit) && !(key === "wind" && layer.kind !== "vector");
        if (colourable) {
          const c = this.palette(r.value);
          if (c) {
            fill = `rgb(${c[0]},${c[1]},${c[2]})`;
            ink = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] > 150 ? "#111" : "#fff";
          }
        }
        const v = colourable && unitOptions(layer.unit).length > 1 ? convert(r.value, option) : r.value;
        text = valueKey === "temperature" || valueKey === "humidity" || valueKey === "pressure" ? String(Math.round(v)) : formatValue(v, 1);
      }
      ctx.globalAlpha = stale || !r ? 0.6 : 1;
      const dir = reading.wind_direction?.value;
      if (key === "wind" && r && Number.isFinite(dir)) {
        // Arrow points where the wind blows to (meteorological direction + 180°).
        const a = ((dir + 180) * Math.PI) / 180;
        const ux = Math.sin(a);
        const uy = -Math.cos(a);
        ctx.strokeStyle = dark ? "#fff" : "#17222d";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(p.x + ux * 14, p.y + uy * 14);
        ctx.lineTo(p.x + ux * 25, p.y + uy * 25);
        ctx.lineTo(p.x + ux * 20 - uy * 4, p.y + uy * 20 + ux * 4);
        ctx.moveTo(p.x + ux * 25, p.y + uy * 25);
        ctx.lineTo(p.x + ux * 20 + uy * 4, p.y + uy * 20 - ux * 4);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(p.x, p.y, 14, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = dark ? "rgba(255,255,255,0.9)" : "rgba(20,30,45,0.75)";
      ctx.setLineDash(r ? [] : [3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = ink;
      ctx.font = `700 ${text.length > 3 ? 10 : 11}px system-ui, sans-serif`;
      ctx.fillText(text, p.x, p.y + 0.5);
      ctx.font = "600 11px system-ui, sans-serif";
      const lw = ctx.measureText(st.name).width;
      const box = [p.x - lw / 2 - 2, p.y + 18, p.x + lw / 2 + 2, p.y + 32];
      const free = !labelBoxes.some((o) => box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1]);
      if (this.map.zoom >= 9 && free) {
        labelBoxes.push(box);
        ctx.lineWidth = 3;
        ctx.strokeStyle = dark ? "rgba(20,28,38,0.8)" : "rgba(255,255,255,0.9)";
        ctx.strokeText(st.name, p.x, p.y + 25);
        ctx.fillStyle = dark ? "#fff" : "#17222d";
        ctx.fillText(st.name, p.x, p.y + 25);
      }
    }
    ctx.restore();
  }

  async renderStationCard(ps, token) {
    const t = this.t;
    const st = this.stations.stations().find((x) => x.uuid === ps.station);
    if (!st) { this.closePicker(); return; }
    const mode = this.cfg.stations.mode;
    const reading = stationReading(st, mode, this.stationTarget());
    const any = Object.keys(reading).length > 0;
    const when = Object.values(reading)[0]?.time || st.last;
    const close = h("button", { class: "dtw-pick-close", type: "button", "aria-label": t("close"), onclick: () => this.closePicker() }, icon("close"));
    const rows = STATION_KEYS.filter((k) => reading[k]).map((k) => [STATION_LABELS[k], this.stationValueText(k, reading)]);
    const forecast = await this.storedAt(this.state.frame, ps.world).catch(() => null);
    if (token !== this.pickToken || this.pickState !== ps) return;
    const option = this.unitOption();
    const select = h("select", { class: "dtw-select dtw-station-window", "aria-label": t("stationHistory"),
      onchange: () => { ps.window = select.value; this.drawStationHistory(ps, token); } },
    ...this.cfg.stations.windows.map((w) => h("option", { value: w, selected: w === ps.window }, w)));
    this.stationCanvas = h("canvas", { class: "dtw-spark", width: 220, height: 64, "aria-label": t("stationHistory") });
    this.picker.replaceChildren(h("div", { class: "dtw-pick-card dtw-station-card" }, close,
      h("div", { class: "dtw-station-name" }, st.name),
      h("div", { class: "dtw-pick-meta" }, any
        ? `${t(mode === "timeline" ? "observed" : "latest")} ${formatFrameTime(isoToStamp(when), this.cfg.locale)}`
        : t("noObservation")),
      rows.length ? h("dl", { class: "dtw-station-values" }, ...rows.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])) : null,
      forecast ? h("div", { class: "dtw-pick-meta" }, `${t("forecastHere")} (${this.model().label} ${forecast.domain}, ${formatFrameTime(this.state.frame, this.cfg.locale)}): ${formatValue(convert(forecast.value, option))} ${this.displayUnitLabel(option)}`) : null,
      h("div", { class: "dtw-pick-spark" }, h("div", { class: "dtw-pick-meta dtw-station-head" }, t("stationHistory"), select), this.stationCanvas),
      h("div", { class: "dtw-pick-meta" }, `${this.cfg.stations.attribution || this.cfg.stations.source} · ${st.uuid}`)));
    this.picker.hidden = false;
    this.placePicker();
    this.drawStationHistory(ps, token);
  }

  async drawStationHistory(ps, token) {
    const canvas = this.stationCanvas;
    canvas.classList.add("dtw-loading");
    let data;
    try { data = await this.stations.windowData(ps.window, true); } catch { return; }
    if (token !== this.pickToken || this.pickState !== ps || canvas !== this.stationCanvas) return;
    const st = data.stations.find((x) => x.uuid === ps.station);
    const key = markerVariable(this.cfg.stations.variable, this.state.layer);
    const series = st?.series?.[key === "wind" ? "wind_speed" : key];
    const ctx = canvas.getContext("2d");
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    canvas.classList.remove("dtw-loading");
    if (!series || !series.t.length) return;
    const ts = series.t.map(parseTime);
    const t0 = ts[0];
    const t1 = ts[ts.length - 1] || t0 + 1;
    const vals = series.v.filter(Number.isFinite);
    if (!vals.length) return;
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const span = hi - lo || 1;
    const x = (tm) => 4 + ((W - 8) * (tm - t0)) / (t1 - t0 || 1);
    const y = (v) => H - 14 - ((H - 22) * (v - lo)) / span;
    const fg = getComputedStyle(this.root).getPropertyValue("--dtw-fg").trim() || "#fff";
    ctx.strokeStyle = fg;
    ctx.lineWidth = 1.5;
    ctx.fillStyle = fg;
    ctx.beginPath();
    for (const run of seriesSegments(series)) {
      if (run.length === 1) { ctx.fillRect(x(run[0][0]) - 1, y(run[0][1]) - 1, 2, 2); continue; }
      run.forEach(([t, v], i) => (i ? ctx.lineTo(x(t), y(v)) : ctx.moveTo(x(t), y(v))));
    }
    ctx.stroke();
    const target = this.stationTarget();
    if (Number.isFinite(target) && target >= t0 && target <= t1) {
      ctx.fillStyle = getComputedStyle(this.root).getPropertyValue("--dtw-accent").trim() || "#ffd166";
      ctx.fillRect(x(target) - 0.75, 2, 1.5, H - 14);
    }
    ctx.fillStyle = fg;
    ctx.globalAlpha = 0.75;
    ctx.font = "10px system-ui, sans-serif";
    ctx.textBaseline = "bottom";
    ctx.fillText(`${formatValue(lo)}–${formatValue(hi)} ${UNIT_LABELS[series.unit] ?? series.unit}`, 4, H);
    ctx.globalAlpha = 1;
  }

  closePicker() {
    this.pickState = null;
    this.picker.hidden = true;
  }

  placePicker() {
    if (!this.pickState || !this.map) return;
    const s = this.map.worldToScreen(this.pickState.world.x, this.pickState.world.y);
    this.picker.style.transform = `translate(${Math.round(s.x)}px, ${Math.round(s.y)}px)`;
    const card = this.picker.firstChild;
    const needed = (card && card.offsetHeight ? card.offsetHeight : 200) + 70;
    this.picker.classList.toggle("dtw-below", s.y < needed);
    if (card) {
      const half = (card.offsetWidth || 200) / 2;
      const shift = clamp(0, half + 6 - s.x, Infinity) || -clamp(0, s.x + half + 6 - this.map.width, Infinity);
      card.style.marginLeft = `${shift}px`;
    }
  }

  /**
   * Stored values at a point: the finest participating domain whose nearest
   * stored cell is finite, read at that domain's capped zoom (no interpolation).
   */
  async storedAt(time, world) {
    const dz = this.dataZoom();
    const x = ((world.x % 1) + 1) % 1;
    const layer = this.state.layer;
    const domains = this.domainsAt(dz, time).slice().reverse();
    for (const d of domains) {
      const zD = Math.min(dz, d.maxZoom);
      const tp = worldToTilePixel(x, world.y, zD);
      if (!tp.valid) return null;
      const r = { z: zD, x: tp.x, y: tp.y };
      const fields = await Promise.all(layerVariables(layer).map((v) => this.loadSource(v, d, time, r).catch(() => null)));
      if (fields.some((f) => !f)) continue;
      const idx = (f) => Math.floor((tp.py * f.height) / TILE_SIZE) * f.width + Math.floor((tp.px * f.width) / TILE_SIZE);
      if (layer.kind === "vector") {
        const u = fields[0].data[idx(fields[0])];
        const v = fields[1].data[idx(fields[1])];
        if (Number.isFinite(u) && Number.isFinite(v)) return { tp, domain: d.id, value: Math.hypot(u, v), u, v, dir: windFromDirection(u, v) };
      } else {
        const value = fields[0].data[idx(fields[0])];
        if (Number.isFinite(value)) return { tp, domain: d.id, value };
      }
    }
    return null;
  }

  async updatePicker() {
    const ps = this.pickState;
    if (!ps) return;
    const token = (this.pickToken = (this.pickToken || 0) + 1);
    if (ps.station) { this.renderStationCard(ps, token); return; }
    const time = this.state.frame;
    const result = await this.storedAt(time, ps.world);
    if (token !== this.pickToken || this.pickState !== ps) return;
    const option = this.unitOption();
    const t = this.t;
    const children = [];
    if (!result) {
      children.push(h("div", { class: "dtw-pick-value dtw-nodata" }, t("noData")));
    } else {
      const shown = this.state.layer.categorical ? formatValue(result.value, 0) : formatValue(convert(result.value, option));
      children.push(h("div", { class: "dtw-pick-value" }, shown, h("small", {}, ` ${this.displayUnitLabel(option)}`)));
      if (Number.isFinite(result.dir)) {
        const arrow = h("span", { class: "dtw-arrow", style: `transform:rotate(${(result.dir + 180) % 360}deg)`, "aria-hidden": "true" }, "↑");
        children.push(h("div", { class: "dtw-pick-dir" }, arrow, ` ${t("from")} ${compass(result.dir)} ${Math.round(result.dir)}°`));
      }
    }
    children.push(h("div", { class: "dtw-pick-meta" }, `${ps.lonLat.lat.toFixed(3)}°, ${ps.lonLat.lon.toFixed(3)}°`),
      h("div", { class: "dtw-pick-meta" }, formatFrameTime(time, this.cfg.locale)),
      result ? h("div", { class: "dtw-pick-meta" }, `${this.model().label} ${result.domain} · DNT1 ${result.tp.z}/${result.tp.x}/${result.tp.y} · px ${result.tp.px},${result.tp.py}`) : null);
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
    const sig = `${this.state.layer.id}|${this.state.domainMode}`;
    if (!ps.series || ps.seriesSig !== sig) {
      ps.series = new Array(frames.length).fill(NaN);
      ps.seriesSig = sig;
      ps.seriesLoaded = false;
    }
    this.paintSeries(ps, frames);
    if (ps.seriesLoaded) return;
    for (let i = 0; i < frames.length; i++) {
      if (Number.isFinite(ps.series[i])) continue;
      const r = await this.storedAt(frames[i], ps.world);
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
    const fg = getComputedStyle(this.root).getPropertyValue("--dtw-fg").trim() || "#fff";
    ctx.strokeStyle = fg;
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
      ctx.fillStyle = getComputedStyle(this.root).getPropertyValue("--dtw-accent").trim() || "#ffd166";
      ctx.fillRect(x(cur) - 0.75, 2, 1.5, H - 14);
    }
    ctx.fillStyle = fg;
    ctx.globalAlpha = 0.75;
    ctx.font = "10px system-ui, sans-serif";
    ctx.textBaseline = "bottom";
    ctx.fillText(`${formatValue(lo)}–${formatValue(hi)} ${this.displayUnitLabel(option)}`, 4, H);
    ctx.globalAlpha = 1;
  }

  /* ---------------- provenance panel ---------------- */

  toggleInfo(open) {
    this.info.hidden = !open;
    if (open) this.renderInfo();
  }

  refreshInfo() {
    if (!this.info.hidden) this.renderInfo();
  }

  renderInfo() {
    const t = this.t;
    const layer = this.state.layer;
    if (!layer || !this.palette) return;
    const prov = this.source.provenance || {};
    const option = this.unitOption();
    const model = this.model();
    const dz = this.dataZoom();
    const active = this.domainsAt(dz);
    const interp = this.state.interpolate && !layer.categorical;
    const dl = (pairs) => h("dl", {}, ...pairs.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v ?? "—")]));
    const portrayal = [
      ["Palette", `${layer.palette.length} stops, ${this.palette.min}…${this.palette.max} ${layer.unit || ""}; ${layer.categorical ? "stepped (categorical)" : "linear RGBA interpolation sampled into a 1024-entry table"}; nodata transparent; opacity ${this.cfg.opacity}`],
      ["Domain mosaic", model.domains.length > 1
        ? `${this.state.domainMode === "auto" ? "automatic" : `fixed to ${this.state.domainMode}`}: ${active.map((d) => `${d.id} (native z${d.maxZoom}, requested z${Math.min(dz, d.maxZoom)})`).join(", ")}; finite values of finer domains replace coarser ones without blending; a finer domain is added once the coarser one is enlarged beyond its native zoom`
        : `${active.map((d) => `${d.id} (native z${d.maxZoom}, requested z${Math.min(dz, d.maxZoom)})`).join(", ")}`],
      ["Interpolation", interp
        ? "bilinear interpolation of stored values where a domain is enlarged beyond its native zoom; nearest stored cell wherever a neighbour is missing; tile edges clamped (no cross-tile neighbours)"
        : layer.categorical ? "none: categorical values are never interpolated" : "none: stored cells are enlarged unchanged (nearest neighbour)"],
      ["Display unit", option.factor === 1 && option.offset === 0 ? `${this.displayUnitLabel(option) || "none"} (as stored)` : `${this.displayUnitLabel(option)} = stored × ${option.factor}${option.offset ? ` + ${option.offset}` : ""}`],
      ["Point values", "the nearest stored cell of the finest domain covering the point; never interpolated"],
    ];
    if (Array.isArray(layer.validRange)) portrayal.unshift(["Valid range", `values outside [${layer.validRange[0]}, ${layer.validRange[1]}] ${layer.unit || ""} are treated as missing (declared by the layer catalogue)`]);
    if (layer.kind === "vector") {
      portrayal.unshift(["Derived quantity", `speed = √(${layer.u}² + ${layer.v}²) per displayed cell; direction = atan2(−u, −v) (meteorological, from)`]);
      portrayal.push(["Particles", this.state.particles ? `visual cue only: screen displacement ${(this.cfg.particleSpeed * (layer.particleScale || 1)).toFixed(2)} px per (m s⁻¹) per frame from the displayed vector; not trajectories` : "off"]);
    }
    if (this.stations) {
      const st = this.cfg.stations;
      portrayal.push(["Station observations", this.state.stationsVisible
        ? `${this.stations.stations().length} stations from ${st.source} (public snapshot endpoint, relayed and cached by this site); ${st.mode === "timeline"
          ? "markers show the stored sample nearest the timeline time, if within 1.5 × the median sampling interval (at least 30 min) of the past-week series; otherwise none"
          : `markers show the latest observation, refreshed every ${st.refresh} s; observations older than 3 h are dimmed`}; marker quantity ${markerVariable(st.variable, layer)}; values as reported by the portal, without quality control by this plugin (units renamed C→degC, m/s→m s-1, deg→degree, mm/h→mm h-1); coloured with this layer's palette only when units agree; never interpolated or blended into the model field`
        : "off"]);
    }
    if (layer.isolines) portrayal.push(["Isolines", this.state.isolines ? `marching squares on the displayed field, every ${this.cfg.isolineStride}th view pixel or coarser, interval ${layer.isolines.interval} ${layer.unit || ""}; cells containing nodata skipped` : "off"]);
    this.info.replaceChildren(...[
      h("button", { class: "dtw-info-close", type: "button", "aria-label": t("close"), onclick: () => this.toggleInfo(false) }, icon("close")),
      h("h3", {}, layer.quantity || layer.label),
      h("h4", {}, t("source")),
      dl([
        ["Server", this.cfg.relay
          ? `${this.cfg.serverUrl} — relayed by this WordPress site to its configured DataTiles server; responses are passed on unchanged`
          : this.cfg.serverUrl || location.origin],
        ["Endpoint", ENDPOINT],
        ["Model", `${model.label} (${layer.product}); domains ${model.domains.map((d) => d.id).join(", ")}`],
        ["Shown at centre", this.state.shownDomain || "—"],
        ["Frame", this.state.frame],
        ["Variables", layerVariables(layer).join(", ")],
        [t("storedUnit"), String(this.storedUnit() || "none declared")],
        ["Media type", "application/vnd.datatiles.dnt1 (numeric)"],
      ]),
      h("h4", {}, t("serverDerivation")),
      dl([["Algorithm", prov.algorithm], ["Source CRS", prov.sourceCrs], ["Output grid", prov.outputCrs], ["View data zoom", String(dz)]]),
      h("h4", {}, t("clientPortrayal")),
      dl(portrayal),
      layer.note ? h("p", { class: "dtw-note" }, layer.note) : null,
      this.unitMismatch() ? h("p", { class: "dtw-note" }, this.unitMismatch()) : null,
      this.cfg.attribution ? h("p", {}, this.cfg.attribution) : null,
      h("p", { class: "dtw-warning" }, t("notice")),
    ].filter(Boolean));
  }

  destroy() {
    this.stations?.stop();
    this.setWindowMode(false);
    document.removeEventListener("fullscreenchange", this.onFullscreenChange);
    document.removeEventListener("webkitfullscreenchange", this.onFullscreenChange);
    document.removeEventListener("keydown", this.onWindowKey);
    this.state.playing = false;
    cancelAnimationFrame(this.particleFrame);
    this.resizeObserver.disconnect();
    this.theme.dispose();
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

/** ISO-8601 instant to the server's YYYYMMDDZhhmm frame stamp (for formatting). */
function isoToStamp(iso) {
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? nowStamp(d) : "";
}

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
  const num = (v, d) => (v !== "" && v !== null && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : d);
  const center = Array.isArray(c.center) && c.center.length === 2 ? c.center.map(Number) : [40.8, 14.25];
  const a = c.appearance || {};
  const controls = {};
  for (const k of CONTROLS) controls[k] = a.controls?.[k] !== false;
  return {
    serverUrl: String(c.serverUrl ?? "").replace(/\/+$/, ""),
    apiKey: typeof c.apiKey === "string" ? c.apiKey.trim() : "",
    relay: c.relay === true,
    title: c.title || "DataTiles Weather",
    layers: Array.isArray(c.layers) ? c.layers : [],
    models: Array.isArray(c.models) ? c.models : [],
    initialLayer: c.initialLayer || null,
    initialTime: c.initialTime || null,
    domain: c.domain || "auto",
    center,
    zoom: num(c.zoom, 5),
    minZoom: num(c.minZoom, 2),
    maxZoom: num(c.maxZoom, 13),
    minDataZoom: num(c.minDataZoom, 0),
    maxDataZoom: num(c.maxDataZoom, 7),
    maxViewDataZoom: num(c.maxViewDataZoom, 12),
    opacity: clamp(num(c.opacity, 0.85), 0.1, 1),
    particles: c.particles !== false,
    particleMax: num(c.particleMax, 4000),
    particleSpeed: num(c.particleSpeed, 0.25),
    interpolate: c.interpolate !== false && c.smooth !== false,
    cooperative: c.cooperative !== false,
    fullscreen: c.fullscreen === "window" ? "window" : "screen",
    playbackMs: num(c.playbackMs, 900),
    maxDays: clamp(num(c.maxDays, 7), 1, 31),
    isolineStride: clamp(Math.round(num(c.isolineStride, 4)), 1, 32),
    seriesMax: num(c.seriesMax, 72),
    cacheTiles: num(c.cacheTiles, 192),
    basemap: { enabled: Boolean(c.basemap?.enabled && c.basemap?.url), url: c.basemap?.url || "", attribution: c.basemap?.attribution || "", maxZoom: num(c.basemap?.maxZoom, 19) },
    appearance: {
      theme: ["auto", "system", "light", "dark"].includes(a.theme) ? a.theme : "auto",
      accent: a.accent || null, accentText: a.accentText || null, font: a.font || null,
      radius: a.radius === undefined || a.radius === null || a.radius === "" ? null : num(a.radius, null),
      panelOpacity: a.panelOpacity === undefined || a.panelOpacity === null || a.panelOpacity === "" ? null : num(a.panelOpacity, null),
      scale: a.scale === undefined || a.scale === null || a.scale === "" ? null : num(a.scale, null),
      basemapBlend: a.basemapBlend !== false,
      darkSelectors: Array.isArray(a.darkSelectors) && a.darkSelectors.length ? a.darkSelectors : undefined,
      lightSelectors: Array.isArray(a.lightSelectors) && a.lightSelectors.length ? a.lightSelectors : undefined,
      controls,
    },
    stations: c.stations && c.stations.endpoint ? {
      endpoint: String(c.stations.endpoint), source: String(c.stations.source || ""),
      mode: c.stations.mode === "timeline" ? "timeline" : "realtime",
      refresh: clamp(num(c.stations.refresh, 120), 60, 3600),
      window: String(c.stations.window || "24h"),
      windows: Array.isArray(c.stations.windows) && c.stations.windows.length ? c.stations.windows.map(String) : ["hour", "24h", "week"],
      variable: String(c.stations.variable || "auto"), attribution: String(c.stations.attribution || ""),
    } : null,
    attribution: c.attribution || "",
    locale: c.locale || (typeof document !== "undefined" ? document.documentElement.lang : "") || "en",
    i18n: c.i18n || {},
  };
}

/* ------------------------------------------------------------------ */
/* Mounting and the page-level API.                                   */
/* ------------------------------------------------------------------ */

const instances = [];

export function mountAll(scope = document) {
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
  // Portals with their own day/night switch may call DataTilesWeather.setTheme("dark")
  // or dispatch document.dispatchEvent(new CustomEvent("datatiles-weather:theme", {detail: "dark"})).
  const api = {
    instances,
    mount: mountAll,
    setTheme(mode) { for (const i of instances) i.setTheme(mode); },
  };
  globalThis.DataTilesWeather = api;
  document.addEventListener("datatiles-weather:theme", (e) => api.setTheme(e.detail));
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => mountAll());
  else mountAll();
}

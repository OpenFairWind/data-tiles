/*
 * DataTiles Weather Explorer — dependency-free canvas map engine.
 *
 * A minimal WebMercatorQuad viewer: pointer/touch panning, wheel and pinch
 * zooming, keyboard navigation, stacked canvases, and an optional third-party
 * raster basemap used only as geographic context. Scientific layers are drawn
 * by the caller from decoded numeric arrays.
 */
import { LruCache, TILE_SIZE, lonLatToWorld, worldToLonLat } from "./weather-core.js";

export class SlippyMap {
  constructor(element, options = {}) {
    this.el = element;
    this.minZoom = options.minZoom ?? 2;
    this.maxZoom = options.maxZoom ?? 11;
    const [lat, lon] = options.center ?? [40.8, 14.25];
    this.center = lonLatToWorld(lon, lat);
    this.zoom = clamp(options.zoom ?? 5, this.minZoom, this.maxZoom);
    this.basemap = options.basemap && options.basemap.url ? options.basemap : null;
    // Cooperative gestures: inside a scrolling page the wheel and one-finger
    // touch scroll the page; Ctrl/⌘ + wheel and two fingers move the map.
    this.cooperative = options.cooperative !== false;
    this.listeners = { view: [], click: [], move: [], render: [], hint: [] };
    this.canvases = [];
    this.images = new LruCache(256);
    this.dirty = true;
    this.pointers = new Map();
    this.layersByName = {};

    this.el.classList.add("dtw-map");
    this.el.tabIndex = 0;
    this.addCanvas("field");
    if (this.basemap) this.addCanvas("base", "dtw-base");
    this.addCanvas("isolines");
    this.addCanvas("particles");

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.el);
    this.resize();
    this.bindEvents();
    this.frame = requestAnimationFrame(() => this.loop());
  }

  addCanvas(name, className = "") {
    const canvas = document.createElement("canvas");
    canvas.className = `dtw-canvas dtw-canvas-${name} ${className}`.trim();
    canvas.setAttribute("aria-hidden", "true");
    this.el.appendChild(canvas);
    const entry = { name, canvas, ctx: canvas.getContext("2d") };
    this.canvases.push(entry);
    this.layersByName[name] = entry;
    return entry;
  }

  layer(name) { return this.layersByName[name]; }

  on(type, fn) { this.listeners[type].push(fn); return () => this.off(type, fn); }
  off(type, fn) { this.listeners[type] = this.listeners[type].filter((f) => f !== fn); }
  emit(type, payload) { for (const fn of this.listeners[type]) fn(payload); }

  resize() {
    const rect = this.el.getBoundingClientRect();
    this.width = Math.max(1, Math.round(rect.width));
    this.height = Math.max(1, Math.round(rect.height));
    this.dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    for (const { canvas, ctx } of this.canvases) {
      canvas.width = Math.round(this.width * this.dpr);
      canvas.height = Math.round(this.height * this.dpr);
      canvas.style.width = `${this.width}px`;
      canvas.style.height = `${this.height}px`;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }
    this.changed(true);
  }

  /** Scale: CSS pixels per normalised world unit. */
  get scale() { return TILE_SIZE * 2 ** this.zoom; }

  worldToScreen(x, y) {
    return { x: (x - this.center.x) * this.scale + this.width / 2, y: (y - this.center.y) * this.scale + this.height / 2 };
  }

  screenToWorld(sx, sy) {
    return { x: this.center.x + (sx - this.width / 2) / this.scale, y: this.center.y + (sy - this.height / 2) / this.scale };
  }

  getCenterLonLat() { return worldToLonLat(this.center.x, this.center.y); }

  setView(lat, lon, zoom = this.zoom) {
    this.center = lonLatToWorld(lon, lat);
    this.zoom = clamp(zoom, this.minZoom, this.maxZoom);
    this.constrain();
    this.changed(true);
  }

  /** Visible tile ranges at zoom `z`; `x` may exceed [0, 2^z) for wrapped copies. */
  visibleTiles(z, margin = 0) {
    const n = 2 ** z;
    const a = this.screenToWorld(-margin, -margin);
    const b = this.screenToWorld(this.width + margin, this.height + margin);
    const x0 = Math.floor(a.x * n);
    const x1 = Math.floor(b.x * n);
    const y0 = Math.max(0, Math.floor(a.y * n));
    const y1 = Math.min(n - 1, Math.floor(b.y * n));
    const tiles = [];
    const cx = this.center.x * n;
    const cy = this.center.y * n;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) tiles.push({ z, x: ((x % n) + n) % n, y, ux: x });
    }
    // Load from the centre outwards so the area of interest appears first.
    tiles.sort((p, q) => Math.hypot(p.ux + 0.5 - cx, p.y + 0.5 - cy) - Math.hypot(q.ux + 0.5 - cx, q.y + 0.5 - cy));
    return tiles;
  }

  /** Screen rectangle of tile (z, ux, y) where ux is the unwrapped column. */
  tileRect(z, ux, y) {
    const n = 2 ** z;
    const p = this.worldToScreen(ux / n, y / n);
    const size = this.scale / n;
    return { x: p.x, y: p.y, size };
  }

  zoomAround(sx, sy, newZoom) {
    newZoom = clamp(newZoom, this.minZoom, this.maxZoom);
    if (newZoom === this.zoom) return;
    const before = this.screenToWorld(sx, sy);
    this.zoom = newZoom;
    const after = this.screenToWorld(sx, sy);
    this.center.x += before.x - after.x;
    this.center.y += before.y - after.y;
    this.constrain();
    this.changed(true);
  }

  panBy(dx, dy) {
    this.center.x -= dx / this.scale;
    this.center.y -= dy / this.scale;
    this.constrain();
    this.changed(true);
  }

  constrain() {
    this.center.x = ((this.center.x % 1) + 1) % 1;
    const half = this.height / 2 / this.scale;
    this.center.y = half >= 0.5 ? 0.5 : clamp(this.center.y, half, 1 - half);
  }

  changed(viewMoved = false) {
    this.dirty = true;
    if (viewMoved) this.emit("move", this);
  }

  /** Whether direct gestures apply (non-cooperative map, full screen, or full window). */
  direct() {
    const fs = document.fullscreenElement || document.webkitFullscreenElement;
    return !this.cooperative || this.forceDirect === true || Boolean(fs && fs.contains(this.el));
  }

  bindEvents() {
    const el = this.el;
    let lastTap = 0;
    let moved = false;
    let pinch = null;

    el.addEventListener("pointerdown", (e) => {
      if (e.target.closest && e.target.closest(".dtw-ui")) return;
      el.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
      moved = false;
      if (this.pointers.size === 2) {
        const [p, q] = [...this.pointers.values()];
        pinch = { d: Math.hypot(p.x - q.x, p.y - q.y), zoom: this.zoom };
      }
      el.classList.add("dtw-dragging");
    });

    el.addEventListener("pointermove", (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (Math.hypot(e.clientX - p.sx, e.clientY - p.sy) > 4) moved = true;
      if (this.pointers.size === 1 && e.pointerType === "touch" && !this.direct()) {
        if (moved) this.emit("hint", "touch");
      } else if (this.pointers.size === 1) this.panBy(dx, dy);
      else if (this.pointers.size === 2 && pinch) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const rect = el.getBoundingClientRect();
        const mx = (a.x + b.x) / 2 - rect.left;
        const my = (a.y + b.y) / 2 - rect.top;
        this.zoomAround(mx, my, pinch.zoom + Math.log2(d / (pinch.d || 1)));
        this.panBy(dx / 2, dy / 2);
      }
    });

    const end = (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) pinch = null;
      if (this.pointers.size === 0) {
        el.classList.remove("dtw-dragging");
        this.emit("view", this);
        if (!moved && e.type === "pointerup") {
          const rect = el.getBoundingClientRect();
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;
          const now = performance.now();
          if (now - lastTap < 300) {
            this.zoomAround(sx, sy, Math.round(this.zoom) + 1);
            this.emit("view", this);
          } else {
            const w = this.screenToWorld(sx, sy);
            this.emit("click", { world: w, lonLat: worldToLonLat(((w.x % 1) + 1) % 1, w.y), screen: { x: sx, y: sy } });
          }
          lastTap = now;
        }
      }
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);

    let wheelTimer = 0;
    el.addEventListener("wheel", (e) => {
      if (e.target.closest && e.target.closest(".dtw-ui")) return;
      if (!this.direct() && !e.ctrlKey && !e.metaKey) { this.emit("hint", "wheel"); return; }
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
      this.zoomAround(e.clientX - rect.left, e.clientY - rect.top, this.zoom - (e.deltaY * unit) / 300);
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => this.emit("view", this), 160);
    }, { passive: false });

    el.addEventListener("keydown", (e) => {
      if (e.target !== el) return;
      const step = 80;
      const actions = {
        ArrowLeft: () => this.panBy(step, 0), ArrowRight: () => this.panBy(-step, 0),
        ArrowUp: () => this.panBy(0, step), ArrowDown: () => this.panBy(0, -step),
        "+": () => this.zoomAround(this.width / 2, this.height / 2, Math.round(this.zoom) + 1),
        "=": () => this.zoomAround(this.width / 2, this.height / 2, Math.round(this.zoom) + 1),
        "-": () => this.zoomAround(this.width / 2, this.height / 2, Math.round(this.zoom) - 1),
      };
      if (actions[e.key]) { e.preventDefault(); actions[e.key](); this.emit("view", this); }
    });
  }

  loop() {
    this.frame = requestAnimationFrame(() => this.loop());
    if (this.dirty) {
      this.dirty = false;
      if (this.basemap) this.drawBasemap();
      this.emit("render", this);
    }
  }

  drawBasemap() {
    const { ctx } = this.layer("base");
    ctx.clearRect(0, 0, this.width, this.height);
    const z = clamp(Math.round(this.zoom), 0, this.basemap.maxZoom ?? 19);
    for (const t of this.visibleTiles(z)) {
      const r = this.tileRect(t.z, t.ux, t.y);
      const img = this.basemapImage(t.z, t.x, t.y);
      if (img && img.complete && img.naturalWidth) {
        ctx.drawImage(img, r.x, r.y, r.size + 0.5, r.size + 0.5);
      } else {
        this.drawBasemapFallback(ctx, t, r);
      }
    }
  }

  drawBasemapFallback(ctx, t, r) {
    for (let up = 1; up <= 4 && t.z - up >= 0; up++) {
      const pz = t.z - up;
      const f = 2 ** up;
      const px = Math.floor(t.x / f);
      const py = Math.floor(t.y / f);
      const img = this.images.get(`${pz}/${px}/${py}`);
      if (img && img.complete && img.naturalWidth) {
        const s = img.naturalWidth / f;
        ctx.drawImage(img, (t.x % f) * s, (t.y % f) * s, s, s, r.x, r.y, r.size + 0.5, r.size + 0.5);
        return;
      }
    }
  }

  basemapImage(z, x, y) {
    const key = `${z}/${x}/${y}`;
    let img = this.images.get(key);
    if (!img) {
      img = new Image();
      img.decoding = "async";
      img.referrerPolicy = "strict-origin-when-cross-origin";
      img.onload = () => this.changed();
      img.src = this.basemap.url.replace("{z}", z).replace("{x}", x).replace("{y}", y);
      this.images.set(key, img);
    }
    return img;
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.el.replaceChildren();
  }
}

export function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

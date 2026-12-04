/*
 * DataTiles Weather Explorer — light/dark theme resolution.
 *
 * Mode "auto" follows the hosting portal: first the configured dark/light
 * selectors (theme switchers usually toggle a class or data attribute on
 * <html> or <body>), then the luminance of the page background behind the map,
 * then the operating-system preference. "system" uses only the operating-system
 * preference; "light" and "dark" are fixed. Portals with their own toggle can
 * also dispatch `datatiles-weather:theme` on `document` with detail
 * "light" | "dark" | "auto".
 */

export const DEFAULT_DARK_SELECTORS = [
  "html[data-theme='dark']", "html[data-bs-theme='dark']", "html[data-color-scheme='dark']", "html[data-mode='dark']",
  "html.dark", "html.dark-mode", "html.theme-dark", "html.is-dark-theme",
  "body.dark", "body.dark-mode", "body.theme-dark", "body.is-dark-theme", "body[data-theme='dark']",
];
export const DEFAULT_LIGHT_SELECTORS = [
  "html[data-theme='light']", "html[data-bs-theme='light']", "html[data-color-scheme='light']", "html[data-mode='light']",
  "html.light", "html.light-mode", "html.theme-light", "body.light", "body.light-mode", "body.theme-light", "body[data-theme='light']",
];

/** Relative luminance (sRGB, 0..1) of a CSS rgb()/rgba() colour, or null if transparent/unknown. */
export function luminance(cssColor) {
  const m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/.exec(String(cssColor || ""));
  if (!m) return null;
  const alpha = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  if (alpha < 0.5) return null;
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(+m[1]) + 0.7152 * lin(+m[2]) + 0.0722 * lin(+m[3]);
}

function matchesAny(selectors, root) {
  for (const sel of selectors) {
    try {
      if (document.documentElement.matches(sel) || (document.body && document.body.matches(sel)) || root.closest(sel)) return true;
    } catch { /* an invalid administrator selector is ignored */ }
  }
  return false;
}

/** Background luminance of the closest ancestor with an opaque background. */
function ancestorBackground(root) {
  for (let el = root.parentElement; el; el = el.parentElement) {
    const l = luminance(getComputedStyle(el).backgroundColor);
    if (l !== null) return l;
  }
  return null;
}

export function resolveTheme(mode, root, options = {}) {
  if (mode === "light" || mode === "dark") return { theme: mode, source: "fixed" };
  const system = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  if (mode === "system") return { theme: system, source: "system" };
  if (matchesAny(options.darkSelectors || DEFAULT_DARK_SELECTORS, root)) return { theme: "dark", source: "portal selector" };
  if (matchesAny(options.lightSelectors || DEFAULT_LIGHT_SELECTORS, root)) return { theme: "light", source: "portal selector" };
  const l = ancestorBackground(root);
  if (l !== null) return { theme: l < 0.25 ? "dark" : "light", source: "page background" };
  return { theme: system, source: "system" };
}

/** Keep `root.dataset.dtwTheme` in step with the portal; returns a disposer. */
export function followTheme(root, getMode, options, onChange) {
  let current = null;
  const apply = () => {
    const r = resolveTheme(getMode(), root, options);
    if (r.theme !== current) {
      current = r.theme;
      root.dataset.dtwTheme = r.theme;
      onChange?.(r);
    }
    root.dataset.dtwThemeSource = r.source;
  };
  const media = matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", apply);
  const observer = new MutationObserver(apply);
  const watch = { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-bs-theme", "data-color-scheme", "data-mode"] };
  observer.observe(document.documentElement, watch);
  if (document.body) observer.observe(document.body, watch);
  apply();
  return { apply, dispose() { media.removeEventListener("change", apply); observer.disconnect(); } };
}

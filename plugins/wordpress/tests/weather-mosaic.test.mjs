// node --test plugins/wordpress/tests/weather-mosaic.test.mjs
// Multi-domain mosaic, interpolation, model resolution, stepped palettes and theme luminance.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { compilePalette, resolveModels } from "../datatiles-weather/assets/js/weather-core.js";
import {
  CoverageIndex, activeDomains, domainActive, isEmptyField, resampleInto, sourceRegion,
} from "../datatiles-weather/assets/js/weather-mosaic.js";
import { luminance } from "../datatiles-weather/assets/js/weather-theme.js";

const doc = JSON.parse(readFileSync(new URL("../datatiles-weather/assets/catalogue.json", import.meta.url)));
const wrf5 = doc.models.find((m) => m.id === "wrf5").domains;

test("a view tile maps to a sub-square of the capped source tile", () => {
  assert.deepEqual(sourceRegion(5, 17, 12, 7, 256), { z: 5, x: 17, y: 12, shift: 0, ox: 0, oy: 0, span: 256 });
  const r = sourceRegion(7, 69, 49, 5, 256);
  assert.deepEqual([r.z, r.x, r.y, r.shift, r.ox, r.oy, r.span], [5, 17, 12, 2, 64, 64, 64]);
});

test("finer domains join only beyond the coarser domain's native zoom", () => {
  const ids = (dz) => activeDomains(wrf5, dz).map((d) => d.id);
  assert.deepEqual(ids(3), ["d01"]);
  assert.deepEqual(ids(4), ["d01"]);
  assert.deepEqual(ids(5), ["d01", "d02"]);
  assert.deepEqual(ids(6), ["d01", "d02", "d03"]);
  assert.deepEqual(ids(9), ["d01", "d02", "d03"]);
  assert.deepEqual(activeDomains(wrf5, 9, "d02").map((d) => d.id), ["d02"], "a fixed domain is used alone");
  assert.equal(domainActive(wrf5, 0, 0), true);
});

test("nearest resampling enlarges stored cells; bilinear interpolates only between finite neighbours", () => {
  const field = { width: 2, height: 2, data: Float32Array.from([0, 10, 20, NaN]) };
  const region = { shift: 1, ox: 0, oy: 0, span: 1 };
  const near = new Float32Array(4).fill(NaN);
  const dom = new Uint8Array(4).fill(255);
  assert.equal(resampleInto(near, dom, 3, field, region, false, 2), 4);
  assert.deepEqual([...near], [0, 0, 0, 0]);
  assert.deepEqual([...dom], [3, 3, 3, 3]);

  const smooth = Float32Array.from([1, 2, 3, 4]);
  const grid = { width: 2, height: 2, data: Float32Array.from([0, 10, 20, 30]) };
  const out = new Float32Array(16).fill(NaN);
  resampleInto(out, null, 0, grid, { shift: 1, ox: 0, oy: 0, span: 4 }, true, 4);
  assert.equal(out[0], 0, "edge samples clamp to the stored cell");
  assert.equal(out[5], 7.5, "interior samples are bilinear: 0.25 of the way in x and y");
  assert.ok(out[15] === 30);
  const holed = new Float32Array(16).fill(NaN);
  resampleInto(holed, null, 0, field, { shift: 1, ox: 0, oy: 0, span: 4 }, true, 4);
  assert.equal(holed[5], 0, "a missing neighbour falls back to the nearest stored cell");
  assert.ok(Number.isNaN(holed[15]), "nodata is never filled");
  assert.deepEqual([...smooth], [1, 2, 3, 4]);
});

test("finer domains overwrite coarser ones only where finite", () => {
  const out = new Float32Array(4).fill(NaN);
  const dom = new Uint8Array(4).fill(255);
  const region = { shift: 0, ox: 0, oy: 0, span: 2 };
  resampleInto(out, dom, 0, { width: 2, height: 2, data: Float32Array.from([1, 1, 1, 1]) }, region, true, 2);
  resampleInto(out, dom, 1, { width: 2, height: 2, data: Float32Array.from([NaN, 2, NaN, 2]) }, region, true, 2);
  assert.deepEqual([...out], [1, 2, 1, 2]);
  assert.deepEqual([...dom], [0, 1, 0, 1]);
});

test("coverage memory trusts ancestors only from the trust zoom", () => {
  const c = new CoverageIndex();
  c.markEmpty("wrf5|d03|T2C", 6, 34, 24);
  assert.equal(c.knownEmpty("wrf5|d03|T2C", 6, 34, 24), true);
  assert.equal(c.knownEmpty("wrf5|d03|T2C", 8, 137, 99, 6), true);
  assert.equal(c.knownEmpty("wrf5|d03|T2C", 8, 137, 99, 7), false);
  assert.equal(c.knownEmpty("wrf5|d02|T2C", 6, 34, 24), false);
  assert.equal(isEmptyField({ data: Float32Array.from([NaN, NaN]) }), true);
  assert.equal(isEmptyField({ data: Float32Array.from([NaN, 0]) }), false);
});

test("models combine catalogue order with server domains", () => {
  const products = [
    { id: "wrf5", domains: ["d03", "d01", "d02"] },
    { id: "rms3", domains: ["d03"] },
    { id: "new", domains: ["d01"] },
  ];
  const models = resolveModels(doc.models, products, 7);
  assert.deepEqual(models.get("wrf5").domains.map((d) => d.id), ["d01", "d02", "d03"]);
  assert.equal(models.get("rms3").label, "ROMS");
  assert.deepEqual(models.get("new"), { id: "new", label: "new", domains: [{ id: "d01", maxZoom: 7 }] });
  assert.ok(!models.has("ww33"), "models absent from the server are not offered");
});

test("categorical palettes are stepped, continuous palettes interpolate", () => {
  const stops = [[0, "#000000"], [1, "#ffffff"]];
  const step = compilePalette(stops, { step: true });
  const lin = compilePalette(stops);
  assert.deepEqual(step(0.6).slice(0, 3), [0, 0, 0]);
  assert.deepEqual(step(1).slice(0, 3), [255, 255, 255]);
  assert.ok(lin(0.5)[0] > 100 && lin(0.5)[0] < 160);
});

test("portal background luminance decides auto theme", () => {
  assert.ok(luminance("rgb(255, 255, 255)") > 0.99);
  assert.ok(luminance("rgb(17, 17, 17)") < 0.25);
  assert.equal(luminance("rgba(0, 0, 0, 0)"), null, "transparent backgrounds are skipped");
  assert.equal(luminance("transparent"), null);
});

test("every catalogue layer names a declared model", () => {
  const ids = new Set(doc.models.map((m) => m.id));
  for (const layer of doc.layers) assert.ok(ids.has(layer.product), layer.id);
  for (const m of doc.models) {
    const zooms = m.domains.map((d) => d.maxZoom);
    assert.deepEqual(zooms, [...zooms].sort((a, b) => a - b), `${m.id} domains run coarse to fine`);
  }
});

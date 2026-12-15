// node --test plugins/wordpress/tests/weather-core.test.mjs
// Optional: DTW_DNT1_FIXTURE=<path> DTW_DNT1_EXPECT=<json> exercise the vendored decoder on a Python-encoded tile.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  apiUrl, availableLayers, colorizeField, compilePalette, convert, domainsFor, framesFor, isolineSegments, legendTicks,
  lonLatToWorld, maskOutsideRange, nearestFrame, parseFrameTime, physicalField, tileUrl, timelineDays, unitOptions, vectorMagnitude,
  windFromDirection, worldToLonLat, worldToTilePixel,
} from "../datatiles-weather/assets/js/weather-core.js";
import { decodeDNT1 } from "../datatiles-weather/assets/js/vendor/datatiles-client.js";

const catalogue = JSON.parse(readFileSync(new URL("../datatiles-weather/assets/catalogue.json", import.meta.url))).layers;

test("WebMercator round trip and XYZ tile addressing", () => {
  const w = lonLatToWorld(14.25, 40.8);
  const back = worldToLonLat(w.x, w.y);
  assert.ok(Math.abs(back.lon - 14.25) < 1e-9 && Math.abs(back.lat - 40.8) < 1e-9);
  const t = worldToTilePixel(w.x, w.y, 5);
  assert.deepEqual([t.z, t.x, t.y, t.valid], [5, 17, 12, true]);
  assert.ok(t.px >= 0 && t.px < 256 && t.py >= 0 && t.py < 256);
  assert.equal(worldToTilePixel(1.25, 0.5, 2).x, 1, "columns wrap around the antimeridian");
});

test("tile URLs address only the numeric NetCDF endpoint", () => {
  const url = tileUrl("https://dt.example/", { product: "wrf5", domain: "d01", time: "20260907Z1200", variable: "T2C", z: 5, x: 16, y: 11 });
  assert.equal(url, "https://dt.example/api/netcdf/wrf5/d01/20260907Z1200/tiles/5/16/11?variable=T2C");
  assert.ok(!/\/maps\/|\.png|\.webp/.test(url));
});

test("palette interpolation, clamping and nodata transparency", () => {
  const p = compilePalette([[10, "#ffffff"], [0, "#000000"]]);
  assert.deepEqual(p(5), [128, 128, 128, 255]);
  assert.deepEqual(p(-5), [0, 0, 0, 255]);
  assert.deepEqual(p(99), [255, 255, 255, 255]);
  assert.equal(p(NaN), null);
  const rgba = colorizeField({ width: 2, height: 1, data: Float32Array.from([10, NaN]) }, p);
  assert.deepEqual([...rgba], [255, 255, 255, 255, 0, 0, 0, 0]);
  assert.throws(() => compilePalette([[0, "red"]]));
});

test("every bundled palette compiles", () => {
  for (const layer of catalogue) assert.ok(compilePalette(layer.palette).max > compilePalette(layer.palette).min, layer.id);
});

test("display units are offered only for recognised stored units", () => {
  const f = unitOptions("C").find((o) => o.id === "°F");
  assert.equal(convert(100, f), 212);
  assert.equal(unitOptions("HPa")[0].id, "hPa");
  assert.equal(convert(10, unitOptions("m s-1").find((o) => o.id === "km/h")), 36);
  assert.deepEqual(unitOptions("%").map((o) => o.factor), [1], "percent is never rescaled");
  assert.deepEqual(unitOptions("furlongs").map((o) => o.label), ["furlongs"]);
  const ticks = legendTicks(compilePalette([[0, "#000000"], [30, "#ffffff"]]), unitOptions("m s-1")[0]);
  assert.deepEqual(ticks.map((t) => t.value), [0, 10, 20, 30]);
});

test("declared valid ranges mask out-of-range sentinels only", () => {
  const f = { width: 4, height: 1, data: Float32Array.from([0.5, 9.969209968386869e36, NaN, 100]) };
  assert.equal(maskOutsideRange(f, [0, 100]), 1);
  assert.ok(Number.isNaN(f.data[1]) && Number.isNaN(f.data[2]));
  assert.equal(f.data[3], 100, "the closed upper bound is kept");
  assert.equal(maskOutsideRange(f, undefined), 0);
  assert.deepEqual(catalogue.find((l) => l.id === "waves").validRange, [0, 100]);
});

test("vector magnitude and meteorological direction", () => {
  const u = { width: 1, height: 1, unit: "m s-1", data: Float32Array.from([3]) };
  const v = { width: 1, height: 1, unit: "m s-1", data: Float32Array.from([4]) };
  assert.equal(vectorMagnitude(u, v).data[0], 5);
  assert.equal(windFromDirection(0, -5), 0, "southward flow comes from the north");
  assert.equal(windFromDirection(-5, 0), 90, "westward flow comes from the east");
  assert.ok(Number.isNaN(windFromDirection(NaN, 1)));
});

test("isolines interpolate along edges and skip nodata cells", () => {
  const field = { width: 2, height: 2, data: Float32Array.from([0, 10, 0, 10]) };
  const segs = isolineSegments(field, 5);
  assert.equal(segs.length, 1);
  assert.deepEqual(segs[0], [1, 0.5, 1, 1.5, 5]);
  const gap = { width: 2, height: 2, data: Float32Array.from([0, NaN, 0, 10]) };
  assert.equal(isolineSegments(gap, 5).length, 0);
});

test("layers are filtered by server 1.4 and 1.3 discovery shapes", () => {
  const v14 = [{ id: "wrf5", variables: ["U10M", "V10M", "T2C"], domains: ["d02", "d01"] }];
  assert.deepEqual(availableLayers(catalogue, v14).map((l) => l.id), ["wind", "temperature"]);
  assert.deepEqual(domainsFor(v14[0]), ["d01", "d02"]);
  const v13 = [{ id: "wrf5", variables: ["T2C"], frames: [{ domain: "d01", time: "20260907Z1300" }, { domain: "d01", time: "20260907Z1200" }] }];
  assert.deepEqual(availableLayers(catalogue, v13).map((l) => l.id), ["temperature"]);
  assert.deepEqual(framesFor(v13[0], "d01"), ["20260907Z1200", "20260907Z1300"]);
  assert.deepEqual(availableLayers(catalogue, [{ id: "wrf5", variables: ["T2C"], domains: [] }]), []);
});

test("timeline days and nearest frame selection", () => {
  const now = new Date(Date.UTC(2026, 11, 4, 13));
  assert.deepEqual(timelineDays("20261206", now, 7), ["20261204", "20261205", "20261206"]);
  assert.deepEqual(timelineDays("20261202", now, 3), ["20261130", "20261201", "20261202"], "stale archives end at the latest day");
  assert.deepEqual(timelineDays("bad", now), []);
  assert.equal(parseFrameTime("20261204Z1300").toISOString(), "2026-12-04T13:00:00.000Z");
  assert.equal(nearestFrame(["20261204Z1200", "20261204Z1500"], "20261204Z1400"), "20261204Z1500");
});

test("vendored decoder reads a Python-encoded DNT1 tile", { skip: !process.env.DTW_DNT1_FIXTURE }, async () => {
  const bytes = readFileSync(process.env.DTW_DNT1_FIXTURE);
  const decoded = await decodeDNT1(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const field = physicalField(decoded);
  const expected = JSON.parse(process.env.DTW_DNT1_EXPECT);
  assert.equal(field.unit, expected.unit);
  assert.deepEqual([field.width, field.height], expected.shape.slice().reverse());
  expected.values.forEach((v, i) => {
    if (v === null) assert.ok(Number.isNaN(field.data[i]), `cell ${i} is nodata`);
    else assert.ok(Math.abs(field.data[i] - v) < 1e-4, `cell ${i}`);
  });
});

test("relay URLs work with pretty and plain WordPress permalinks", () => {
  const q = { product: "wrf5", domain: "d01", time: "20261215Z1200", variable: "T2C", z: 5, x: 17, y: 12 };
  assert.equal(tileUrl("https://site.test/wp-json/datatiles-weather/v1/relay", q),
    "https://site.test/wp-json/datatiles-weather/v1/relay/api/netcdf/wrf5/d01/20261215Z1200/tiles/5/17/12?variable=T2C");
  assert.equal(tileUrl("https://site.test/index.php?rest_route=/datatiles-weather/v1/relay", q),
    "https://site.test/index.php?rest_route=/datatiles-weather/v1/relay/api/netcdf/wrf5/d01/20261215Z1200/tiles/5/17/12&variable=T2C");
  assert.equal(apiUrl("https://dt.example/", "/api/netcdf/wrf5/d01/frames", { date: undefined }), "https://dt.example/api/netcdf/wrf5/d01/frames");
  assert.equal(apiUrl("https://dt.example", "/api/netcdf/wrf5/d01/frames", { date: "20261215" }), "https://dt.example/api/netcdf/wrf5/d01/frames?date=20261215");
});

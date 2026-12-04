// node --test plugins/wordpress/tests/weather-stations.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  compatibleUnit, markerVariable, nearestSample, sampleTolerance, seriesSegments, stationReading,
} from "../datatiles-weather/assets/js/weather-stations.js";

const series = {
  unit: "degC",
  t: ["2026-12-04T09:00:00Z", "2026-12-04T09:10:00Z", "2026-12-04T09:20:00Z", "2026-12-04T09:30:00Z"],
  v: [10, 11, null, 13],
};
const at = (iso) => Date.parse(iso);

test("marker quantity follows the layer unless set explicitly", () => {
  assert.equal(markerVariable("auto", { kind: "vector", product: "wrf5" }), "wind");
  assert.equal(markerVariable("auto", { kind: "scalar", variable: "SLP" }), "pressure");
  assert.equal(markerVariable("auto", { kind: "scalar", variable: "hs" }), "temperature");
  assert.equal(markerVariable("humidity", { kind: "scalar", variable: "SLP" }), "humidity");
});

test("tolerance is 1.5 sampling intervals with a 30-minute floor", () => {
  assert.equal(sampleTolerance(series.t), 30 * 60e3);
  assert.equal(sampleTolerance(["2026-12-04T00:00:00Z", "2026-12-04T01:00:00Z", "2026-12-04T02:00:00Z"]), 90 * 60e3);
});

test("nearest stored sample is returned without interpolation", () => {
  assert.deepEqual(nearestSample(series, at("2026-12-04T09:12:00Z")), { value: 11, time: "2026-12-04T09:10:00Z", deltaMs: -120e3 });
  assert.equal(nearestSample(series, at("2026-12-04T09:21:00Z")), null, "a missing value is not replaced by a neighbour");
  assert.equal(nearestSample(series, at("2026-12-04T12:00:00Z")), null, "outside the tolerance");
  assert.equal(nearestSample(null, 0), null);
});

test("readings: latest values in realtime, timeline samples otherwise", () => {
  const station = {
    last: "2026-12-04T09:30:00Z",
    values: { temperature: { value: 13, unit: "degC" }, pm10: { value: 5, unit: "ug m-3" }, humidity: { value: null, unit: "%" } },
    series: { temperature: series },
  };
  assert.deepEqual(Object.keys(stationReading(station, "realtime")), ["temperature"]);
  assert.equal(stationReading(station, "timeline", at("2026-12-04T09:01:00Z")).temperature.value, 10);
  assert.deepEqual(stationReading(station, "timeline", at("2026-12-05T09:00:00Z")), {});
});

test("palette colours apply only to matching units", () => {
  assert.ok(compatibleUnit("degC", "degC"));
  assert.ok(!compatibleUnit("degC", "K"));
  assert.ok(!compatibleUnit("", "degC"));
});

test("chart segments break at missing values and at gaps in the record", () => {
  const gappy = {
    t: ["2026-12-04T09:00:00Z", "2026-12-04T09:10:00Z", "2026-12-04T09:20:00Z", "2026-12-04T09:30:00Z", "2026-12-04T13:00:00Z", "2026-12-04T13:10:00Z"],
    v: [1, 2, null, 4, 5, 6],
  };
  const runs = seriesSegments(gappy);
  assert.deepEqual(runs.map((r) => r.map(([, v]) => v)), [[1, 2], [4], [5, 6]]);
  assert.deepEqual(seriesSegments({ t: [], v: [] }), []);
});

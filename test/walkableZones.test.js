const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeZones, pointInPolygon, toWorld } = require("../lib/walkableZones");

test("valid zones are rounded, de-duplicated and an explicit closing point dropped", () => {
  const res = normalizeZones([
    [[0.123456, 0.2], [0.123456, 0.2], [0.9, 0.2], [0.9, 0.9], [0.1, 0.9], [0.123456, 0.2]],
  ]);
  assert.equal(res.ok, true);
  assert.deepEqual(res.value, [[[0.1235, 0.2], [0.9, 0.2], [0.9, 0.9], [0.1, 0.9]]]);
});

test("an empty list is allowed (walk anywhere)", () => {
  assert.deepEqual(normalizeZones([]), { ok: true, value: [] });
});

test("bad zones are refused with a reason each", () => {
  const res = normalizeZones([
    [[0, 0], [1, 1]],                 // too few points
    [[0, 0], [0.5, 0.5], [1, 1]],     // no area
    [[0, 0], [2, 0], [1, 1]],         // outside the map
    "nope",
  ]);
  assert.equal(res.ok, false);
  assert.equal(res.errors.length, 4);
  assert.equal(normalizeZones("x").ok, false);
});

test("pointInPolygon and toWorld agree on a world-sized square", () => {
  const [square] = toWorld([[[0.1, 0.1], [0.5, 0.1], [0.5, 0.5], [0.1, 0.5]]], 2000, 1000);
  assert.deepEqual(square, [[200, 100], [1000, 100], [1000, 500], [200, 500]]);
  assert.equal(pointInPolygon(500, 300, square), true);
  assert.equal(pointInPolygon(1500, 300, square), false);
});

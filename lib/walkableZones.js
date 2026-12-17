/**
 * Walkable-zone rules, shared by the admin Maps routes and the zone store.
 *
 * A map's zones are polygons; each polygon is a list of [x, y] points stored
 * as fractions (0..1) of the map's width and height, so they stay put if a
 * map's artwork (and so its world width) changes. A player may stand anywhere
 * inside any of the polygons. An empty list means the whole map is walkable.
 */

const MAX_ZONES = 50;
const MIN_POINTS = 3;
const MAX_POINTS = 300;

const round4 = (n) => Math.round(n * 10000) / 10000;

/** Twice the signed area — zero means the points are all on one line. */
function doubleArea(points) {
  let sum = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    sum += points[j][0] * points[i][1] - points[i][0] * points[j][1];
  }
  return sum;
}

/**
 * Validates zones from the editor. Returns { ok: true, value } with cleaned
 * polygons (coordinates rounded to 4 decimals, repeated points dropped), or
 * { ok: false, errors }.
 */
function normalizeZones(input) {
  if (!Array.isArray(input)) return { ok: false, errors: ["Zones must be a list of polygons."] };
  if (input.length > MAX_ZONES) return { ok: false, errors: [`At most ${MAX_ZONES} zones per map.`] };

  const errors = [];
  const value = [];
  input.forEach((poly, zi) => {
    const label = `Zone ${zi + 1}`;
    if (!Array.isArray(poly)) {
      errors.push(`${label} isn't a list of points.`);
      return;
    }
    if (poly.length > MAX_POINTS) {
      errors.push(`${label} has more than ${MAX_POINTS} points.`);
      return;
    }
    const points = [];
    for (const p of poly) {
      const x = Number(Array.isArray(p) ? p[0] : NaN);
      const y = Number(Array.isArray(p) ? p[1] : NaN);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
        errors.push(`${label} has a point outside the map.`);
        return;
      }
      const pt = [round4(x), round4(y)];
      const prev = points[points.length - 1];
      if (!prev || prev[0] !== pt[0] || prev[1] !== pt[1]) points.push(pt);
    }
    // A closing point that repeats the first one adds nothing.
    if (points.length > 1) {
      const [first, last] = [points[0], points[points.length - 1]];
      if (first[0] === last[0] && first[1] === last[1]) points.pop();
    }
    if (points.length < MIN_POINTS) {
      errors.push(`${label} needs at least ${MIN_POINTS} different points.`);
      return;
    }
    if (doubleArea(points) === 0) {
      errors.push(`${label} has no area (its points are in a line).`);
      return;
    }
    value.push(points);
  });

  return errors.length ? { ok: false, errors } : { ok: true, value };
}

/** Ray casting: is (x, y) inside the polygon? Works in any units. */
function pointInPolygon(x, y, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Fraction polygons -> world-pixel polygons for a map of the given size. */
function toWorld(zones, width, height) {
  return zones.map((poly) => poly.map(([x, y]) => [Math.round(x * width), Math.round(y * height)]));
}

module.exports = { normalizeZones, pointInPolygon, toWorld, MAX_ZONES, MAX_POINTS };

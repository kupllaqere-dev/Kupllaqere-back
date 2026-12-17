const fs = require("fs");
const path = require("path");
const { rollSeed } = require("./seeds");
const { MAPS } = require("./maps");
const { toWorld } = require("./walkableZones");
const mapZoneStore = require("./mapZoneStore");

/**
 * Seed drops for the Garden.
 *
 * The Garden is a shared room, so the drops have to be server-owned: everyone
 * standing there sees the same seed in the same spot, and the first client to
 * claim one is the only client that gets it. Clients only render what they are
 * told about and ask to pick up by id.
 *
 * Seeds are ephemeral — they live in memory, expire on their own, and are gone
 * if the process restarts. Only the pickup (see lib/seedInventory.js) is
 * persisted.
 */

/** A new seed drops this often, as long as somebody is there to see it. */
const SPAWN_INTERVAL_MS = 10_000;

/** How long an unclaimed seed stays on the ground. */
const SEED_TTL_MS = 120_000;

/** Ceiling on unclaimed seeds, so an empty-but-watched Garden can't fill up. */
const MAX_ACTIVE = 12;

/** Keep drops from landing on top of each other (world px). */
const MIN_GAP = 220;

/** Tries at finding a walkable, well-spaced point before giving up this tick. */
const PLACEMENT_TRIES = 30;

// The Garden's walkable polygon, the same file the client loads for collision
// (see MapManager's `colliders` for the garden map). Seeds are placed inside it
// so every drop is reachable on foot.
const COLLIDERS_PATH = path.join(
  __dirname,
  "../../fv-game/public/assets/maps/mainmap/colliders.json",
);

/** Falls back to a rectangle in the middle of the map if the file is missing. */
const FALLBACK_POLYGON = [
  [400, 400], [4200, 400], [4200, 900], [400, 900],
];

function loadPolygon() {
  try {
    const data = JSON.parse(fs.readFileSync(COLLIDERS_PATH, "utf8"));
    const points = data?.walkableZones?.[0]?.points;
    if (Array.isArray(points) && points.length >= 3) return points;
  } catch (err) {
    console.error("Seed spawner: could not read garden colliders —", err.message);
  }
  return FALLBACK_POLYGON;
}

function boundsOf(points) {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return {
    minX: Math.min(...xs), maxX: Math.max(...xs),
    minY: Math.min(...ys), maxY: Math.max(...ys),
  };
}

/** Ray casting: counts polygon edges crossed by a ray heading right from x,y. */
function contains(points, x, y) {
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

let nextSeedId = 1;

class SeedSpawner {
  /**
   * @param {import("socket.io").Server} io
   * @param {object}   opts
   * @param {string}   opts.room        socket.io room the drops belong to
   * @param {Function} opts.isOccupied  () => boolean — is anyone in that room?
   * @param {string}   [opts.mapId]    the map the drops land on; walkable zones drawn
   *                                   for it in the admin Maps page win over the
   *                                   built-in garden polygon
   */
  constructor(io, { room, isOccupied, mapId = "garden" }) {
    this.io = io;
    this.room = room;
    this.isOccupied = isOccupied;
    this.map = MAPS.find((m) => m.id === mapId) || null;
    this.polygon = loadPolygon();
    this.bounds = boundsOf(this.polygon);
    this.active = new Map(); // id -> { id, seedId, rarity, x, y, expiresAt }
    this.timer = null;
  }

  start() {
    if (this.timer) return this;
    this.timer = setInterval(() => this.tick(), SPAWN_INTERVAL_MS);
    // Don't hold the process open just for seed drops.
    this.timer.unref?.();
    return this;
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  /** Everything currently on the ground, for a client that just walked in. */
  list() {
    this.prune();
    return [...this.active.values()].map(({ id, seedId, rarity, x, y }) => ({
      id, seedId, rarity, x, y,
    }));
  }

  /**
   * Hands the seed to the first caller and tells the room it's gone. Returns
   * the claimed seed, or null if it expired or somebody else was quicker.
   */
  claim(id, byName) {
    const seed = this.active.get(id);
    if (!seed) return null;
    if (seed.expiresAt <= Date.now()) {
      this.remove(id, null);
      return null;
    }
    this.active.delete(id);
    this.io.to(this.room).emit("seeds:removed", { id, by: byName || null });
    return seed;
  }

  /**
   * Puts a claimed seed back on the ground. Used when the grant that followed
   * the claim failed, so a database blip doesn't quietly eat someone's find.
   */
  restore(seed) {
    if (!seed || seed.expiresAt <= Date.now()) return;
    this.active.set(seed.id, seed);
    this.io.to(this.room).emit("seeds:spawned", {
      id: seed.id, seedId: seed.seedId, rarity: seed.rarity, x: seed.x, y: seed.y,
    });
  }

  remove(id, byName = null) {
    if (!this.active.delete(id)) return;
    this.io.to(this.room).emit("seeds:removed", { id, by: byName });
  }

  prune() {
    const now = Date.now();
    for (const [id, seed] of this.active) {
      if (seed.expiresAt <= now) this.remove(id);
    }
  }

  tick() {
    this.prune();
    // Nobody is watching, so nothing drops — the Garden isn't carpeted in
    // seeds by the time the next player arrives.
    if (!this.isOccupied()) return;
    if (this.active.size >= MAX_ACTIVE) return;

    const spot = this.pickSpot();
    if (!spot) return;

    const kind = rollSeed();
    const seed = {
      id: `seed-${nextSeedId++}`,
      seedId: kind.id,
      rarity: kind.rarity,
      x: spot.x,
      y: spot.y,
      expiresAt: Date.now() + SEED_TTL_MS,
    };
    this.active.set(seed.id, seed);
    this.io.to(this.room).emit("seeds:spawned", {
      id: seed.id, seedId: seed.seedId, rarity: seed.rarity, x: seed.x, y: seed.y,
    });
  }

  /**
   * The polygons drops may land in (world px): the admin-drawn zones when there
   * are any for this map, else the built-in polygon. An admin "walk anywhere"
   * (an empty zone list) means the whole map, inset a little from the edges.
   */
  walkable() {
    const saved = this.map && mapZoneStore.peek()?.[this.map.id];
    if (!saved) return { polygons: [this.polygon], bounds: this.bounds };
    if (!saved.zones.length) {
      const { width: w, height: h } = this.map;
      const rect = [[w * 0.05, h * 0.3], [w * 0.95, h * 0.3], [w * 0.95, h * 0.9], [w * 0.05, h * 0.9]];
      return { polygons: [rect], bounds: boundsOf(rect) };
    }
    const polygons = toWorld(saved.zones, this.map.width, this.map.height);
    return { polygons, bounds: boundsOf(polygons.flat()) };
  }

  /** Rejection sampling: inside a walkable polygon and clear of other seeds. */
  pickSpot() {
    // Refresh the admin zones in the background; this tick uses what's known.
    mapZoneStore.loadAll().catch((err) => {
      if (!this.warnedZones) console.error("Seed spawner: using the built-in polygon —", err.message);
      this.warnedZones = true;
    });
    const { polygons, bounds } = this.walkable();
    const { minX, maxX, minY, maxY } = bounds;
    for (let i = 0; i < PLACEMENT_TRIES; i++) {
      const x = Math.round(minX + Math.random() * (maxX - minX));
      const y = Math.round(minY + Math.random() * (maxY - minY));
      if (!polygons.some((poly) => contains(poly, x, y))) continue;
      let crowded = false;
      for (const other of this.active.values()) {
        if (Math.hypot(other.x - x, other.y - y) < MIN_GAP) { crowded = true; break; }
      }
      if (!crowded) return { x, y };
    }
    return null;
  }
}

module.exports = { SeedSpawner, SPAWN_INTERVAL_MS, SEED_TTL_MS };

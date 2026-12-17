const supabase = require("./supabase");

/**
 * The walkable zones admins have drawn, per map (table map_walkable_zones).
 *
 * Read on every map load by every player, so cached in memory. The admin Maps
 * routes call invalidate() after each change; otherwise the cache refreshes
 * itself after TTL_MS, so a hand edit in Supabase shows up within a minute.
 *
 * A map missing from the result has no admin zones: the game falls back to its
 * built-in collision for it.
 */

const TTL_MS = 60_000;

let cached = null; // { [mapId]: { zones, updated_at } }
let cachedAt = 0;
let lastKnown = null; // survives invalidate(), for callers that can't wait
let inflight = null;
let generation = 0; // bumped by invalidate(), so a load already in flight can't cache stale rows

function invalidate() {
  generation++;
  cached = null;
  cachedAt = 0;
  inflight = null;
}

async function loadAll() {
  if (cached && Date.now() - cachedAt < TTL_MS) return cached;
  if (!inflight) {
    const gen = generation;
    const request = supabase
      .from("map_walkable_zones")
      .select("map_id, zones, updated_at")
      .then(({ data, error }) => {
        if (error) throw new Error(`Failed to load map zones — ${error.message}`);
        const result = Object.fromEntries(data.map((r) => [r.map_id, { zones: r.zones || [], updated_at: r.updated_at }]));
        if (gen === generation) {
          cached = result;
          cachedAt = Date.now();
          lastKnown = result;
        }
        return result;
      })
      .finally(() => {
        if (inflight === request) inflight = null;
      });
    inflight = request;
  }
  return inflight;
}

/** The last loaded zones, without waiting (null before the first load). */
function peek() {
  return lastKnown;
}

module.exports = { loadAll, peek, invalidate };

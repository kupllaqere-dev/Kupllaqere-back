const supabase = require("./supabase");

/**
 * Shared machinery for the per-player count tables — seed_inventory and
 * consumables. Each is one row per (player, thing) holding an integer count.
 *
 * Counts move by compare-and-set rather than a plain read-then-write: the
 * update only lands while the row still holds the count that was read, so two
 * pickups arriving together can't both write the same total, and a spend can't
 * be double-counted. A lost race just retries.
 */

const MAX_ATTEMPTS = 3;

/** Postgres unique_violation — someone else inserted the row first. */
const UNIQUE_VIOLATION = "23505";

/**
 * Binds the machinery above to one table.
 * `keyColumn` is the column naming the thing being counted (seed_id, item_id).
 */
function countedInventory({ table, keyColumn }) {
  /** Everything the player owns in this table, as { key: count }. Zeroes omitted. */
  async function list(userId) {
    if (!userId) return {};
    const { data, error } = await supabase
      .from(table)
      .select(`${keyColumn}, count`)
      .eq("user_id", userId)
      .gt("count", 0);
    if (error) throw error;
    const counts = {};
    for (const row of data || []) counts[row[keyColumn]] = row.count;
    return counts;
  }

  /**
   * Moves a player's count for one key by `delta`.
   * Returns the new count, or null when the player has none left to spend.
   * Throws if the write itself failed.
   */
  async function adjust(userId, key, delta) {
    if (!userId) return null;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const { data: row, error } = await supabase
        .from(table)
        .select("count")
        .eq("user_id", userId)
        .eq(keyColumn, key)
        .maybeSingle();
      if (error) throw error;

      if (!row) {
        if (delta <= 0) return null; // nothing to spend
        const { error: insertError } = await supabase
          .from(table)
          .insert({ user_id: userId, [keyColumn]: key, count: delta });
        if (!insertError) return delta;
        // A lost race is the only insert failure worth retrying. Anything else —
        // a missing table, a column that doesn't match — has to surface as
        // itself instead of looking like contention.
        if (insertError.code !== UNIQUE_VIOLATION) throw insertError;
        continue; // another write got there first — re-read and add to it
      }

      const next = row.count + delta;
      if (next < 0) return null;

      const { data: updated, error: updateError } = await supabase
        .from(table)
        .update({ count: next, updated_at: new Date().toISOString() })
        .eq("user_id", userId)
        .eq(keyColumn, key)
        .eq("count", row.count)
        .select("count");
      if (updateError) throw updateError;
      if (updated && updated.length) return next;
    }

    // Losing the compare-and-set MAX_ATTEMPTS times running on a single player's
    // own row shouldn't happen; if it does, it's a fault rather than a refusal,
    // so don't let it read as "you have none left".
    throw new Error(`${table} contention on ${key}`);
  }

  return {
    list,
    adjust,
    grant: (userId, key) => adjust(userId, key, 1),
    spend: (userId, key) => adjust(userId, key, -1),
  };
}

module.exports = { countedInventory };

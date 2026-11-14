const supabase = require("./supabase");
const { getSeed } = require("./seeds");
const { addXp, xpForLevel, xpPercent, MAX_LEVEL } = require("./xp");
const { sendLevelUpMail } = require("./systemMail");

/**
 * The shared Farm.
 *
 * The Farm is a public map with one shelf of pots that everybody sows into. A
 * plot belongs to whoever planted it: only they can harvest it, and anyone
 * else may destroy it — unless it was sown with a Protection Potion.
 *
 * A plot stores what was sown, by whom, and when it ripens. Ripeness is
 * derived from that timestamp every time the farm is read, so crops keep
 * growing while their owner is somewhere else, or logged out entirely, and
 * nothing has to tick in the background. Harvesting is checked against the
 * server clock — a client that thinks a plot is ready early gets told
 * otherwise.
 *
 * Schema: migrations/create_shared_farm.sql.
 */

/** How long a seed takes to become harvestable. Mirrored by GROW_MS on the client. */
const GROW_MS = 60_000;

/** Fertilizer makes a plant grow 50% faster: 1.5x the speed, 2/3 of the time. */
const FERTILIZER_SPEEDUP = 1.5;
const FERTILIZED_GROW_MS = Math.round(GROW_MS / FERTILIZER_SPEEDUP);

/** Consumable ids (lib/consumables.js) that can be mixed into a plot when sowing. */
const FERTILIZER_ID = "fertilizer";
const PROTECTION_ID = "protection_potion";

/**
 * One greenhouse shelf, 10 pots wide and 6 high, numbered row by row from the
 * top-left — must match COLS * ROWS in fv-game/src/game/PlanterSystem.js.
 */
const PLOT_COUNT = 60;

/**
 * The socket.io room everyone standing on the Farm is in — what mapRoom("farm")
 * in server.js produces. Plot changes are broadcast here so every visitor sees
 * the same beds.
 */
const FARM_ROOM = "map:farm";

const PLOT_COLUMNS =
  "plot_index, user_id, seed_id, planted_at, ready_at, fertilized, shielded, owner:profiles(name)";

function isPlotIndex(value) {
  return Number.isInteger(value) && value >= 0 && value < PLOT_COUNT;
}

function plotView(row, now = Date.now()) {
  const readyAt = new Date(row.ready_at).getTime();
  return {
    plotIndex: row.plot_index,
    seedId: row.seed_id,
    plantedAt: new Date(row.planted_at).getTime(),
    readyAt,
    ready: now >= readyAt,
    ownerId: row.user_id,
    ownerName: row.owner?.name || "Someone",
    fertilized: !!row.fertilized,
    shielded: !!row.shielded,
  };
}

/** Everything growing on the Farm, whoever sowed it. */
async function getFarm() {
  const { data, error } = await supabase.from("shared_farm_plots").select(PLOT_COLUMNS);
  if (error) throw error;

  const now = Date.now();
  return {
    growMs: GROW_MS,
    fertilizedGrowMs: FERTILIZED_GROW_MS,
    plotCount: PLOT_COUNT,
    now,
    plots: (data || []).map((row) => plotView(row, now)),
  };
}

/**
 * Sows a seed, with whichever buffs the player is mixing in. Returns the new
 * plot, or null if that plot is already taken — the primary key is what
 * decides, so two players racing for the same plot can't both win it.
 */
async function sowPlot(userId, plotIndex, seedId, { fertilized = false, shielded = false } = {}) {
  const plantedAt = Date.now();
  const readyAt = plantedAt + (fertilized ? FERTILIZED_GROW_MS : GROW_MS);
  const { data, error } = await supabase
    .from("shared_farm_plots")
    .insert({
      plot_index: plotIndex,
      user_id: userId,
      seed_id: seedId,
      planted_at: new Date(plantedAt).toISOString(),
      ready_at: new Date(readyAt).toISOString(),
      fertilized,
      shielded,
    })
    .select(PLOT_COLUMNS)
    .single();

  if (error) {
    if (error.code === "23505") return null; // plot already in use
    throw error;
  }
  return plotView(data);
}

/**
 * Clears one of the player's own plots without paying out — used to undo a
 * sowing that fell through. Never touches anyone else's plant.
 */
async function clearPlot(userId, plotIndex) {
  await supabase
    .from("shared_farm_plots")
    .delete()
    .eq("plot_index", plotIndex)
    .eq("user_id", userId);
}

async function readPlot(plotIndex) {
  const { data, error } = await supabase
    .from("shared_farm_plots")
    .select(PLOT_COLUMNS)
    .eq("plot_index", plotIndex)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Deletes exactly the planting that was read — same owner, same sowing time —
 * so two requests arriving together can't both act on it, and a plot that was
 * cleared and re-sown in between is left alone. Returns whether it went.
 */
async function deleteRow(row) {
  const { data, error } = await supabase
    .from("shared_farm_plots")
    .delete()
    .eq("plot_index", row.plot_index)
    .eq("user_id", row.user_id)
    .eq("planted_at", row.planted_at)
    .select("plot_index");
  if (error) throw error;
  return !!data?.length;
}

/**
 * Takes a ripe plot. Returns { plot, reward } on success, or { error } saying
 * why not: "empty", "not_yours" or "not_ready".
 */
async function reapPlot(userId, plotIndex) {
  const row = await readPlot(plotIndex);
  if (!row) return { error: "empty" };

  const plot = plotView(row);
  if (plot.ownerId !== userId) return { error: "not_yours", plot };
  if (!plot.ready) return { error: "not_ready", plot };
  if (!(await deleteRow(row))) return { error: "empty" };

  const seed = getSeed(plot.seedId);
  return { plot, reward: seed?.reward ?? null };
}

/**
 * Pulls up somebody else's plant. Returns { plot } on success, or { error }
 * saying why not: "empty", "own" (it's the player's own — they harvest it
 * instead) or "shielded" (sown with a Protection Potion).
 */
async function destroyPlot(userId, plotIndex) {
  const row = await readPlot(plotIndex);
  if (!row) return { error: "empty" };

  const plot = plotView(row);
  if (plot.ownerId === userId) return { error: "own", plot };
  if (plot.shielded) return { error: "shielded", plot };
  if (!(await deleteRow(row))) return { error: "empty" };

  return { plot };
}

/**
 * Pays a harvest into the player's profile and returns the balances the client
 * should now show. XP rolls over into levels rather than replacing the level
 * a player already has.
 *
 * Every level crossed on the way also posts its own system mail, so a single
 * harvest big enough to skip two levels pays out both bundles.
 */
async function awardReward(userId, reward) {
  const { data: profile, error } = await supabase
    .from("profiles")
    .select("coins, gems, level, xp")
    .eq("id", userId)
    .single();
  if (error) throw error;

  const update = {};
  if (reward?.type === "coins") {
    update.coins = (profile.coins ?? 0) + reward.amount;
  } else if (reward?.type === "xp") {
    const next = addXp(profile.level, profile.xp, reward.amount);
    update.xp = next.xp;
    update.level = next.level;
  }

  if (Object.keys(update).length === 0) return balances(profile);

  const { data: updated, error: updateError } = await supabase
    .from("profiles")
    .update(update)
    .eq("id", userId)
    .select("coins, gems, level, xp")
    .single();
  if (updateError) throw updateError;

  // The mail is a bonus on top of the harvest — if it fails to write, the
  // player still keeps the XP and the level they just earned.
  const before = profile.level ?? 1;
  const after = updated.level ?? 1;
  for (let level = before + 1; level <= after; level += 1) {
    try {
      await sendLevelUpMail(userId, level);
    } catch (err) {
      console.error(`Failed to send the level ${level} mail:`, err);
    }
  }

  return balances(updated);
}

function balances(profile) {
  const level = profile.level ?? 1;
  const xp = profile.xp ?? 0;
  const needed = xpForLevel(level);
  return {
    coins: profile.coins ?? 0,
    gems: profile.gems ?? 0,
    level,
    xp,
    // XP into the current level and what the next one costs, so the HUD can
    // print "xp / xpForNextLevel" without shipping the curve to the client.
    xpForNextLevel: Number.isFinite(needed) ? needed : null,
    xpPercent: xpPercent(level, xp),
    maxLevel: MAX_LEVEL,
  };
}

module.exports = {
  GROW_MS,
  FERTILIZED_GROW_MS,
  FERTILIZER_ID,
  PROTECTION_ID,
  PLOT_COUNT,
  FARM_ROOM,
  isPlotIndex,
  getFarm,
  sowPlot,
  clearPlot,
  reapPlot,
  destroyPlot,
  awardReward,
  balances,
};

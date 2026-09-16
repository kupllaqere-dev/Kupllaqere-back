const supabase = require("./supabase");
const { getSeed } = require("./seeds");
const { addXp, xpForLevel, xpPercent, MAX_LEVEL } = require("./xp");
const { sendLevelUpMail } = require("./systemMail");

/**
 * Per-player farms.
 *
 * A plot stores what was sown and when. Ripeness is derived from that
 * timestamp every time the farm is read, so crops keep growing while the
 * player is somewhere else, or logged out entirely, and nothing has to tick in
 * the background. Harvesting is the only thing that has to happen while
 * they're here, and it's checked against the server clock — a client that
 * thinks a plot is ready early gets told otherwise.
 *
 * Schema: migrations/create_farms.sql.
 */

/** How long a seed takes to become harvestable. Mirrored by GROW_MS on the client. */
const GROW_MS = 60_000;

/** 5x5 bed — must match COLS * ROWS in fv-game/src/game/PlanterSystem.js. */
const PLOT_COUNT = 25;

const DEFAULT_FARM_NAME = "PLANTER";
const FARM_NAME_MAX = 24;

function isPlotIndex(value) {
  return Number.isInteger(value) && value >= 0 && value < PLOT_COUNT;
}

/** Same trimming the plaque does on the client, so both agree on the name. */
function sanitizeFarmName(name) {
  const collapsed = String(name ?? "").replace(/\s+/g, " ").trim();
  const clean = [...collapsed].slice(0, FARM_NAME_MAX).join("").trim();
  return clean || DEFAULT_FARM_NAME;
}

function plotView(row, now = Date.now()) {
  const plantedAt = new Date(row.planted_at).getTime();
  return {
    plotIndex: row.plot_index,
    seedId: row.seed_id,
    plantedAt,
    readyAt: plantedAt + GROW_MS,
    ready: now - plantedAt >= GROW_MS,
  };
}

/**
 * The player's bed and everything growing in it. Creates the farm row on first
 * visit so a new player has one without a separate setup step.
 */
async function getFarm(userId) {
  const [{ data: farm, error: farmError }, { data: plots, error: plotError }] =
    await Promise.all([
      supabase.from("farms").select("name").eq("user_id", userId).maybeSingle(),
      supabase
        .from("farm_plots")
        .select("plot_index, seed_id, planted_at")
        .eq("user_id", userId),
    ]);
  if (farmError) throw farmError;
  if (plotError) throw plotError;

  if (!farm) {
    const { error } = await supabase
      .from("farms")
      .insert({ user_id: userId, name: DEFAULT_FARM_NAME });
    // A duplicate here just means another tab created it first.
    if (error && error.code !== "23505") throw error;
  }

  const now = Date.now();
  return {
    name: farm?.name || DEFAULT_FARM_NAME,
    growMs: GROW_MS,
    plotCount: PLOT_COUNT,
    now,
    plots: (plots || []).map((row) => plotView(row, now)),
  };
}

async function renameFarm(userId, name) {
  const clean = sanitizeFarmName(name);
  const { error } = await supabase
    .from("farms")
    .upsert({ user_id: userId, name: clean }, { onConflict: "user_id" });
  if (error) throw error;
  return clean;
}

/**
 * Sows a seed. Returns the new plot, or null if that plot is already taken —
 * the primary key is what decides, so two clients racing for the same plot
 * can't both win it.
 */
async function sowPlot(userId, plotIndex, seedId) {
  const plantedAt = new Date();
  const { data, error } = await supabase
    .from("farm_plots")
    .insert({
      user_id: userId,
      plot_index: plotIndex,
      seed_id: seedId,
      planted_at: plantedAt.toISOString(),
    })
    .select("plot_index, seed_id, planted_at")
    .single();

  if (error) {
    if (error.code === "23505") return null; // plot already in use
    throw error;
  }
  return plotView(data);
}

/** Clears a plot without paying out — used to undo a sowing that fell through. */
async function clearPlot(userId, plotIndex) {
  await supabase
    .from("farm_plots")
    .delete()
    .eq("user_id", userId)
    .eq("plot_index", plotIndex);
}

/**
 * Takes a ripe plot. Returns { reward } on success, or a { error } describing
 * why not: "empty" or "not_ready".
 *
 * The delete is conditioned on the same planted_at that was read, so two
 * clicks arriving together can't both collect — the second deletes nothing and
 * is told the plot is empty.
 */
async function reapPlot(userId, plotIndex) {
  const { data: row, error } = await supabase
    .from("farm_plots")
    .select("plot_index, seed_id, planted_at")
    .eq("user_id", userId)
    .eq("plot_index", plotIndex)
    .maybeSingle();
  if (error) throw error;
  if (!row) return { error: "empty" };

  const plot = plotView(row);
  if (!plot.ready) return { error: "not_ready", plot };

  const { data: deleted, error: deleteError } = await supabase
    .from("farm_plots")
    .delete()
    .eq("user_id", userId)
    .eq("plot_index", plotIndex)
    .eq("planted_at", row.planted_at)
    .select("plot_index");
  if (deleteError) throw deleteError;
  if (!deleted || deleted.length === 0) return { error: "empty" };

  const seed = getSeed(plot.seedId);
  return { plot, reward: seed?.reward ?? null };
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
  PLOT_COUNT,
  DEFAULT_FARM_NAME,
  FARM_NAME_MAX,
  isPlotIndex,
  sanitizeFarmName,
  getFarm,
  renameFarm,
  sowPlot,
  clearPlot,
  reapPlot,
  awardReward,
  balances,
};

const supabase = require("./supabase");
const { addXp, xpForLevel, xpPercent, MAX_LEVEL } = require("./xp");
const { sendLevelUpMail } = require("./systemMail");
const { emitToUser } = require("./realtime");

/**
 * Daily quests.
 *
 * ┌─ TUNE HERE ────────────────────────────────────────────────────────────┐
 * │ QUESTS below is the whole catalogue. Add, remove or retune an entry,   │
 * │ restart — nothing else hardcodes a target or an XP value.              │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * Each player sees DAILY_SET_SIZE of these at a time, reshuffled once a day.
 * Which ones is never stored: pickDailyKeys derives the same answer from
 * (userId, questDay) every time it's called, so any number of requests —
 * concurrent, from different devices, on different days — agree without a
 * selection table or a race to write one. Progress rows (quest_progress) are
 * created lazily against whatever that function currently returns.
 *
 * "kind" is what trackQuestEvent is called with from the feature that caused
 * it (a map change, a chat message, a harvest...). Several quests can share a
 * kind — a chat message that arrives while both "send a message" and "send 10
 * messages" are in today's 5 advances both. Schema: migrations/create_quests.sql.
 */
const QUESTS = [
  { key: "visit_garden",      title: "Green Thumb",     label: "Wander the Garden",                      icon: "🌷", kind: "visit_map:garden",    target: 1,  xp: 1000 },
  { key: "visit_plaza",       title: "Town Square",      label: "Stroll through the Plaza",               icon: "⛲", kind: "visit_map:plaza",     target: 1,  xp: 1000 },
  { key: "visit_beach",       title: "Beach Day",        label: "Relax at the Beach",                     icon: "🏖️", kind: "visit_map:beach",     target: 1,  xp: 1000 },
  { key: "visit_pool",        title: "Pool Party",       label: "Take a dip in the Pool",                 icon: "🏊", kind: "visit_map:pool",      target: 1,  xp: 1000 },
  { key: "visit_ruins",       title: "Ancient History",  label: "Explore the Ruins",                      icon: "🏛️", kind: "visit_map:ruins",     target: 1,  xp: 1000 },
  { key: "visit_castle",      title: "Royal Visit",      label: "Visit the Castle",                       icon: "🏰", kind: "visit_map:castle",    target: 1,  xp: 1000 },
  { key: "visit_graveyard",   title: "Night Stroll",     label: "Wander the Graveyard",                   icon: "🪦", kind: "visit_map:graveyard", target: 1,  xp: 1000 },
  { key: "shell_play",        title: "Shell Seeker",     label: "Play the Shell Game",                    icon: "🐚", kind: "shell_play",          target: 1,  xp: 1000 },
  { key: "shell_win",         title: "Nectar Rush",      label: "Fill the nectar bar in the Shell Game",  icon: "✨", kind: "shell_win",           target: 1,  xp: 1000 },
  { key: "chat_hello",        title: "Interaction",      label: "Say hello in chat",                      icon: "💬", kind: "chat_message",        target: 1,  xp: 1000 },
  { key: "chat_chatty",       title: "Chatterbox",       label: "Send 10 chat messages",                  icon: "🗨️", kind: "chat_message",        target: 10, xp: 1000 },
  { key: "farm_harvest",      title: "Harvest Time",     label: "Harvest a crop from your Farm",          icon: "🌾", kind: "farm_harvest",        target: 1,  xp: 1000 },
  { key: "gift_send",         title: "Generous Heart",   label: "Send a gift to a friend",                icon: "🎁", kind: "gift_send",           target: 1,  xp: 1000 },
  { key: "chess_play",        title: "Checkmate",        label: "Finish a game of chess",                 icon: "♟️", kind: "chess_play",          target: 1,  xp: 1000 },
  { key: "guestbook_sticker", title: "Leave Your Mark",  label: "Leave a sticker on someone's guestbook", icon: "🖊️", kind: "guestbook_sticker",   target: 1,  xp: 1000 },
];

const QUEST_MAP = new Map(QUESTS.map((q) => [q.key, q]));
const DAILY_SET_SIZE = 5;

// ── Daily reset ──────────────────────────────────────────────────────────
// "Game time" is the Europe/Paris clock the HUD shows (GameClock.jsx). Quests
// reset at 12:00 that clock, not at UTC midnight, so the day key an instant
// belongs to is the Paris calendar date shifted back 12 hours.
const TZ = "Europe/Paris";
const dayPartsFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hour12: false,
});

function questDayKey(date = new Date()) {
  const parts = Object.fromEntries(dayPartsFmt.formatToParts(date).map((p) => [p.type, p.value]));
  const cursor = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
  // "24" shows up for midnight in some Node ICU builds; either way that's still before noon.
  if (Number(parts.hour) % 24 < 12) cursor.setUTCDate(cursor.getUTCDate() - 1);
  return cursor.toISOString().slice(0, 10);
}

// ── Deterministic daily pick ─────────────────────────────────────────────
function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let t = seed >>> 0;
  return function rng() {
    t = (t + 0x6d2b79f5) | 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** The same 5 catalogue keys every time, for this player on this day. */
function pickDailyKeys(userId, day) {
  const rng = mulberry32(hashSeed(`${userId}:${day}`));
  const keys = QUESTS.map((q) => q.key);
  for (let i = keys.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [keys[i], keys[j]] = [keys[j], keys[i]];
  }
  return keys.slice(0, DAILY_SET_SIZE);
}

async function ensureProgressRow(userId, day, key) {
  const def = QUEST_MAP.get(key);
  const { error } = await supabase.from("quest_progress").upsert(
    { user_id: userId, quest_day: day, quest_key: key, progress: 0, target: def.target, xp_reward: def.xp },
    { onConflict: "user_id,quest_day,quest_key", ignoreDuplicates: true }
  );
  if (error) throw error;
}

/** Today's 5 quests for this player, with progress/completed/claimed/pinned filled in. */
async function getDailyQuests(userId) {
  const day = questDayKey();
  const keys = pickDailyKeys(userId, day);

  await Promise.all(keys.map((key) => ensureProgressRow(userId, day, key)));

  const [{ data: progressRows, error }, { data: pinRows, error: pinError }] = await Promise.all([
    supabase
      .from("quest_progress")
      .select("quest_key, progress, target, xp_reward, completed_at, claimed_at")
      .eq("user_id", userId)
      .eq("quest_day", day)
      .in("quest_key", keys),
    supabase.from("quest_pins").select("quest_key").eq("user_id", userId),
  ]);
  if (error) throw error;
  if (pinError) throw pinError;

  const progressByKey = new Map((progressRows || []).map((r) => [r.quest_key, r]));
  const pinnedKeys = new Set((pinRows || []).map((r) => r.quest_key));

  const quests = keys.map((key) => {
    const def = QUEST_MAP.get(key);
    const row = progressByKey.get(key);
    return {
      key,
      title: def.title,
      label: def.label,
      icon: def.icon,
      progress: row?.progress ?? 0,
      target: row?.target ?? def.target,
      xp: row?.xp_reward ?? def.xp,
      completed: !!row?.completed_at,
      claimed: !!row?.claimed_at,
      pinned: pinnedKeys.has(key),
    };
  });

  // Only pins that point at one of today's 5 are worth reporting — a pin from
  // a day that shuffled away from it just doesn't render, nothing to clean up.
  return { questDay: day, quests, pinnedKeys: keys.filter((k) => pinnedKeys.has(k)) };
}

/**
 * Records that `kind` happened for `userId`, advancing whichever of today's 5
 * quests track it (zero, one, or more). Never throws — quest progress is a
 * side effect of whatever the caller was really doing, and that action must
 * not fail because a tracker did.
 */
async function trackQuestEvent(userId, kind, amount = 1) {
  if (!userId) return;
  try {
    const day = questDayKey();
    const keys = pickDailyKeys(userId, day);
    const matching = keys.filter((key) => QUEST_MAP.get(key).kind === kind);
    if (matching.length === 0) return;

    for (const key of matching) {
      await ensureProgressRow(userId, day, key);

      const { data, error } = await supabase.rpc("increment_quest_progress", {
        p_user_id: userId,
        p_quest_day: day,
        p_quest_key: key,
        p_amount: amount,
      });
      if (error) throw error;
      const result = data?.[0];
      if (!result) continue;

      emitToUser(userId, "quest:progress", {
        questDay: day,
        key,
        progress: result.progress,
        target: result.target,
        completed: result.completed,
      });
    }
  } catch (err) {
    console.error(`Quests: failed to track "${kind}" for ${userId}:`, err);
  }
}

/**
 * Pays a completed quest's XP into the player's profile and marks it claimed.
 * Returns { ok: false, reason } for a quest that isn't in today's 5, isn't
 * complete yet, or was already claimed.
 */
async function claimQuest(userId, questKey) {
  const day = questDayKey();
  const keys = pickDailyKeys(userId, day);
  if (!keys.includes(questKey)) return { ok: false, reason: "not_active" };

  const { data, error } = await supabase.rpc("claim_quest", {
    p_user_id: userId,
    p_quest_day: day,
    p_quest_key: questKey,
  });
  if (error) throw error;
  const result = data?.[0];
  if (!result?.ok) return { ok: false, reason: "not_ready" };

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("coins, gems, level, xp")
    .eq("id", userId)
    .single();
  if (profileError) throw profileError;

  const next = addXp(profile.level, profile.xp, result.xp_reward);
  const { data: updated, error: updateError } = await supabase
    .from("profiles")
    .update({ level: next.level, xp: next.xp })
    .eq("id", userId)
    .select("coins, gems, level, xp")
    .single();
  if (updateError) throw updateError;

  const before = profile.level ?? 1;
  const after = updated.level ?? 1;
  for (let level = before + 1; level <= after; level += 1) {
    try {
      await sendLevelUpMail(userId, level);
    } catch (err) {
      console.error(`Failed to send the level ${level} mail:`, err);
    }
  }

  return { ok: true, xpAwarded: result.xp_reward, balances: balancesOf(updated) };
}

/** Pins or unpins one of today's quests. */
async function setQuestPin(userId, questKey, pinned) {
  const day = questDayKey();
  const keys = pickDailyKeys(userId, day);
  if (!keys.includes(questKey)) return { ok: false, reason: "not_active" };

  if (!pinned) {
    const { error } = await supabase
      .from("quest_pins")
      .delete()
      .eq("user_id", userId)
      .eq("quest_key", questKey);
    if (error) throw error;
    return { ok: true };
  }

  const { error } = await supabase
    .from("quest_pins")
    .upsert({ user_id: userId, quest_key: questKey }, { onConflict: "user_id,quest_key" });
  if (error) throw error;
  return { ok: true };
}

function balancesOf(profile) {
  const level = profile.level ?? 1;
  const xp = profile.xp ?? 0;
  const needed = xpForLevel(level);
  return {
    coins: profile.coins ?? 0,
    gems: profile.gems ?? 0,
    level,
    xp,
    xpForNextLevel: Number.isFinite(needed) ? needed : null,
    xpPercent: xpPercent(level, xp),
    maxLevel: MAX_LEVEL,
  };
}

module.exports = {
  QUESTS,
  DAILY_SET_SIZE,
  questDayKey,
  getDailyQuests,
  trackQuestEvent,
  claimQuest,
  setQuestPin,
};

const supabase = require("./supabase");
const { emitToUser } = require("./realtime");

/**
 * The Mine: AFK nectar mining.
 *
 * A player standing in the Mine presses "Start mining" and from then on the
 * server pays them nectar (the `coins` balance) once a minute for as long as
 * they stay there with the session running. Nothing is driven by the client —
 * it only starts and stops the session — so leaving the tab open is all it
 * takes, and there is nothing to spoof.
 *
 * Mining fatigue keeps it from being free money forever:
 *   - Once a shift has run FATIGUE_ONSET_MS (an hour) of mining, the player
 *     gains a stack every FATIGUE_INTERVAL_MS (5 minutes) they keep going.
 *   - Each stack cuts payouts by FATIGUE_PENALTY (10%), additively.
 *   - Each stack wears off on its own FATIGUE_DURATION_MS (30 minutes) after
 *     it was gained, mining or not. A Miner's Tonic (lib/consumables.js)
 *     clears them all at once.
 *   - A shift only ends after REST_RESET_MS away from mining, so stepping out
 *     of the Mine and back in doesn't restart the hour.
 *
 * Live sessions are held in memory; the part that has to survive leaving the
 * Mine or logging out lives in profiles.mining_state
 * (migrations/add_mining.sql).
 */

const MINE_MAP = "mine";

const MINUTE = 60 * 1000;

/** How often a mining session pays, and how much at full strength. */
const PAYOUT_INTERVAL_MS = 1 * MINUTE;
const BASE_PAYOUT = 20;

const FATIGUE_ONSET_MS    = 60 * MINUTE;
const FATIGUE_INTERVAL_MS = 5 * MINUTE;
const FATIGUE_DURATION_MS = 30 * MINUTE;
const FATIGUE_PENALTY     = 0.1;

/** Time away from mining after which the next session starts a fresh shift. */
const REST_RESET_MS = 30 * MINUTE;

/** How often live sessions are advanced. Finer than a payout so stacks land on time. */
const TICK_MS = 5 * 1000;

/** userId -> { socketId, state, lastTickAt, nextPayoutAt, earned, busy } */
const sessions = new Map();

// ── State ─────────────────────────────────────────────────────────────────

/** Shift mining time at which the (n+1)th stack of this shift is gained. */
const stackThreshold = (n) => FATIGUE_ONSET_MS + n * FATIGUE_INTERVAL_MS;

/** Share of BASE_PAYOUT a player with `stacks` live stacks receives, 0..1. */
function yieldFor(stacks) {
  return Math.max(0, 1 - stacks * FATIGUE_PENALTY);
}

/**
 * Cleans a stored mining_state: drops stacks that have worn off and, if the
 * player has rested long enough, starts a fresh shift.
 */
function normalize(raw, now) {
  const src = raw && typeof raw === "object" ? raw : {};
  const state = {
    shiftMs:      Math.max(0, Number(src.shiftMs) || 0),
    stacksEarned: Math.max(0, Math.trunc(Number(src.stacksEarned) || 0)),
    stacks:       Array.isArray(src.stacks) ? src.stacks.map(Number).filter(Number.isFinite) : [],
    lastMinedAt:  Number(src.lastMinedAt) || 0,
  };
  pruneStacks(state, now);
  if (state.lastMinedAt && now - state.lastMinedAt >= REST_RESET_MS) {
    state.shiftMs = 0;
    state.stacksEarned = 0;
  }
  return state;
}

/** Removes worn-off stacks. Returns true if any went. */
function pruneStacks(state, now) {
  const before = state.stacks.length;
  state.stacks = state.stacks.filter((expiresAt) => expiresAt > now).sort((a, b) => a - b);
  return state.stacks.length !== before;
}

async function loadState(userId, now) {
  const { data, error } = await supabase
    .from("profiles")
    .select("mining_state")
    .eq("id", userId)
    .single();
  if (error) throw error;
  return normalize(data?.mining_state, now);
}

async function saveState(userId, state) {
  const { error } = await supabase
    .from("profiles")
    .update({ mining_state: state })
    .eq("id", userId);
  if (error) throw error;
}

/**
 * What the client shows. Times are sent as "ms from now" rather than as
 * timestamps so the countdowns don't depend on the player's clock matching
 * the server's.
 */
function view(state, session, now) {
  const mining = !!session;
  const stacks = state.stacks.length;
  return {
    mining,
    stacks,
    stackExpiresInMs: state.stacks.map((t) => Math.max(0, t - now)),
    yieldPct: Math.round(yieldFor(stacks) * 100),
    penaltyPct: Math.round(FATIGUE_PENALTY * 100),
    shiftMs: state.shiftMs,
    // How much more mining until the next stack lands (counts down only
    // while mining).
    nextStackInMs: Math.max(0, stackThreshold(state.stacksEarned) - state.shiftMs),
    fatigueOnsetMs: FATIGUE_ONSET_MS,
    nextPayoutInMs: mining ? Math.max(0, session.nextPayoutAt - now) : null,
    payoutIntervalMs: PAYOUT_INTERVAL_MS,
    basePayout: BASE_PAYOUT,
    nextPayout: Math.round(BASE_PAYOUT * yieldFor(stacks)),
    sessionEarned: mining ? session.earned : 0,
  };
}

function emitState(userId, state, session, now = Date.now()) {
  emitToUser(userId, "mine:state", view(state, session, now));
}

// ── Sessions ──────────────────────────────────────────────────────────────

/**
 * Brings a live session's shift clock up to `now`, granting any stacks whose
 * threshold was crossed on the way. Returns true if the stacks changed.
 */
function advance(session, now) {
  const { state } = session;
  const dt = Math.max(0, now - session.lastTickAt);
  session.lastTickAt = now;
  state.shiftMs += dt;
  state.lastMinedAt = now;

  let changed = pruneStacks(state, now);
  while (state.shiftMs >= stackThreshold(state.stacksEarned)) {
    // Date the stack from the moment the threshold was actually crossed, so a
    // late tick doesn't hand out a longer-lasting stack.
    const gainedAt = now - (state.shiftMs - stackThreshold(state.stacksEarned));
    state.stacksEarned += 1;
    if (gainedAt + FATIGUE_DURATION_MS > now) {
      state.stacks.push(gainedAt + FATIGUE_DURATION_MS);
      changed = true;
    }
  }
  if (changed) state.stacks.sort((a, b) => a - b);
  return changed;
}

/** The player's fatigue and session, as the client should show it right now. */
async function getState(userId) {
  const now = Date.now();
  const session = sessions.get(userId);
  if (session) return view(session.state, session, now);
  return view(await loadState(userId, now), null, now);
}

/** Pushes the player's current mining state to them. */
async function sendState(userId) {
  if (!userId) return;
  try {
    emitToUser(userId, "mine:state", await getState(userId));
  } catch (err) {
    console.error("Failed to send mining state:", err);
  }
}

/**
 * Starts mining for a player standing in the Mine. A second start while
 * already mining just re-sends the state (moving it to the new socket).
 */
async function start(userId, socketId) {
  const now = Date.now();
  const existing = sessions.get(userId);
  if (existing) {
    existing.socketId = socketId;
    emitState(userId, existing.state, existing, now);
    return;
  }

  const state = await loadState(userId, now);
  // Lost a race with another start while the state was loading.
  if (sessions.has(userId)) return;

  state.lastMinedAt = now;
  const session = {
    socketId,
    state,
    lastTickAt: now,
    nextPayoutAt: now + PAYOUT_INTERVAL_MS,
    earned: 0,
    busy: false,
  };
  sessions.set(userId, session);
  await saveState(userId, state).catch((err) => console.error("Failed to save mining state:", err));
  emitState(userId, state, session, now);
}

/**
 * Ends a player's session (they pressed stop, left the Mine, or
 * disconnected). With `socketId`, only a session that socket started is
 * stopped — so a stale socket closing can't end a fresh session.
 */
async function stop(userId, socketId = null) {
  const session = sessions.get(userId);
  if (!session) return;
  if (socketId && session.socketId !== socketId) return;
  sessions.delete(userId);

  const now = Date.now();
  advance(session, now);
  try {
    await saveState(userId, session.state);
  } catch (err) {
    console.error("Failed to save mining state:", err);
  }
  emitState(userId, session.state, null, now);
}

/** True if the player has a mining session running. */
const isMining = (userId) => sessions.has(userId);

/**
 * Wipes every fatigue stack — what a Miner's Tonic does. The shift clock is
 * left as it is. Returns the new view, or null if there was nothing to clear
 * (so the caller can refuse to spend the potion).
 */
async function clearFatigue(userId) {
  const now = Date.now();
  const session = sessions.get(userId);
  const state = session ? session.state : await loadState(userId, now);
  pruneStacks(state, now);
  if (state.stacks.length === 0) return null;

  state.stacks = [];
  await saveState(userId, state);
  const next = view(state, session || null, now);
  emitToUser(userId, "mine:state", next);
  return next;
}

/** True if the player has any fatigue stacks left — checked before a potion is spent. */
async function hasFatigue(userId) {
  const now = Date.now();
  const session = sessions.get(userId);
  const state = session ? session.state : await loadState(userId, now);
  pruneStacks(state, now);
  return state.stacks.length > 0;
}

// ── Ticker ────────────────────────────────────────────────────────────────

async function payout(userId, session, now) {
  const amount = Math.round(BASE_PAYOUT * yieldFor(session.state.stacks.length));
  session.nextPayoutAt += PAYOUT_INTERVAL_MS;
  // A tick that ran very late (the process stalled) pays once, not in a burst.
  if (session.nextPayoutAt <= now) session.nextPayoutAt = now + PAYOUT_INTERVAL_MS;

  let coins;
  if (amount > 0) {
    const { data, error } = await supabase.rpc("mine_payout", {
      p_user_id: userId,
      p_amount: amount,
    });
    if (error) throw error;
    coins = data;
    session.earned += amount;
  }
  await saveState(userId, session.state);

  emitToUser(userId, "mine:payout", { amount, ...(coins != null ? { coins } : {}) });
  emitState(userId, session.state, sessions.get(userId) === session ? session : null);
}

function tick() {
  const now = Date.now();
  for (const [userId, session] of sessions) {
    if (session.busy) continue;
    const changed = advance(session, now);

    if (now >= session.nextPayoutAt) {
      session.busy = true;
      payout(userId, session, now)
        .catch((err) => console.error("Mining payout failed:", err))
        .finally(() => { session.busy = false; });
    } else if (changed) {
      // The payout path saves and emits on its own; otherwise a stack landing
      // or wearing off still needs persisting and showing.
      saveState(userId, session.state).catch((err) => console.error("Failed to save mining state:", err));
      emitState(userId, session.state, session, now);
    }
  }
}

let timer = null;
function startTicker() {
  if (!timer) timer = setInterval(tick, TICK_MS);
  return timer;
}

module.exports = {
  MINE_MAP,
  BASE_PAYOUT,
  PAYOUT_INTERVAL_MS,
  FATIGUE_ONSET_MS,
  FATIGUE_INTERVAL_MS,
  FATIGUE_DURATION_MS,
  FATIGUE_PENALTY,
  REST_RESET_MS,
  // exported for tests / tuning
  normalize,
  advance,
  yieldFor,
  getState,
  sendState,
  start,
  stop,
  isMining,
  clearFatigue,
  hasFatigue,
  startTicker,
};

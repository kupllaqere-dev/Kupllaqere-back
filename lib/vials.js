/**
 * Nectar and Lis vials: unlike XP (lib/xp.js), these fill from *spending*
 * currency rather than earning it. Every coin spent fills the Nectar vial;
 * every Lis (gem) spent fills the Lis vial. Filling one grants a trophy
 * consumable (lib/consumables.js) and rolls over into an emptied vial that
 * costs more to fill next time.
 *
 * Only the first tier's cost was specified (10,000 coins / 20 Lis), so the
 * curve past that is a simple tunable multiplier rather than a hand-tuned
 * table like XP_TO_REACH — there's no design intent yet for exactly how it
 * should grow long-term.
 */

const BASE_COST = {
  nectar: 10000,
  lis: 20,
};

/** Each vial after the first costs this much more than the one before it. */
const GROWTH_RATE = 1.25;

function assertKind(kind) {
  if (kind !== "nectar" && kind !== "lis") {
    throw new Error(`Unknown vial kind: ${kind}`);
  }
}

/** Coins/Lis needed to fill the next vial, given how many are already banked. */
function costForVial(kind, vialsCompleted) {
  assertKind(kind);
  const n = Math.max(0, Math.trunc(Number(vialsCompleted) || 0));
  return Math.round(BASE_COST[kind] * GROWTH_RATE ** n);
}

/**
 * Adds spent currency to a vial's progress and rolls it over as many times
 * as the amount allows (a single large purchase can complete more than one).
 */
function addSpend(kind, progress, vialsCompleted, amount) {
  assertKind(kind);
  let vials = Math.max(0, Math.trunc(Number(vialsCompleted) || 0));
  let next = Math.max(0, Math.trunc(Number(progress) || 0)) + Math.max(0, Math.trunc(Number(amount) || 0));

  let gained = 0;
  let needed = costForVial(kind, vials);
  while (next >= needed) {
    next -= needed;
    vials += 1;
    gained += 1;
    needed = costForVial(kind, vials);
  }

  return { progress: next, vialsCompleted: vials, gained };
}

/** How full the HUD's vial should be, 0-100. */
function pct(kind, progress, vialsCompleted) {
  const needed = costForVial(kind, vialsCompleted);
  const earned = Math.max(0, Number(progress) || 0);
  return Math.min(100, (earned / needed) * 100);
}

const CURRENCY_TO_KIND = { coins: "nectar", gems: "lis" };

/**
 * The choke point every spend route calls after its deduction succeeds.
 * Reads the player's current vial progress, applies the spend, persists the
 * result, and — if a vial (or more than one) was just completed — grants
 * that many trophy consumables.
 *
 * Returns null for a non-positive amount (nothing to record).
 */
async function recordSpend(supabase, grantConsumable, userId, currency, amount) {
  const spent = Math.trunc(Number(amount) || 0);
  if (!userId || spent <= 0) return null;

  const kind = CURRENCY_TO_KIND[currency];
  if (!kind) return null;

  const progressCol = `${kind}_progress`;
  const vialsCol = `${kind}_vials`;

  const { data: profile, error: readError } = await supabase
    .from("profiles")
    .select(`${progressCol}, ${vialsCol}`)
    .eq("id", userId)
    .single();
  if (readError) throw readError;

  const { progress, vialsCompleted, gained } = addSpend(
    kind,
    profile[progressCol],
    profile[vialsCol],
    spent
  );

  const { error: writeError } = await supabase
    .from("profiles")
    .update({ [progressCol]: progress, [vialsCol]: vialsCompleted })
    .eq("id", userId);
  if (writeError) throw writeError;

  let owned;
  if (gained > 0) {
    const itemId = `${kind}_vial`;
    for (let i = 0; i < gained; i += 1) {
      owned = await grantConsumable(userId, itemId);
    }
  }

  return {
    kind,
    pct: pct(kind, progress, vialsCompleted),
    progress,
    needed: costForVial(kind, vialsCompleted),
    vials: vialsCompleted,
    gained,
    ...(owned !== undefined ? { owned } : {}),
  };
}

module.exports = {
  BASE_COST,
  GROWTH_RATE,
  costForVial,
  addSpend,
  pct,
  recordSpend,
};

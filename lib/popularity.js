const supabase = require("./supabase");

/**
 * Popularity — what other players doing things to your profile is worth.
 *
 * ┌─ TUNE HERE ────────────────────────────────────────────────────────────┐
 * │ POPULARITY below is the whole balance sheet. Change a number, restart, │
 * │ done — nothing else in the codebase hardcodes a points value or a cap. │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * Every award writes a row to popularity_events and moves profiles.popularity
 * by the same amount. The ledger is what makes the caps enforceable, and what
 * lets `revoke` take back exactly what an award gave even if the points table
 * changed in between. Schema: migrations/popularity.sql.
 */

/**
 * points           — what the event pays the recipient.
 * perActorPerDay   — how many times ONE person can pay you this in a day.
 * perDay           — how many times a day you can receive it from anyone.
 *
 * Both caps are optional and both are checked when present. A day is a UTC
 * calendar day, so the whole game rolls over at the same instant rather than
 * per-player at some local midnight.
 *
 * The per-actor caps on the once-only events are belt-and-braces: a profile
 * like is already unique per (liker, liked) in the database and a friendship is
 * one row per pair, but the caps stop unlike/relike and request/cancel/request
 * from farming the counter.
 */
const POPULARITY = {
  // Someone opens your profile.
  profile_view:       { points: 1, perActorPerDay: 1 },
  // Someone likes your profile. Taken back with `revoke` when they unlike.
  profile_like:       { points: 2, perActorPerDay: 1 },
  // Someone signs your guestbook.
  guestbook_message:  { points: 3, perActorPerDay: 1 },
  // Someone likes one of your guestbook posts. NOT BUILT YET — see
  // awardGuestbookLike below. No per-actor cap: one person liking five
  // different posts of yours is five legitimate awards, so the post-like table
  // should carry the UNIQUE (liker, post) that stops a repeat on one post.
  guestbook_like:     { points: 2 },
  // Someone sends you a gift. NOT BUILT YET — see awardGiftReceived below.
  gift_received:      { points: 5, perDay: 10 },
  // Someone asks to be your friend.
  friend_request:     { points: 2, perActorPerDay: 1 },
  // Someone accepts the request you sent them.
  friend_accept:      { points: 1, perActorPerDay: 1 },
};

/** Midnight UTC today, as the ISO string the cap queries compare against. */
function startOfDay() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
}

async function countToday({ userId, kind, actorId, byActor }) {
  let query = supabase
    .from("popularity_events")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("kind", kind)
    .gte("created_at", startOfDay());

  if (byActor) {
    // An anonymous source has no id to group by, so every null-actor event of
    // this kind shares one bucket. That is the point: it stops logged-out page
    // hits farming the counter.
    query = actorId ? query.eq("actor_id", actorId) : query.is("actor_id", null);
  }

  const { count, error } = await query;
  if (error) throw error;
  return count || 0;
}

/** The current total, for callers that want to report it without awarding. */
async function getPopularity(userId) {
  const { data } = await supabase.from("profiles").select("popularity").eq("id", userId).maybeSingle();
  return data?.popularity ?? 0;
}

/**
 * Pays `kind` into `userId`'s popularity, unless a cap says otherwise.
 *
 * Never throws: popularity is a garnish on whatever the caller was really
 * doing, and a friend request must not fail because the ledger did. Resolves
 * to { awarded, points, popularity, reason }, where `reason` says why an award
 * was skipped — "self", "capped", "unknown_kind" or "error".
 */
async function award(userId, kind, { actorId = null } = {}) {
  const rule = POPULARITY[kind];
  if (!rule) {
    console.error(`Popularity: no rule for "${kind}".`);
    return { awarded: false, points: 0, popularity: 0, reason: "unknown_kind" };
  }
  // Nothing you do to your own profile counts.
  if (!userId || (actorId && String(actorId) === String(userId))) {
    return { awarded: false, points: 0, popularity: 0, reason: "self" };
  }

  try {
    if (rule.perDay != null && (await countToday({ userId, kind })) >= rule.perDay) {
      return { awarded: false, points: 0, popularity: await getPopularity(userId), reason: "capped" };
    }
    if (rule.perActorPerDay != null &&
        (await countToday({ userId, kind, actorId, byActor: true })) >= rule.perActorPerDay) {
      return { awarded: false, points: 0, popularity: await getPopularity(userId), reason: "capped" };
    }

    // The receipt goes in first. If the counter update then fails, the ledger
    // shows an award that wasn't paid, which costs the player that one event —
    // the reverse order would let a retry pay for it twice.
    const { error: insertError } = await supabase
      .from("popularity_events")
      .insert({ user_id: userId, actor_id: actorId, kind, points: rule.points });
    if (insertError) throw insertError;

    const { data: popularity, error } = await supabase.rpc("apply_popularity", {
      p_user_id: userId,
      p_delta: rule.points,
    });
    if (error) throw error;

    return { awarded: true, points: rule.points, popularity: popularity ?? 0, reason: null };
  } catch (err) {
    console.error(`Popularity: failed to award "${kind}" to ${userId}:`, err);
    return { awarded: false, points: 0, popularity: await getPopularity(userId).catch(() => 0), reason: "error" };
  }
}

/**
 * Takes back the most recent `kind` this actor gave this user — an unlike, say.
 *
 * Subtracts what the ledger says was paid rather than what the points table
 * currently says, so retuning POPULARITY can't leave a profile owing points it
 * never received. Does nothing when there is no matching award to undo.
 */
async function revoke(userId, kind, { actorId = null } = {}) {
  try {
    let query = supabase
      .from("popularity_events")
      .select("id, points")
      .eq("user_id", userId)
      .eq("kind", kind)
      .order("created_at", { ascending: false })
      .limit(1);
    query = actorId ? query.eq("actor_id", actorId) : query.is("actor_id", null);

    const { data: rows, error } = await query;
    if (error) throw error;
    const event = rows?.[0];
    if (!event) return { revoked: false, popularity: await getPopularity(userId) };

    // Delete first, filtered on the id: whichever of two racing revokes removes
    // the row is the one that subtracts, so a double-click can't refund twice.
    const { data: deleted, error: deleteError } = await supabase
      .from("popularity_events")
      .delete()
      .eq("id", event.id)
      .select("id");
    if (deleteError) throw deleteError;
    if (!deleted || deleted.length === 0) {
      return { revoked: false, popularity: await getPopularity(userId) };
    }

    const { data: popularity, error: rpcError } = await supabase.rpc("apply_popularity", {
      p_user_id: userId,
      p_delta: -event.points,
    });
    if (rpcError) throw rpcError;

    return { revoked: true, popularity: popularity ?? 0 };
  } catch (err) {
    console.error(`Popularity: failed to revoke "${kind}" from ${userId}:`, err);
    return { revoked: false, popularity: await getPopularity(userId).catch(() => 0) };
  }
}

/* ── Named helpers, one per event ────────────────────────────
   Call sites read as what happened rather than as a string key, and the two
   features that don't exist yet have their hook sitting here ready. */

const awardProfileView      = (ownerId, viewerId)    => award(ownerId, "profile_view", { actorId: viewerId });
const awardProfileLike      = (ownerId, likerId)     => award(ownerId, "profile_like", { actorId: likerId });
const revokeProfileLike     = (ownerId, likerId)     => revoke(ownerId, "profile_like", { actorId: likerId });
const awardGuestbookMessage = (ownerId, authorId)    => award(ownerId, "guestbook_message", { actorId: authorId });
const awardFriendRequest    = (targetId, senderId)   => award(targetId, "friend_request", { actorId: senderId });
const awardFriendAccept     = (senderId, accepterId) => award(senderId, "friend_accept", { actorId: accepterId });

/** NOT WIRED: guestbook post likes don't exist yet. Call this from the route that adds one. */
const awardGuestbookLike    = (ownerId, likerId)     => award(ownerId, "guestbook_like", { actorId: likerId });

/** NOT WIRED: gifting doesn't exist yet. Call this from the route that delivers a gift. */
const awardGiftReceived     = (ownerId, senderId)    => award(ownerId, "gift_received", { actorId: senderId });

module.exports = {
  POPULARITY,
  award,
  revoke,
  getPopularity,
  awardProfileView,
  awardProfileLike,
  revokeProfileLike,
  awardGuestbookMessage,
  awardGuestbookLike,
  awardGiftReceived,
  awardFriendRequest,
  awardFriendAccept,
};

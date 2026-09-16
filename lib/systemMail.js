const supabase = require("./supabase");
const { emitToUser } = require("./realtime");

/**
 * Mail the game sends a player.
 *
 * Unlike player-to-player mail this is one message, not a thread, and it can
 * carry a reward bundle the player has to claim. Claiming is what pays the
 * reward out — the mail row is the receipt, so a rewarded mail can't be
 * deleted until it has been claimed and nothing is silently thrown away.
 *
 * Schema: migrations/system_mail.sql.
 */

/** Currencies a reward bundle is allowed to pay out, mapped to their column. */
const REWARD_COLUMNS = {
  coins: "coins", // "Nectar" in the UI
  gems: "gems",   // "Lis" in the UI
};

/**
 * What reaching `level` pays out.
 *
 * Hand-set placeholder: every level currently gives the same 1,000 Nectar.
 * When the real reward table exists, switch on `level` here — everything
 * downstream already handles a bundle of any length.
 */
function levelUpRewards(level) { // eslint-disable-line no-unused-vars
  return [{ type: "coins", amount: 1000 }];
}

/** Drops anything that isn't a payable currency amount. */
function normalizeRewards(rewards) {
  const list = Array.isArray(rewards) ? rewards : [];
  return list
    .filter((r) => r && REWARD_COLUMNS[r.type] && Number(r.amount) > 0)
    .map((r) => ({ type: r.type, amount: Math.trunc(Number(r.amount)) }));
}

/** The shape the client reads. `claimed` is derived so the UI never sees a timestamp it doesn't use. */
function mailView(row) {
  return {
    id: row.id,
    kind: row.kind || "system",
    sender: row.sender || "System",
    subject: row.subject,
    body: row.body || "",
    rewards: normalizeRewards(row.rewards),
    read: !!row.read,
    claimed: !!row.claimed_at,
    createdAt: row.created_at,
  };
}

const SELECT = "id, kind, sender, subject, body, rewards, read, claimed_at, created_at";

async function listSystemMail(userId) {
  const { data, error } = await supabase
    .from("system_mail")
    .select(SELECT)
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data || []).map(mailView);
}

async function countUnread(userId) {
  const { count, error } = await supabase
    .from("system_mail")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("read", false);
  if (error) throw error;
  return count || 0;
}

/** Writes one system mail and pushes it at the player if they're online. */
async function sendSystemMail(userId, { kind = "system", sender = "System", subject, body = "", rewards = [] }) {
  const { data, error } = await supabase
    .from("system_mail")
    .insert({
      user_id: userId,
      kind,
      sender,
      subject,
      body,
      rewards: normalizeRewards(rewards),
    })
    .select(SELECT)
    .single();
  if (error) throw error;

  const mail = mailView(data);
  emitToUser(userId, "systemMail:new", mail);
  return mail;
}

/** The mail that goes out alongside the level-up banner. */
async function sendLevelUpMail(userId, level) {
  return sendSystemMail(userId, {
    kind: "level_up",
    subject: "Level Up",
    body: `Congratulations! You have reached level ${level}.`,
    rewards: levelUpRewards(level),
  });
}

async function markRead(userId, mailId) {
  const { data, error } = await supabase
    .from("system_mail")
    .update({ read: true })
    .eq("id", mailId)
    .eq("user_id", userId)
    .select(SELECT)
    .maybeSingle();
  if (error) throw error;
  return data ? mailView(data) : null;
}

/**
 * Pays a mail's rewards into the player's profile.
 *
 * The claim flag is flipped first, filtered on `claimed_at IS NULL`: whichever
 * of two racing requests wins that update is the one that pays out, and the
 * loser sees no row and gets "already_claimed" instead of a second payout.
 */
async function claimSystemMail(userId, mailId) {
  const { data: rows, error } = await supabase
    .from("system_mail")
    .update({ claimed_at: new Date().toISOString(), read: true })
    .eq("id", mailId)
    .eq("user_id", userId)
    .is("claimed_at", null)
    .select(SELECT);
  if (error) throw error;

  if (!rows || rows.length === 0) {
    // Either the mail isn't theirs, doesn't exist, or was already claimed.
    const { data: existing } = await supabase
      .from("system_mail")
      .select(SELECT)
      .eq("id", mailId)
      .eq("user_id", userId)
      .maybeSingle();
    return { error: existing ? "already_claimed" : "not_found" };
  }

  const mail = mailView(rows[0]);

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("coins, gems")
    .eq("id", userId)
    .single();
  if (profileError) throw profileError;

  const update = {};
  for (const reward of mail.rewards) {
    const column = REWARD_COLUMNS[reward.type];
    update[column] = (update[column] ?? profile[column] ?? 0) + reward.amount;
  }

  let balances = { coins: profile.coins ?? 0, gems: profile.gems ?? 0 };
  if (Object.keys(update).length > 0) {
    const { data: updated, error: updateError } = await supabase
      .from("profiles")
      .update(update)
      .eq("id", userId)
      .select("coins, gems")
      .single();
    if (updateError) throw updateError;
    balances = { coins: updated.coins ?? 0, gems: updated.gems ?? 0 };
  }

  return { mail, balances };
}

/** Refuses while a reward is still sitting unclaimed in the mail. */
async function deleteSystemMail(userId, mailId) {
  const { data: row, error } = await supabase
    .from("system_mail")
    .select(SELECT)
    .eq("id", mailId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!row) return { error: "not_found" };

  const mail = mailView(row);
  if (mail.rewards.length > 0 && !mail.claimed) return { error: "unclaimed" };

  const { error: deleteError } = await supabase
    .from("system_mail")
    .delete()
    .eq("id", mailId)
    .eq("user_id", userId);
  if (deleteError) throw deleteError;
  return { ok: true };
}

module.exports = {
  levelUpRewards,
  listSystemMail,
  countUnread,
  sendSystemMail,
  sendLevelUpMail,
  markRead,
  claimSystemMail,
  deleteSystemMail,
};

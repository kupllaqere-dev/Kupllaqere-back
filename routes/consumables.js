const express = require("express");
const auth = require("../middleware/auth");
const supabase = require("../lib/supabase");
const { CATALOGUE, find, listConsumables, grantConsumable, spendConsumable } = require("../lib/consumables");
const vials = require("../lib/vials");
const mining = require("../lib/mining");

const router = express.Router();

// ── GET /api/consumables ──────────────────────────────────
// The catalogue plus what the caller owns, as { itemId: count }.
router.get("/", auth, async (req, res) => {
  try {
    const owned = await listConsumables(req.userId);
    res.json({ catalogue: CATALOGUE, owned });
  } catch (err) {
    console.error("Failed to load consumables:", err);
    res.status(500).json({ message: "Failed to load your items." });
  }
});

// ── POST /api/consumables/purchase ────────────────────────
// Buys one of `id` with Lis. The RPC holds the profile row so the balance
// check and the grant are one step (migrations/create_consumables.sql).
router.post("/purchase", auth, async (req, res) => {
  try {
    const item = find(req.body?.id);
    if (!item) return res.status(400).json({ message: "No such item." });

    const { data, error } = await supabase.rpc("purchase_consumable", {
      p_user_id: req.userId,
      p_item_id: item.id,
      p_cost:    item.cost,
    });
    if (error) throw error;

    if (!data?.ok) {
      if (data?.reason === "not_found") {
        return res.status(404).json({ message: "User not found." });
      }
      return res.status(400).json({
        message: `Not enough Lis. Need ${item.cost}, have ${data?.gems ?? 0}.`,
      });
    }

    // Recorded before the re-read below so `owned` already reflects a trophy
    // grant, if spending this item's cost just filled a vial.
    const lis = await vials.recordSpend(supabase, grantConsumable, req.userId, "gems", item.cost);
    const owned = await listConsumables(req.userId);
    res.json({ success: true, gems: data.gems, owned, ...(lis ? { vial: { lis } } : {}) });
  } catch (err) {
    console.error("Consumable purchase error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// ── POST /api/consumables/use ─────────────────────────────
// Spends one of `id` for an item whose effect is applied on the server.
// (The Name Change is spent by PATCH /api/auth/name instead, and the farm
// buffs at sowing time.) Resolves to { success, owned, ...effect }.
const USE_EFFECTS = {
  // Clears every Mining Fatigue stack (lib/mining.js). Refused while there
  // are none, so the potion is never wasted.
  miner_tonic: {
    check: async (userId) =>
      (await mining.hasFatigue(userId)) ? null : "You don't have any Mining Fatigue to clear.",
    apply: async (userId) => {
      const state = await mining.clearFatigue(userId);
      return state ? { mining: state } : null;
    },
  },
};

router.post("/use", auth, async (req, res) => {
  try {
    const item = find(req.body?.id);
    const effect = item && USE_EFFECTS[item.id];
    if (!effect) return res.status(400).json({ message: "That item can't be used like this." });

    const refusal = await effect.check(req.userId);
    if (refusal) return res.status(400).json({ message: refusal });

    const remaining = await spendConsumable(req.userId, item.id);
    if (remaining === null) {
      return res.status(400).json({ message: `You don't have a ${item.name}.` });
    }

    let result;
    try {
      result = await effect.apply(req.userId);
    } catch (err) {
      await grantConsumable(req.userId, item.id).catch(() => {});
      throw err;
    }
    // Lost a race (the last stack wore off in between) — give the potion back.
    if (!result) {
      await grantConsumable(req.userId, item.id).catch(() => {});
      return res.status(400).json({ message: refusal || "There was nothing to clear." });
    }

    const owned = await listConsumables(req.userId);
    res.json({ success: true, owned, ...result });
  } catch (err) {
    console.error("Consumable use error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

module.exports = router;

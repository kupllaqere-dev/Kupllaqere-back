const express = require("express");
const auth = require("../middleware/auth");
const supabase = require("../lib/supabase");
const { CATALOGUE, find, listConsumables, grantConsumable } = require("../lib/consumables");
const vials = require("../lib/vials");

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

module.exports = router;

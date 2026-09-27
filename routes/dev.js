const express = require("express");
const auth = require("../middleware/auth");
const supabase = require("../lib/supabase");
const vials = require("../lib/vials");
const { grantConsumable } = require("../lib/consumables");

const router = express.Router();

// Testing helpers behind the HUD's DEV buttons — grant currency, or spend it
// through the same path a real purchase would (lib/vials.js), so the Nectar/
// Lis vial curve can be exercised without buying anything for real. Refuses
// outside development so it can't be reached in production even if someone
// finds the URL.
router.use((req, res, next) => {
  if (process.env.NODE_ENV === "production") {
    return res.status(404).json({ message: "Not found." });
  }
  next();
});

const VALID_CURRENCIES = ["coins", "gems"];

// ── POST /api/dev/grant ────────────────────────────────────
// { currency: "coins"|"gems", amount } -> tops up the balance, no vial effect.
router.post("/grant", auth, async (req, res) => {
  try {
    const { currency, amount } = req.body || {};
    const grant = Math.trunc(Number(amount));
    if (!VALID_CURRENCIES.includes(currency) || !(grant > 0)) {
      return res.status(400).json({ message: "currency and a positive amount are required." });
    }

    const { data: profile, error: pErr } = await supabase
      .from("profiles")
      .select("coins, gems")
      .eq("id", req.userId)
      .single();
    if (pErr || !profile) return res.status(404).json({ message: "User not found." });

    const { data: updated, error: uErr } = await supabase
      .from("profiles")
      .update({ [currency]: (profile[currency] ?? 0) + grant })
      .eq("id", req.userId)
      .select("coins, gems")
      .single();
    if (uErr) throw uErr;

    res.json({ success: true, coins: updated.coins, gems: updated.gems });
  } catch (err) {
    console.error("Dev grant error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// ── POST /api/dev/spend ─────────────────────────────────────
// { currency: "coins"|"gems", amount } -> deducts the balance and records the
// spend against the matching vial (coins -> nectar, gems -> lis), same as a
// real store/gift/consumable purchase would.
router.post("/spend", auth, async (req, res) => {
  try {
    const { currency, amount } = req.body || {};
    const spend = Math.trunc(Number(amount));
    if (!VALID_CURRENCIES.includes(currency) || !(spend > 0)) {
      return res.status(400).json({ message: "currency and a positive amount are required." });
    }

    const { data: profile, error: pErr } = await supabase
      .from("profiles")
      .select("coins, gems")
      .eq("id", req.userId)
      .single();
    if (pErr || !profile) return res.status(404).json({ message: "User not found." });
    if ((profile[currency] ?? 0) < spend) {
      return res.status(400).json({ message: `Not enough ${currency}. Have ${profile[currency] ?? 0}.` });
    }

    const { data: updated, error: uErr } = await supabase
      .from("profiles")
      .update({ [currency]: profile[currency] - spend })
      .eq("id", req.userId)
      .select("coins, gems")
      .single();
    if (uErr) throw uErr;

    const kind = currency === "coins" ? "nectar" : "lis";
    const result = await vials.recordSpend(supabase, grantConsumable, req.userId, currency, spend);

    res.json({
      success: true,
      coins: updated.coins,
      gems: updated.gems,
      ...(result ? { vial: { [kind]: result } } : {}),
    });
  } catch (err) {
    console.error("Dev spend error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

module.exports = router;

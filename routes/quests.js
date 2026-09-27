const express = require("express");
const auth = require("../middleware/auth");
const { getDailyQuests, claimQuest, setQuestPin } = require("../lib/quests");

const router = express.Router();

// GET /api/quests — today's 5 quests, with progress/completed/claimed/pinned.
router.get("/", auth, async (req, res) => {
  try {
    const data = await getDailyQuests(req.userId);
    res.json(data);
  } catch (err) {
    console.error("Failed to load quests:", err);
    res.status(500).json({ message: "Failed to load quests." });
  }
});

// POST /api/quests/claim — bank a completed quest's XP. Body: { questKey }
router.post("/claim", auth, async (req, res) => {
  const { questKey } = req.body || {};
  if (!questKey) return res.status(400).json({ message: "questKey is required." });

  try {
    const result = await claimQuest(req.userId, questKey);
    if (!result.ok) {
      const message =
        result.reason === "not_active"
          ? "That quest isn't active today."
          : "That quest isn't ready to claim.";
      return res.status(400).json({ message });
    }
    res.json({ success: true, xpAwarded: result.xpAwarded, ...result.balances });
  } catch (err) {
    console.error("Failed to claim quest:", err);
    res.status(500).json({ message: "Failed to claim that quest." });
  }
});

// POST /api/quests/pin — pin/unpin one of today's quests to the HUD. Body: { questKey, pinned }
router.post("/pin", auth, async (req, res) => {
  const { questKey, pinned } = req.body || {};
  if (!questKey) return res.status(400).json({ message: "questKey is required." });

  try {
    const result = await setQuestPin(req.userId, questKey, !!pinned);
    if (!result.ok) {
      const message =
        result.reason === "not_active" ? "That quest isn't active today." : "Could not update that pin.";
      return res.status(400).json({ message });
    }
    res.json({ success: true });
  } catch (err) {
    console.error("Failed to update quest pin:", err);
    res.status(500).json({ message: "Failed to update that pin." });
  }
});

module.exports = router;

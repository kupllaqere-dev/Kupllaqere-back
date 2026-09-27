const express = require("express");
const auth = require("../middleware/auth");
const { isSeedId } = require("../lib/seeds");
const { spendSeed } = require("../lib/seedInventory");
const {
  getFarm,
  renameFarm,
  sowPlot,
  clearPlot,
  reapPlot,
  awardReward,
  isPlotIndex,
} = require("../lib/farm");
const { trackQuestEvent } = require("../lib/quests");

const router = express.Router();

// GET /api/farm — the player's bed, its plots, and how far along each one is.
router.get("/", auth, async (req, res) => {
  try {
    const farm = await getFarm(req.userId);
    res.json(farm);
  } catch (err) {
    console.error("Failed to load farm:", err);
    res.status(500).json({ message: "Failed to load your farm." });
  }
});

// POST /api/farm/plant — sow one seed from the bag. Body: { plotIndex, seedId }
router.post("/plant", auth, async (req, res) => {
  const { plotIndex, seedId } = req.body || {};
  if (!isPlotIndex(plotIndex)) return res.status(400).json({ message: "No such plot." });
  if (!isSeedId(seedId)) return res.status(400).json({ message: "Unknown seed." });

  try {
    // Claim the plot first: its primary key settles who got there without a
    // race, and an occupied plot must not cost anyone a seed.
    const plot = await sowPlot(req.userId, plotIndex, seedId);
    if (!plot) return res.status(409).json({ message: "Something is already growing there." });

    const count = await spendSeed(req.userId, seedId);
    if (count === null) {
      // Bag was empty after all — give the plot back rather than sowing on credit.
      await clearPlot(req.userId, plotIndex);
      return res.status(409).json({ message: "You have none of that seed." });
    }

    res.json({ plot, seedId, count });
  } catch (err) {
    console.error("Failed to plant seed:", err);
    // Don't leave a plot occupied by a sowing that never completed.
    await clearPlot(req.userId, plotIndex).catch(() => {});
    res.status(500).json({ message: "Failed to plant that seed." });
  }
});

// POST /api/farm/harvest — take a ripe plot and bank what it paid. Body: { plotIndex }
router.post("/harvest", auth, async (req, res) => {
  const { plotIndex } = req.body || {};
  if (!isPlotIndex(plotIndex)) return res.status(400).json({ message: "No such plot." });

  try {
    const { error, plot, reward } = await reapPlot(req.userId, plotIndex);
    if (error === "empty") return res.status(409).json({ message: "That plot is empty." });
    if (error === "not_ready") {
      return res.status(409).json({ message: "That plant isn't ready yet.", readyAt: plot.readyAt });
    }

    const balances = await awardReward(req.userId, reward);
    void trackQuestEvent(req.userId, "farm_harvest");
    res.json({ plotIndex, seedId: plot.seedId, reward, ...balances });
  } catch (err) {
    console.error("Failed to harvest plot:", err);
    res.status(500).json({ message: "Failed to harvest that plot." });
  }
});

// POST /api/farm/name — rename the plaque on the bed. Body: { name }
router.post("/name", auth, async (req, res) => {
  try {
    const name = await renameFarm(req.userId, req.body?.name);
    res.json({ name });
  } catch (err) {
    console.error("Failed to rename farm:", err);
    res.status(500).json({ message: "Failed to rename your planter." });
  }
});

module.exports = router;

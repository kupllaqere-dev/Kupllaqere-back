const express = require("express");
const auth = require("../middleware/auth");
const supabase = require("../lib/supabase");
const { isSeedId } = require("../lib/seeds");
const { spendSeed, grantSeed } = require("../lib/seedInventory");
const { spendConsumable, grantConsumable, listConsumables } = require("../lib/consumables");
const { emitToRoom, emitToUser } = require("../lib/realtime");
const {
  getFarm,
  sowPlot,
  clearPlot,
  reapPlot,
  destroyPlot,
  awardReward,
  isPlotIndex,
  FERTILIZER_ID,
  PROTECTION_ID,
  FARM_ROOM,
} = require("../lib/farm");
const { trackQuestEvent } = require("../lib/quests");

const router = express.Router();

// GET /api/farm — every plot on the shared Farm, whose it is, and how far along.
router.get("/", auth, async (req, res) => {
  try {
    const farm = await getFarm();
    res.json(farm);
  } catch (err) {
    console.error("Failed to load farm:", err);
    res.status(500).json({ message: "Failed to load the farm." });
  }
});

// POST /api/farm/plant — sow one seed from the bag, optionally mixing in
// Fertilizer and/or a Protection Potion.
// Body: { plotIndex, seedId, fertilize?, protect? }
router.post("/plant", auth, async (req, res) => {
  const { plotIndex, seedId } = req.body || {};
  const fertilized = req.body?.fertilize === true;
  const shielded = req.body?.protect === true;
  if (!isPlotIndex(plotIndex)) return res.status(400).json({ message: "No such plot." });
  if (!isSeedId(seedId)) return res.status(400).json({ message: "Unknown seed." });

  // What has been taken from the player so far, so a sowing that falls through
  // part-way can hand every bit of it back.
  const spent = [];
  const refund = () =>
    Promise.all(
      spent.map((s) => (s.kind === "seed" ? grantSeed(req.userId, s.id) : grantConsumable(req.userId, s.id))),
    ).catch((err) => console.error("Failed to refund a sowing:", err));

  try {
    // Claim the plot first: its primary key settles who got there without a
    // race, and an occupied plot must not cost anyone anything.
    const plot = await sowPlot(req.userId, plotIndex, seedId, { fertilized, shielded });
    if (!plot) return res.status(409).json({ message: "Something is already growing there." });

    const costs = [
      { kind: "seed", id: seedId, spend: spendSeed, missing: "You have none of that seed." },
      fertilized && { kind: "item", id: FERTILIZER_ID, spend: spendConsumable, missing: "You have no Fertilizer." },
      shielded && { kind: "item", id: PROTECTION_ID, spend: spendConsumable, missing: "You have no Protection Potion." },
    ].filter(Boolean);

    let count = null;
    for (const cost of costs) {
      const left = await cost.spend(req.userId, cost.id);
      if (left === null) {
        // Bag was empty after all — give the plot back rather than sowing on credit.
        await clearPlot(req.userId, plotIndex);
        await refund();
        return res.status(409).json({ message: cost.missing });
      }
      spent.push(cost);
      if (cost.kind === "seed") count = left;
    }

    emitToRoom(FARM_ROOM, "farm:plot", plot);
    const owned = fertilized || shielded ? await listConsumables(req.userId) : undefined;
    res.json({ plot, seedId, count, owned });
  } catch (err) {
    console.error("Failed to plant seed:", err);
    // Don't leave a plot occupied by a sowing that never completed.
    await clearPlot(req.userId, plotIndex).catch(() => {});
    await refund();
    res.status(500).json({ message: "Failed to plant that seed." });
  }
});

// POST /api/farm/harvest — take one of your own ripe plots and bank what it
// paid. Body: { plotIndex }
router.post("/harvest", auth, async (req, res) => {
  const { plotIndex } = req.body || {};
  if (!isPlotIndex(plotIndex)) return res.status(400).json({ message: "No such plot." });

  try {
    const { error, plot, reward } = await reapPlot(req.userId, plotIndex);
    if (error === "empty") return res.status(409).json({ message: "That plot is empty." });
    if (error === "not_yours") return res.status(403).json({ message: "That isn't your plant." });
    if (error === "not_ready") {
      return res.status(409).json({ message: "That plant isn't ready yet.", readyAt: plot.readyAt });
    }

    emitToRoom(FARM_ROOM, "farm:cleared", { plotIndex, reason: "harvested" });
    const balances = await awardReward(req.userId, reward);
    void trackQuestEvent(req.userId, "farm_harvest");
    res.json({ plotIndex, seedId: plot.seedId, reward, ...balances });
  } catch (err) {
    console.error("Failed to harvest plot:", err);
    res.status(500).json({ message: "Failed to harvest that plot." });
  }
});

// POST /api/farm/destroy — pull up somebody else's unprotected plant.
// Body: { plotIndex }
router.post("/destroy", auth, async (req, res) => {
  const { plotIndex } = req.body || {};
  if (!isPlotIndex(plotIndex)) return res.status(400).json({ message: "No such plot." });

  try {
    const { error, plot } = await destroyPlot(req.userId, plotIndex);
    if (error === "empty") return res.status(409).json({ message: "That plot is already empty." });
    if (error === "own") return res.status(403).json({ message: "You can't destroy your own plant." });
    if (error === "shielded") {
      return res.status(403).json({ message: "That plant is protected." });
    }

    const { data: me } = await supabase.from("profiles").select("name").eq("id", req.userId).maybeSingle();
    const by = me?.name || "Someone";

    emitToRoom(FARM_ROOM, "farm:cleared", { plotIndex, reason: "destroyed", by });
    // The owner hears about it wherever they are, not just on the Farm.
    emitToUser(plot.ownerId, "farm:destroyed", { plotIndex, seedId: plot.seedId, by });
    res.json({ plotIndex, seedId: plot.seedId });
  } catch (err) {
    console.error("Failed to destroy plot:", err);
    res.status(500).json({ message: "Failed to destroy that plant." });
  }
});

module.exports = router;

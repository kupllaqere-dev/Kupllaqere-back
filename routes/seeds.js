const express = require("express");
const auth = require("../middleware/auth");
const { SEEDS } = require("../lib/seeds");
const { listSeeds } = require("../lib/seedInventory");

const router = express.Router();

// GET /api/seeds — the catalogue plus what the caller owns.
router.get("/", auth, async (req, res) => {
  try {
    const seeds = await listSeeds(req.userId);
    res.json({ catalogue: SEEDS, seeds });
  } catch (err) {
    console.error("Failed to load seed inventory:", err);
    res.status(500).json({ message: "Failed to load seeds." });
  }
});

module.exports = router;

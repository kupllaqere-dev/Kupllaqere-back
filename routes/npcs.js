const express = require("express");
const rateLimit = require("express-rate-limit");
const auth = require("../middleware/auth");
const npcRoster = require("../lib/npcRoster");

/**
 * NPCs and what they say.
 *
 *   GET /api/npcs                    every active NPC (Phaser spawns the ones on its map).
 *                                    Public: it's world content, like the map art, and must
 *                                    load even before a stale session token is refreshed.
 *   GET /api/npcs/:npcId/dialogue    talk to one: { npc, text } — a random line of its own
 *                                    (player must be on the NPC's map)
 */
const router = express.Router();

const talkLimiter = rateLimit({
  windowMs: 10_000,
  limit: 40,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.userId), // always set: limiter runs after auth
  message: { message: "Slow down a little." },
});

router.get("/", async (req, res) => {
  try {
    res.json({ npcs: await npcRoster.listNpcs() });
  } catch (err) {
    console.error("Failed to list NPCs:", err);
    res.status(500).json({ message: "Failed to load NPCs." });
  }
});

router.get("/:npcId/dialogue", auth, talkLimiter, async (req, res) => {
  try {
    const result = await npcRoster.openNpcDialogue(req.userId, req.params.npcId);
    if (!result.ok) return res.status(result.status || 400).json({ message: result.message });
    res.json({ npc: result.npc, text: result.text });
  } catch (err) {
    console.error("Failed to open NPC dialogue:", err);
    res.status(500).json({ message: "Couldn't start that conversation." });
  }
});

module.exports = router;

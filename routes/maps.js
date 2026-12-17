const express = require("express");
const mapZoneStore = require("../lib/mapZoneStore");

/**
 * Map world content.
 *
 *   GET /api/maps/walkable   { maps: { [mapId]: [[[x, y], ...], ...] } } — the walkable
 *                            polygons drawn in the admin Maps page, as fractions of
 *                            the map's width/height. A map that isn't listed uses the
 *                            game's built-in collision.
 *                            Public: it's world content, like the map art, and Phaser
 *                            loads it before a session token could be refreshed.
 */
const router = express.Router();

router.get("/walkable", async (req, res) => {
  try {
    const all = await mapZoneStore.loadAll();
    const maps = Object.fromEntries(Object.entries(all).map(([id, row]) => [id, row.zones]));
    // Fetched on every map load so admin edits show up on the next teleport.
    res.set("Cache-Control", "no-store");
    res.json({ maps });
  } catch (err) {
    console.error("Failed to list walkable zones:", err);
    res.status(500).json({ message: "Failed to load map zones." });
  }
});

module.exports = router;

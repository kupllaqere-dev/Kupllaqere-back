const express = require("express");
const requireAdmin = require("../middleware/admin");
const supabase = require("../lib/supabase");
const { MAPS, isMapId } = require("../lib/maps");
const { normalizeZones } = require("../lib/walkableZones");
const mapZoneStore = require("../lib/mapZoneStore");

/**
 * Admin map manager (mounted at /api/admin/maps).
 *
 *   GET    /                    every map (artwork, world size, built-in colliders file)
 *                               + the walkable zones saved for each: { maps, zones }
 *   PUT    /:mapId/walkable     { zones } — replace that map's walkable polygons
 *                               (fractions of width/height; [] = walk anywhere)
 *   DELETE /:mapId/walkable     forget the saved zones: the map goes back to the
 *                               game's built-in collision
 *
 * Every write clears the zone cache, so players get the change the next time
 * they load that map.
 */
const router = express.Router();
router.use(requireAdmin);

const must = ({ data, error }) => {
  if (error) throw error;
  return data;
};

const MIGRATION_HINT = "Has migrations/create_map_walkable_zones.sql been run?";

router.get("/", async (req, res) => {
  try {
    mapZoneStore.invalidate(); // the editor always sees the database as it is
    res.json({ maps: MAPS, zones: await mapZoneStore.loadAll() });
  } catch (err) {
    console.error("Admin: failed to load map zones:", err);
    res.status(500).json({ message: `Failed to load map zones. ${MIGRATION_HINT}` });
  }
});

router.put("/:mapId/walkable", async (req, res) => {
  const { mapId } = req.params;
  if (!isMapId(mapId)) return res.status(404).json({ message: "Unknown map." });
  const norm = normalizeZones(req.body?.zones);
  if (!norm.ok) return res.status(400).json({ message: norm.errors.join("\n"), errors: norm.errors });

  try {
    const row = must(
      await supabase
        .from("map_walkable_zones")
        .upsert({ map_id: mapId, zones: norm.value, updated_by: req.userId }, { onConflict: "map_id" })
        .select("map_id, zones, updated_at")
        .single()
    );
    mapZoneStore.invalidate();
    console.log(`Admin ${req.userId} saved ${norm.value.length} walkable zone(s) for ${mapId}`);
    res.json({ zones: row.zones, updated_at: row.updated_at });
  } catch (err) {
    console.error("Admin: failed to save map zones:", err);
    res.status(500).json({ message: `Failed to save the zones. ${MIGRATION_HINT}` });
  }
});

router.delete("/:mapId/walkable", async (req, res) => {
  const { mapId } = req.params;
  if (!isMapId(mapId)) return res.status(404).json({ message: "Unknown map." });
  try {
    must(await supabase.from("map_walkable_zones").delete().eq("map_id", mapId));
    mapZoneStore.invalidate();
    console.log(`Admin ${req.userId} reset the walkable zones of ${mapId}`);
    res.json({ success: true });
  } catch (err) {
    console.error("Admin: failed to reset map zones:", err);
    res.status(500).json({ message: "Failed to reset the zones." });
  }
});

module.exports = router;

const express = require("express");
const requireAdmin = require("../middleware/admin");
const supabase = require("../lib/supabase");
const { uploadFile, deleteFiles } = require("../lib/storage");
const { MAPS } = require("../lib/maps");
const { upload, checkImage, toWebp, storagePathOf: pathIn } = require("../lib/adminImages");
const { normalizeNpc, ID_RE } = require("../lib/npcs");
const npcRoster = require("../lib/npcRoster");

/**
 * Admin NPC editor (mounted at /api/admin/npcs).
 *
 *   GET    /             every NPC + the maps (artwork, world size) to place them on
 *   PUT    /:id          create or update an NPC (name, map, position, size, idle lines...)
 *   POST   /:id/image/:slot   upload a PNG/WebP (field "image"), stored as WebP.
 *                             slot "world":    how the NPC looks standing on the map
 *                             slot "portrait": the picture behind the dialogue box
 *   DELETE /:id/image/:slot   clear that slot (world -> default avatar,
 *                             portrait -> dialogue reuses the world picture)
 *   DELETE /:id          remove the NPC
 *
 * Every write clears the server's content cache, so the game picks the change
 * up on the next request.
 */
const router = express.Router();
router.use(requireAdmin);

const must = ({ data, error }) => {
  if (error) throw error;
  return data;
};

/** Which npcs column each image slot is stored in. */
const SLOTS = { world: "image_url", portrait: "portrait_url" };

const storagePathOf = (url) => pathIn(url, "npcs");

router.get("/", async (req, res) => {
  try {
    const npcs = must(await supabase.from("npcs").select("*").order("name"));
    res.json({ npcs, maps: MAPS });
  } catch (err) {
    console.error("Admin: failed to load NPCs:", err);
    res.status(500).json({ message: "Failed to load NPCs. Has migrations/create_npcs.sql been run?" });
  }
});

router.put("/:id", async (req, res) => {
  try {
    const norm = normalizeNpc(req.body, { idFromPath: req.params.id });
    if (!norm.ok) return res.status(400).json({ message: norm.errors.join("\n"), errors: norm.errors });
    const saved = must(await supabase.from("npcs").upsert(norm.value, { onConflict: "id" }).select("*").single());
    npcRoster.invalidate();
    console.log(`Admin ${req.userId} saved NPC ${saved.id}`);
    res.json({ npc: saved });
  } catch (err) {
    console.error("Admin: failed to save NPC:", err);
    res.status(500).json({ message: "Failed to save the NPC." });
  }
});

router.post("/:id/image/:slot", upload.single("image"), async (req, res) => {
  const id = String(req.params.id);
  const column = SLOTS[req.params.slot];
  if (!column) return res.status(400).json({ message: "Unknown image slot." });
  if (!ID_RE.test(id)) return res.status(400).json({ message: "Save the NPC first." });
  const badFile = checkImage(req.file);
  if (badFile) return res.status(400).json({ message: badFile });

  try {
    const existing = must(await supabase.from("npcs").select(`id, ${column}`).eq("id", id).maybeSingle());
    if (!existing) return res.status(404).json({ message: "Save the NPC first, then add its images." });

    // Trim empty transparent margins (for the world picture that puts the feet
    // exactly on its spot), cap the size, and keep transparency.
    const webp = await toWebp(req.file.buffer, { trim: true, maxSide: 1200 });

    const url = await uploadFile(`npcs/${id}-${req.params.slot}-${Date.now()}.webp`, webp, "image/webp");
    const npc = must(await supabase.from("npcs").update({ [column]: url }).eq("id", id).select("*").single());

    const oldPath = storagePathOf(existing[column]);
    if (oldPath) await deleteFiles([oldPath]);

    npcRoster.invalidate();
    console.log(`Admin ${req.userId} uploaded the ${req.params.slot} image for NPC ${id}`);
    res.json({ npc });
  } catch (err) {
    console.error("Admin: failed to upload NPC image:", err);
    res.status(500).json({ message: err.message?.includes(column) ? "Run migrations/create_npcs.sql first." : "Failed to process that image." });
  }
});

router.delete("/:id/image/:slot", async (req, res) => {
  const column = SLOTS[req.params.slot];
  if (!column) return res.status(400).json({ message: "Unknown image slot." });
  try {
    const existing = must(await supabase.from("npcs").select(column).eq("id", String(req.params.id)).maybeSingle());
    if (!existing) return res.status(404).json({ message: "NPC not found." });
    const npc = must(await supabase.from("npcs").update({ [column]: null }).eq("id", String(req.params.id)).select("*").single());
    const oldPath = storagePathOf(existing[column]);
    if (oldPath) await deleteFiles([oldPath]);
    npcRoster.invalidate();
    res.json({ npc });
  } catch (err) {
    console.error("Admin: failed to remove NPC image:", err);
    res.status(500).json({ message: "Failed to remove the image." });
  }
});

router.delete("/:id", async (req, res) => {
  try {
    const existing = must(await supabase.from("npcs").select("*").eq("id", String(req.params.id)).maybeSingle());
    if (!existing) return res.status(404).json({ message: "NPC not found." });
    must(await supabase.from("npcs").delete().eq("id", String(req.params.id)));
    const oldPaths = Object.values(SLOTS).map((col) => storagePathOf(existing[col])).filter(Boolean);
    if (oldPaths.length) await deleteFiles(oldPaths);
    npcRoster.invalidate();
    console.log(`Admin ${req.userId} deleted NPC ${req.params.id}`);
    res.json({ success: true });
  } catch (err) {
    console.error("Admin: failed to delete NPC:", err);
    res.status(500).json({ message: "Failed to delete the NPC." });
  }
});

module.exports = router;

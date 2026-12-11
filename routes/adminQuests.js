const express = require("express");
const requireAdmin = require("../middleware/admin");
const supabase = require("../lib/supabase");
const { uploadFile, deleteFiles } = require("../lib/storage");
const { upload, checkImage, toWebp, storagePathOf: pathIn } = require("../lib/adminImages");
const { normalizeQuest, findPrerequisiteCycle, UUID_RE } = require("../lib/quests");
const { KINDS, listImages, carryImages, imageAt, imagePatch } = require("../lib/questImages");

/**
 * Admin quest editor (mounted at /api/admin/quests).
 *
 *   GET    /                 every quest (with its prerequisites) + the NPCs to pick from
 *   POST   /                 create a quest
 *   PUT    /:id              update a quest
 *   DELETE /:id              remove a quest (and its pictures)
 *   POST   /:id/image/:target/:kind   upload a PNG/WebP (field "image"), stored as WebP,
 *                                      for one conversation of the quest:
 *                                        target "start" / "end"  the starting / ending NPC
 *                                        target <task id>        an objective's or chain step's NPC
 *                                        kind "portrait"  picture behind the chat box
 *                                        kind "chatbox"   artwork for the chat box itself
 *                                      (see lib/questImages.js)
 *   DELETE /:id/image/:target/:kind   clear that picture
 *
 * Schema: migrations/create_quests.sql. The game doesn't read quests yet.
 */
const router = express.Router();
router.use(requireAdmin);

const must = ({ data, error }) => {
  if (error) throw error;
  return data;
};

const storagePathOf = (url) => pathIn(url, "quests");

/** Deletes the stored files behind these picture URLs (best effort). */
async function deleteImageFiles(urls) {
  const paths = urls.map(storagePathOf).filter(Boolean);
  if (paths.length) await deleteFiles(paths);
}

const MISSING_TABLE = "Failed to load quests. Has migrations/create_quests.sql been run?";

function withPrereqs(quest, edges) {
  return { ...quest, prerequisites: edges.filter((e) => e.quest_id === quest.id).map((e) => e.required_quest_id) };
}

/** Checks the NPCs and required quests a quest points at exist, and that no loop forms. */
async function checkReferences(questId, value, prerequisites) {
  const npcIds = [...new Set([value.start_npc_id, value.end_npc_id, ...value.objectives.flatMap((o) => (o.kind === "chain" ? o.steps : [o]).map((t) => t.npc_id))].filter(Boolean))];
  if (npcIds.length) {
    const found = must(await supabase.from("npcs").select("id").in("id", npcIds));
    if (found.length !== npcIds.length) return "One of the chosen NPCs doesn't exist anymore.";
  }
  if (prerequisites.length) {
    if (questId && prerequisites.includes(questId)) return "A quest can't require itself.";
    const found = must(await supabase.from("quests").select("id, title").in("id", prerequisites));
    if (found.length !== prerequisites.length) return "One of the required quests doesn't exist anymore.";
    if (questId) {
      const edges = must(await supabase.from("quest_prerequisites").select("quest_id, required_quest_id"));
      const loop = findPrerequisiteCycle(questId, prerequisites, edges);
      if (loop) {
        const title = found.find((q) => q.id === loop)?.title || "A required quest";
        return `"${title}" already needs this quest (directly or through others), so it can't also be required by it.`;
      }
    }
  }
  return null;
}

/** Makes the quest's required quests exactly `prerequisites`. */
async function savePrerequisites(questId, prerequisites) {
  if (prerequisites.length) {
    must(
      await supabase
        .from("quest_prerequisites")
        .upsert(prerequisites.map((required_quest_id) => ({ quest_id: questId, required_quest_id })), {
          onConflict: "quest_id,required_quest_id",
          ignoreDuplicates: true,
        })
    );
  }
  let stale = supabase.from("quest_prerequisites").delete().eq("quest_id", questId);
  if (prerequisites.length) stale = stale.not("required_quest_id", "in", `(${prerequisites.join(",")})`);
  must(await stale);
}

router.get("/", async (req, res) => {
  try {
    const [quests, edges, npcs] = await Promise.all([
      supabase.from("quests").select("*").order("created_at").then(must),
      supabase.from("quest_prerequisites").select("quest_id, required_quest_id").then(must),
      supabase.from("npcs").select("id, name, title, image_url, portrait_url, is_active").order("name").then(must),
    ]);
    res.json({ quests: quests.map((q) => withPrereqs(q, edges)), npcs });
  } catch (err) {
    console.error("Admin: failed to load quests:", err);
    res.status(500).json({ message: MISSING_TABLE });
  }
});

async function saveQuest(req, res, questId) {
  const norm = normalizeQuest(req.body);
  if (!norm.ok) return res.status(400).json({ message: norm.errors.join("\n"), errors: norm.errors });
  const problem = await checkReferences(questId, norm.value, norm.prerequisites);
  if (problem) return res.status(400).json({ message: problem });

  let quest;
  if (questId) {
    const old = must(await supabase.from("quests").select("*").eq("id", questId).maybeSingle());
    if (!old) return res.status(404).json({ message: "That quest doesn't exist anymore." });
    // Pictures stay with their conversations; ones whose NPC is gone are dropped.
    const value = carryImages(old, norm.value);
    quest = must(await supabase.from("quests").update(value).eq("id", questId).select("*").single());
    const kept = new Set(listImages(quest).map((i) => i.url));
    await deleteImageFiles(listImages(old).map((i) => i.url).filter((url) => !kept.has(url)));
  } else {
    quest = must(await supabase.from("quests").insert(carryImages(null, norm.value)).select("*").single());
  }
  await savePrerequisites(quest.id, norm.prerequisites);
  console.log(`Admin ${req.userId} ${questId ? "saved" : "created"} quest ${quest.id} (${quest.title})`);
  res.json({ quest: { ...quest, prerequisites: norm.prerequisites } });
}

router.post("/", async (req, res) => {
  try {
    await saveQuest(req, res, null);
  } catch (err) {
    console.error("Admin: failed to create quest:", err);
    res.status(500).json({ message: "Failed to create the quest." });
  }
});

router.put("/:id", async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ message: "Quest not found." });
  try {
    await saveQuest(req, res, req.params.id);
  } catch (err) {
    console.error("Admin: failed to save quest:", err);
    res.status(500).json({ message: "Failed to save the quest." });
  }
});

router.delete("/:id", async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ message: "Quest not found." });
  try {
    const existing = must(await supabase.from("quests").select("*").eq("id", req.params.id).maybeSingle());
    if (!existing) return res.status(404).json({ message: "Quest not found." });
    must(await supabase.from("quests").delete().eq("id", req.params.id));
    await deleteImageFiles(listImages(existing).map((i) => i.url));
    console.log(`Admin ${req.userId} deleted quest ${req.params.id} (${existing.title})`);
    res.json({ success: true });
  } catch (err) {
    console.error("Admin: failed to delete quest:", err);
    res.status(500).json({ message: "Failed to delete the quest." });
  }
});

const TARGET_RE = /^[A-Za-z0-9_-]{1,40}$/;

router.post("/:id/image/:target/:kind", upload.single("image"), async (req, res) => {
  const { id, target, kind } = req.params;
  if (!KINDS[kind] || !TARGET_RE.test(target)) return res.status(400).json({ message: "Unknown picture slot." });
  if (!UUID_RE.test(id)) return res.status(400).json({ message: "Save the quest first." });
  const badFile = checkImage(req.file);
  if (badFile) return res.status(400).json({ message: badFile });

  try {
    const existing = must(await supabase.from("quests").select("*").eq("id", id).maybeSingle());
    if (!existing) return res.status(404).json({ message: "Save the quest first, then add its pictures." });
    const before = imageAt(existing, target, kind);
    if (before === undefined) return res.status(400).json({ message: "Pick an NPC for that conversation and save, then add its pictures." });

    const webp = await toWebp(req.file.buffer, KINDS[kind]);
    const url = await uploadFile(`quests/${id}-${target}-${kind}-${Date.now()}.webp`, webp, "image/webp");
    const quest = must(await supabase.from("quests").update(imagePatch(existing, target, kind, url)).eq("id", id).select("*").single());
    if (before) await deleteImageFiles([before]);
    res.json({ quest });
  } catch (err) {
    console.error("Admin: failed to upload quest image:", err);
    res.status(500).json({ message: "Failed to process that image." });
  }
});

router.delete("/:id/image/:target/:kind", async (req, res) => {
  const { id, target, kind } = req.params;
  if (!KINDS[kind] || !TARGET_RE.test(target)) return res.status(400).json({ message: "Unknown picture slot." });
  if (!UUID_RE.test(id)) return res.status(404).json({ message: "Quest not found." });
  try {
    const existing = must(await supabase.from("quests").select("*").eq("id", id).maybeSingle());
    if (!existing) return res.status(404).json({ message: "Quest not found." });
    const before = imageAt(existing, target, kind);
    if (!before) return res.json({ quest: existing });
    const quest = must(await supabase.from("quests").update(imagePatch(existing, target, kind, null)).eq("id", id).select("*").single());
    await deleteImageFiles([before]);
    res.json({ quest });
  } catch (err) {
    console.error("Admin: failed to remove quest image:", err);
    res.status(500).json({ message: "Failed to remove the image." });
  }
});

module.exports = router;

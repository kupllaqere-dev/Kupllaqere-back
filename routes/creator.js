const express = require("express");
const multer = require("multer");
const sharp = require("sharp");
const crypto = require("crypto");
const { v4: uuidv4 } = require("uuid");
const requireCreator = require("../middleware/creator");
const supabase = require("../lib/supabase");
const storage = require("../lib/submissionStorage");
const { decode } = require("../lib/texturePacker");
const {
  CANVAS, VIEWS, VIEW_PARTS, DEFAULT_VIEW, viewHasPart,
  parseFileName, validateItemParts, partFileToken, itemTypesPayload, MAX_NAME_LENGTH,
} = require("../lib/itemParts");
const { serializeSubmission, groupSubmissions } = require("../lib/submissions");
const { enqueueAtlas, wake: wakeAtlasWorker } = require("../workers/atlasWorker");

const router = express.Router();
router.use(requireCreator);

const MAX_ITEMS_PER_SUBMIT = 10;
// One piece per body part per view, per item.
const MAX_PIECES_PER_ITEM = Object.values(VIEW_PARTS).reduce((n, parts) => n + parts.length, 0);
const MAX_FILES = MAX_ITEMS_PER_SUBMIT * MAX_PIECES_PER_ITEM;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024, files: MAX_FILES },
});
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function isPng(buf) { return buf.length >= 8 && buf.subarray(0, 8).equals(PNG_MAGIC); }

// multer reports a 413-ish error as a thrown MulterError; answer it as JSON.
function withUpload(handler) {
  return (req, res, next) => handler(req, res, (err) => {
    if (!err) return next();
    const message = err.code === "LIMIT_FILE_SIZE" ? "Each PNG must be 4 MB or smaller."
      : err.code === "LIMIT_FILE_COUNT" ? `At most ${MAX_FILES} files per upload.`
      : err.message || "Upload failed.";
    res.status(400).json({ message });
  });
}

/** Which view a stored part is for — parts from before views were side-on. */
const viewOf = (p) => p.view || DEFAULT_VIEW;
const pieceKey = (p) => `${viewOf(p)}/${p.part}`;

/**
 * Checks every uploaded file against the naming convention and the 600x900
 * canvas. Returns { files: [{ index, view, part, itemName, fileName, buffer }], errors },
 * `index` being the file's position in the upload. A view in the file name
 * wins; otherwise `viewFor(index)` (what the portal sent), else side.
 */
async function inspectFiles(files, viewFor = () => null) {
  const out = [];
  const errors = [];
  for (const [index, file] of (files || []).entries()) {
    const fileName = Buffer.from(file.originalname, "latin1").toString("utf8");
    const parsed = parseFileName(fileName);
    if (parsed.error) { errors.push(parsed.error); continue; }
    const view = parsed.view || viewFor(index) || DEFAULT_VIEW;
    if (!VIEWS.includes(view)) { errors.push(`"${fileName}": unknown view "${view}".`); continue; }
    if (!viewHasPart(view, parsed.part)) {
      errors.push(`"${fileName}": the ${view} view has no ${partFileToken(parsed.part)}.`);
      continue;
    }
    if (!isPng(file.buffer)) { errors.push(`"${fileName}" is not a valid PNG.`); continue; }
    try {
      const meta = await sharp(file.buffer).metadata();
      if (meta.width !== CANVAS.width || meta.height !== CANVAS.height) {
        errors.push(`"${fileName}" is ${meta.width}x${meta.height} — it must be exactly ${CANVAS.width}x${CANVAS.height}.`);
        continue;
      }
      const { trim } = await decode(file.buffer);
      if (!trim) { errors.push(`"${fileName}" is fully transparent.`); continue; }
    } catch {
      errors.push(`"${fileName}" could not be read as an image.`);
      continue;
    }
    out.push({ ...parsed, view, index, fileName, buffer: file.buffer });
  }
  return { files: out, errors };
}

function duplicateParts(files) {
  const seen = new Set();
  const dupes = [];
  for (const f of files) {
    if (seen.has(pieceKey(f))) dupes.push(f.fileName);
    seen.add(pieceKey(f));
  }
  return dupes;
}

async function uploadParts(submissionId, files) {
  return Promise.all(files.map(async (f) => {
    const rand = crypto.randomBytes(4).toString("hex");
    const { path, url } = await storage.upload(`${submissionId}/raw/${f.view}-${f.part}-${rand}.png`, f.buffer, "image/png");
    return { view: f.view, part: f.part, fileName: f.fileName, path, url };
  }));
}

async function loadOwn(req, res) {
  const { data: sub, error } = await supabase
    .from("submissions")
    .select("*")
    .eq("id", req.params.id)
    .eq("uploaded_by", req.userId)
    .single();
  if (error || !sub) { res.status(404).json({ message: "Submission not found." }); return null; }
  return sub;
}

// GET /api/creator/me
router.get("/me", async (req, res) => {
  try {
    const { data: profile, error } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", req.userId)
      .single();
    if (error || !profile) return res.status(404).json({ message: "User not found." });
    res.json({ user: { ...profile, id: profile.id, roles: [...new Set([profile.role, ...(profile.roles || [])])] } });
  } catch (err) {
    res.status(500).json({ message: "Server error." });
  }
});

// GET /api/creator/item-types — body parts, item types and their required parts
router.get("/item-types", (req, res) => {
  res.json({ ...itemTypesPayload(), maxItemsPerSubmit: MAX_ITEMS_PER_SUBMIT });
});

// GET /api/creator/submissions
router.get("/submissions", async (req, res) => {
  try {
    const page   = Math.max(1, parseInt(req.query.page)  || 1);
    const limit  = Math.min(100, parseInt(req.query.limit) || 20);
    const status = (req.query.status || "").trim();

    let query = supabase
      .from("submissions")
      .select("*")
      .eq("uploaded_by", req.userId)
      .order("created_at", { ascending: false });
    if (["pending", "approved", "declined"].includes(status)) query = query.eq("status", status);

    const { data, error } = await query;
    if (error) throw error;

    const grouped   = groupSubmissions(data);
    const total     = grouped.length;
    const paginated = grouped.slice((page - 1) * limit, page * limit);
    res.json({ submissions: paginated, total, page, limit });
  } catch (err) {
    console.error("Creator submissions error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// GET /api/creator/submissions/:id
router.get("/submissions/:id", async (req, res) => {
  try {
    const sub = await loadOwn(req, res);
    if (sub) res.json({ submission: serializeSubmission(sub) });
  } catch (err) {
    res.status(500).json({ message: "Server error." });
  }
});

// POST /api/creator/submit
// multipart: files[] named Name-body_part.png, plus
// manifest = { gender, asSet, items: [{ name, category, subcategory, files, views }] }
// where files are the positions in files[] of the item's pieces, and views
// (optional, same order) the view each is for when its name doesn't say.
// Every file belongs to exactly one item.
router.post("/submit", withUpload(upload.array("files", MAX_FILES)), async (req, res) => {
  const uploadedPaths = [];
  try {
    let manifest;
    try { manifest = JSON.parse(req.body.manifest || ""); } catch { manifest = null; }
    if (!manifest || !Array.isArray(manifest.items)) return res.status(400).json({ message: "Missing submission manifest." });

    const { gender } = manifest;
    if (!["male", "female"].includes(gender)) {
      return res.status(400).json({ message: "Gender must be 'male' or 'female'." });
    }
    if (!manifest.items.length) return res.status(400).json({ message: "Add at least one item." });
    if (manifest.items.length > MAX_ITEMS_PER_SUBMIT) {
      return res.status(400).json({ message: `At most ${MAX_ITEMS_PER_SUBMIT} items per submission.` });
    }

    const manifestViews = new Map();
    for (const entry of manifest.items) {
      if (!Array.isArray(entry.files) || !Array.isArray(entry.views)) continue;
      entry.files.forEach((i, k) => { if (typeof entry.views[k] === "string") manifestViews.set(i, entry.views[k]); });
    }

    const { files, errors } = await inspectFiles(req.files, (i) => manifestViews.get(i));
    if (errors.length) return res.status(400).json({ message: errors[0], errors });

    const byIndex = new Map(files.map((f) => [f.index, f]));
    const items = [];
    const claimed = new Set();
    for (const [n, entry] of manifest.items.entries()) {
      const indices = Array.isArray(entry.files) ? entry.files : [];
      const group = [];
      for (const i of indices) {
        const f = byIndex.get(i);
        if (!f) return res.status(400).json({ message: `Item ${n + 1} lists an image that wasn't uploaded.` });
        if (claimed.has(i)) return res.status(400).json({ message: `"${f.fileName}" is listed under more than one item.` });
        claimed.add(i);
        group.push(f);
      }
      if (!group.length) return res.status(400).json({ message: `Item ${n + 1} has no images.` });

      const name = String(entry.name ?? group[0].itemName).trim();
      if (!name) return res.status(400).json({ message: `Item ${n + 1}: name is required.` });
      if (name.length > MAX_NAME_LENGTH) return res.status(400).json({ message: `Item "${name}": name must be ${MAX_NAME_LENGTH} characters or fewer.` });

      const dupes = duplicateParts(group);
      if (dupes.length) return res.status(400).json({ message: `Item "${name}": more than one image for the same body part and view (${dupes.join(", ")}).` });

      const problems = validateItemParts(entry.category, entry.subcategory, group.map((f) => f.part));
      if (problems.length) return res.status(400).json({ message: `Item "${name}": ${problems.join(" ")}`, errors: problems });

      items.push({ name, category: entry.category, subcategory: entry.subcategory, files: group });
    }
    const orphans = files.filter((f) => !claimed.has(f.index));
    if (orphans.length) {
      return res.status(400).json({ message: `"${orphans[0].fileName}" isn't assigned to an item.` });
    }

    const asSet   = !!manifest.asSet && items.length > 1;
    const setCode = asSet ? uuidv4() : null;

    const rows = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const id = uuidv4();
      const parts = await uploadParts(id, it.files);
      uploadedPaths.push(...parts.map((p) => p.path));
      rows.push({
        id,
        name:         it.name,
        group_code:   uuidv4(),
        category:     it.category,
        subcategory:  it.subcategory,
        gender,
        variants:     [],
        uploaded_by:  req.userId,
        is_set:       asSet,
        set_code:     setCode,
        set_position: asSet ? i : null,
        format:       "rig",
        parts,
        atlas_status: "queued",
        atlas_job_id: uuidv4(),
      });
    }

    const { error } = await supabase.from("submissions").insert(rows);
    if (error) throw error;
    wakeAtlasWorker();

    res.status(201).json({
      setCode,
      submissions: rows.map((r) => ({ id: r.id, name: r.name, atlasStatus: r.atlas_status })),
    });
  } catch (err) {
    console.error("Creator submit error:", err);
    await storage.remove(uploadedPaths).catch(() => {});
    res.status(500).json({ message: "Server error." });
  }
});

// PATCH /api/creator/submissions/:id — rename / change item type
router.patch("/submissions/:id", async (req, res) => {
  try {
    const sub = await loadOwn(req, res);
    if (!sub) return;
    if (sub.status === "approved") return res.status(400).json({ message: "Cannot edit an approved submission." });

    const { name, category, subcategory } = req.body;
    const update = {};

    if (name !== undefined) {
      const trimmed = String(name).trim();
      if (!trimmed) return res.status(400).json({ message: "Name cannot be empty." });
      if (trimmed.length > MAX_NAME_LENGTH) return res.status(400).json({ message: `Name must be ${MAX_NAME_LENGTH} characters or fewer.` });
      update.name = trimmed;
    }

    const nextCategory    = category ?? sub.category;
    const nextSubcategory = subcategory ?? sub.subcategory;
    const typeChanged = nextCategory !== sub.category || nextSubcategory !== sub.subcategory;
    if (typeChanged) {
      if (sub.format === "rig") {
        const problems = validateItemParts(nextCategory, nextSubcategory, (sub.parts || []).map((p) => p.part));
        if (problems.length) return res.status(400).json({ message: problems.join(" "), errors: problems });
      }
      update.category    = nextCategory;
      update.subcategory = nextSubcategory;
    }

    if (sub.status === "declined") update.status = "pending";

    const { data: updated, error } = await supabase
      .from("submissions")
      .update(update)
      .eq("id", sub.id)
      .select()
      .single();
    if (error) throw error;

    // The atlas carries the item's name and layer in its meta — repack.
    const repack = sub.format === "rig" && (typeChanged || update.name !== undefined);
    if (repack) await enqueueAtlas(sub.id);

    res.json({ submission: serializeSubmission(repack ? { ...updated, atlas_status: "queued" } : updated) });
  } catch (err) {
    console.error("Creator edit error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// POST /api/creator/submissions/:id/parts — add or replace body-part images.
// multipart: files[], plus an optional `view` for files whose name doesn't say.
router.post("/submissions/:id/parts", withUpload(upload.array("files", MAX_PIECES_PER_ITEM)), async (req, res) => {
  try {
    const sub = await loadOwn(req, res);
    if (!sub) return;
    if (sub.format !== "rig") return res.status(400).json({ message: "Only body-part submissions can be edited this way." });
    if (sub.status === "approved") return res.status(400).json({ message: "Cannot edit an approved submission." });

    const { files, errors } = await inspectFiles(req.files, () => req.body.view || null);
    if (errors.length) return res.status(400).json({ message: errors[0], errors });
    if (!files.length) return res.status(400).json({ message: "Upload at least one PNG." });

    const dupes = duplicateParts(files);
    if (dupes.length) return res.status(400).json({ message: `More than one image for the same body part and view (${dupes.join(", ")}).` });

    const replaced = new Set(files.map(pieceKey));
    const kept     = (sub.parts || []).filter((p) => !replaced.has(pieceKey(p)));
    const merged   = [...kept, ...files.map((f) => ({ view: f.view, part: f.part }))];
    const problems = validateItemParts(sub.category, sub.subcategory, merged.map((p) => p.part));
    if (problems.length) return res.status(400).json({ message: problems.join(" "), errors: problems });

    const uploaded = await uploadParts(sub.id, files);
    const parts = [...kept, ...uploaded];

    const update = { parts };
    if (sub.status === "declined") update.status = "pending";
    const { data: updated, error } = await supabase.from("submissions").update(update).eq("id", sub.id).select().single();
    if (error) throw error;
    await enqueueAtlas(sub.id);

    res.json({ submission: serializeSubmission({ ...updated, atlas_status: "queued" }) });
  } catch (err) {
    console.error("Creator parts upload error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// DELETE /api/creator/submissions/:id/parts/:part?view=front — drop a body part
// from one view (side when no view is given)
router.delete("/submissions/:id/parts/:part", async (req, res) => {
  try {
    const sub = await loadOwn(req, res);
    if (!sub) return;
    if (sub.format !== "rig") return res.status(400).json({ message: "Only body-part submissions can be edited this way." });
    if (sub.status === "approved") return res.status(400).json({ message: "Cannot edit an approved submission." });

    const view  = String(req.query.view || DEFAULT_VIEW);
    const parts = (sub.parts || []).filter((p) => pieceKey(p) !== `${view}/${req.params.part}`);
    if (parts.length === (sub.parts || []).length) return res.status(404).json({ message: "Body part not found." });
    const problems = validateItemParts(sub.category, sub.subcategory, parts.map((p) => p.part));
    if (problems.length) {
      return res.status(400).json({ message: `${partFileToken(req.params.part)} can't be removed: ${problems.join(" ")}` });
    }

    const update = { parts };
    if (sub.status === "declined") update.status = "pending";
    const { data: updated, error } = await supabase.from("submissions").update(update).eq("id", sub.id).select().single();
    if (error) throw error;
    await enqueueAtlas(sub.id);

    res.json({ submission: serializeSubmission({ ...updated, atlas_status: "queued" }) });
  } catch (err) {
    console.error("Creator part delete error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// DELETE /api/creator/submissions/:id — withdraw (a set member withdraws the whole set)
router.delete("/submissions/:id", async (req, res) => {
  try {
    const sub = await loadOwn(req, res);
    if (!sub) return;

    let rows = [sub];
    if (sub.is_set && sub.set_code) {
      const { data, error } = await supabase
        .from("submissions")
        .select("id, status")
        .eq("set_code", sub.set_code)
        .eq("uploaded_by", req.userId);
      if (error) throw error;
      rows = data || [sub];
    }
    if (rows.some((r) => r.status === "approved")) {
      return res.status(400).json({ message: "Approved submissions can't be withdrawn." });
    }

    const ids = rows.map((r) => r.id);
    const { error } = await supabase.from("submissions").delete().in("id", ids);
    if (error) throw error;

    for (const id of ids) {
      storage.listSubmissionFiles(id).then(storage.remove).catch((e) => console.warn("Submission file cleanup failed:", e.message));
    }
    res.json({ success: true, deleted: ids.length });
  } catch (err) {
    console.error("Creator delete error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

module.exports = router;

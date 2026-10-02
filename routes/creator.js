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
  CANVAS, BODY_PARTS, parseFileName, validateItemParts, partFileToken, itemTypesPayload, MAX_NAME_LENGTH,
} = require("../lib/itemParts");
const { serializeSubmission, groupSubmissions } = require("../lib/submissions");
const { enqueueAtlas, wake: wakeAtlasWorker } = require("../workers/atlasWorker");

const router = express.Router();
router.use(requireCreator);

const MAX_ITEMS_PER_SUBMIT = 10;
const MAX_FILES = MAX_ITEMS_PER_SUBMIT * BODY_PARTS.length;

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

/**
 * Checks every uploaded file against the naming convention and the 600x900
 * canvas. Returns { files: [{ part, itemName, itemKey, fileName, buffer }], errors }.
 */
async function inspectFiles(files) {
  const out = [];
  const errors = [];
  for (const file of files || []) {
    const fileName = Buffer.from(file.originalname, "latin1").toString("utf8");
    const parsed = parseFileName(fileName);
    if (parsed.error) { errors.push(parsed.error); continue; }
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
    out.push({ ...parsed, fileName, buffer: file.buffer });
  }
  return { files: out, errors };
}

function duplicateParts(files) {
  const seen = new Set();
  const dupes = [];
  for (const f of files) {
    if (seen.has(f.part)) dupes.push(f.fileName);
    seen.add(f.part);
  }
  return dupes;
}

async function uploadParts(submissionId, files) {
  return Promise.all(files.map(async (f) => {
    const rand = crypto.randomBytes(4).toString("hex");
    const { path, url } = await storage.upload(`${submissionId}/raw/${f.part}-${rand}.png`, f.buffer, "image/png");
    return { part: f.part, fileName: f.fileName, path, url };
  }));
}

function itemKeyOf(sub) {
  const first = (sub.parts || [])[0];
  return first ? parseFileName(first.fileName).itemKey : null;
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
// multipart: files[] named Body-part_Item_name.png, plus
// manifest = { gender, asSet, items: [{ key, name?, category, subcategory }] }
// where key is the item segment of the file names (case-insensitive).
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

    const { files, errors } = await inspectFiles(req.files);
    if (errors.length) return res.status(400).json({ message: errors[0], errors });

    const groups = new Map();
    for (const f of files) {
      if (!groups.has(f.itemKey)) groups.set(f.itemKey, []);
      groups.get(f.itemKey).push(f);
    }

    const items = [];
    const seenKeys = new Set();
    for (const entry of manifest.items) {
      const key = String(entry.key || "").toLowerCase();
      if (seenKeys.has(key)) return res.status(400).json({ message: `Item "${entry.key}" is listed twice.` });
      seenKeys.add(key);

      const group = groups.get(key);
      if (!group) return res.status(400).json({ message: `No images uploaded for item "${entry.key}".` });

      const name = String(entry.name ?? group[0].itemName).trim();
      if (!name) return res.status(400).json({ message: `Item "${entry.key}": name is required.` });
      if (name.length > MAX_NAME_LENGTH) return res.status(400).json({ message: `Item "${name}": name must be ${MAX_NAME_LENGTH} characters or fewer.` });

      const dupes = duplicateParts(group);
      if (dupes.length) return res.status(400).json({ message: `Item "${name}": more than one image for the same body part (${dupes.join(", ")}).` });

      const problems = validateItemParts(entry.category, entry.subcategory, group.map((f) => f.part));
      if (problems.length) return res.status(400).json({ message: `Item "${name}": ${problems.join(" ")}`, errors: problems });

      items.push({ name, category: entry.category, subcategory: entry.subcategory, files: group });
    }
    const orphans = [...groups.keys()].filter((k) => !seenKeys.has(k));
    if (orphans.length) {
      return res.status(400).json({ message: `Images for "${orphans.join(", ")}" aren't assigned to an item.` });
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

// POST /api/creator/submissions/:id/parts — add or replace body-part images
router.post("/submissions/:id/parts", withUpload(upload.array("files", BODY_PARTS.length)), async (req, res) => {
  try {
    const sub = await loadOwn(req, res);
    if (!sub) return;
    if (sub.format !== "rig") return res.status(400).json({ message: "Only body-part submissions can be edited this way." });
    if (sub.status === "approved") return res.status(400).json({ message: "Cannot edit an approved submission." });

    const { files, errors } = await inspectFiles(req.files);
    if (errors.length) return res.status(400).json({ message: errors[0], errors });
    if (!files.length) return res.status(400).json({ message: "Upload at least one PNG." });

    const key = itemKeyOf(sub);
    const wrong = files.filter((f) => key && f.itemKey !== key);
    if (wrong.length) {
      const suffix = sub.parts[0].fileName.slice(sub.parts[0].fileName.indexOf("_"));
      return res.status(400).json({ message: `"${wrong[0].fileName}" belongs to a different item — this item's files end in "${suffix}".` });
    }
    const dupes = duplicateParts(files);
    if (dupes.length) return res.status(400).json({ message: `More than one image for the same body part (${dupes.join(", ")}).` });

    const replaced = new Set(files.map((f) => f.part));
    const merged   = [...(sub.parts || []).filter((p) => !replaced.has(p.part)), ...files.map((f) => ({ part: f.part }))];
    const problems = validateItemParts(sub.category, sub.subcategory, merged.map((p) => p.part));
    if (problems.length) return res.status(400).json({ message: problems.join(" "), errors: problems });

    const uploaded = await uploadParts(sub.id, files);
    const parts = [...(sub.parts || []).filter((p) => !replaced.has(p.part)), ...uploaded];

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

// DELETE /api/creator/submissions/:id/parts/:part — drop an optional body part
router.delete("/submissions/:id/parts/:part", async (req, res) => {
  try {
    const sub = await loadOwn(req, res);
    if (!sub) return;
    if (sub.format !== "rig") return res.status(400).json({ message: "Only body-part submissions can be edited this way." });
    if (sub.status === "approved") return res.status(400).json({ message: "Cannot edit an approved submission." });

    const parts = (sub.parts || []).filter((p) => p.part !== req.params.part);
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

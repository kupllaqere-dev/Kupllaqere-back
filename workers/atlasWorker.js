// Atlas packing worker. When a creator submits (or replaces parts of) a rig
// item, the submission row is queued: atlas_status = 'queued' with a fresh
// atlas_job_id. This worker claims queued rows, downloads their raw 600x900
// body-part PNGs, packs them into one trimmed atlas (lib/texturePacker), and
// uploads atlas.png + atlas.json + a thumbnail to the submissions storage.
//
// The table is the queue, so the worker can run inside the API server (the
// default — see startAtlasWorker in server.js) or on its own with
// `npm run worker`. Claims are conditional updates on atlas_status, so
// several workers never pack the same job, and every write back is matched on
// atlas_job_id: if the creator re-queued the item mid-pack, the stale result is
// thrown away instead of overwriting the newer job.

require("dotenv").config();
const { v4: uuidv4 } = require("uuid");
const supabase = require("../lib/supabase");
const storage = require("../lib/submissionStorage");
const { packAtlas, composeThumbnail } = require("../lib/texturePacker");
const {
  VIEWS, VIEW_DRAW_ORDER, DEFAULT_VIEW, CANVAS, viewHasPart, garmentFrameName, layerOf,
} = require("../lib/itemParts");

const POLL_MS      = Number(process.env.ATLAS_WORKER_POLL_MS) || 5000;
const STALE_MS     = 5 * 60 * 1000; // a 'packing' claim older than this is assumed dead
const MAX_ATTEMPTS = 3;

let timer   = null;
let running = false;
let wakeRequested = false;
let schemaWarned  = false;

/** Marks a submission for (re)packing. Call after its parts change. */
async function enqueueAtlas(submissionId) {
  const { error } = await supabase
    .from("submissions")
    .update({
      atlas_status:     "queued",
      atlas_job_id:     uuidv4(),
      atlas_error:      null,
      atlas_attempts:   0,
      atlas_claimed_at: null,
    })
    .eq("id", submissionId);
  if (error) throw error;
  wake();
}

/** Runs a pass now rather than at the next poll (no-op if not started in this process). */
function wake() {
  if (!timer) return;
  if (running) { wakeRequested = true; return; }
  clearTimeout(timer);
  timer = setTimeout(tick, 0);
}

async function requeueStale() {
  const cutoff = new Date(Date.now() - STALE_MS).toISOString();
  await supabase
    .from("submissions")
    .update({ atlas_status: "queued", atlas_claimed_at: null })
    .eq("atlas_status", "packing")
    .lt("atlas_claimed_at", cutoff);
}

async function claimNext() {
  const { data: candidates, error } = await supabase
    .from("submissions")
    .select("id, atlas_job_id, atlas_attempts")
    .eq("atlas_status", "queued")
    .order("created_at", { ascending: true })
    .limit(10);
  if (error) throw error;

  for (const row of candidates || []) {
    const { data: claimed, error: claimErr } = await supabase
      .from("submissions")
      .update({
        atlas_status:     "packing",
        atlas_claimed_at: new Date().toISOString(),
        atlas_attempts:   (row.atlas_attempts || 0) + 1,
      })
      .eq("id", row.id)
      .eq("atlas_status", "queued")
      .eq("atlas_job_id", row.atlas_job_id)
      .select("*");
    if (claimErr) throw claimErr;
    if (claimed?.length) return claimed[0];
  }
  return null;
}

async function packSubmission(sub) {
  // Parts from before there were views are side-on.
  const parts = (sub.parts || [])
    .map((p) => ({ ...p, view: p.view || DEFAULT_VIEW }))
    .filter((p) => viewHasPart(p.view, p.part));
  if (!parts.length) throw new Error("Submission has no body-part images.");

  // Frames are named after the rig's own atlas frames ("Left_Upper_Arm.png"),
  // prefixed by view for front and back ("front/Left_Upper_Arm.png"), so the
  // game can look each one up by view and body part. They're listed view by
  // view, each in that rig's slot order, which is also how the thumbnail
  // stacks them.
  const rank = (p) => VIEWS.indexOf(p.view) * 100 + VIEW_DRAW_ORDER[p.view].indexOf(p.part);
  parts.sort((a, b) => rank(a) - rank(b));
  const sprites = await Promise.all(parts.map(async (p) => ({
    name:   `${garmentFrameName(p.view, p.part)}.png`,
    buffer: await storage.download(p.path),
  })));

  const jobDir = `${sub.id}/${sub.atlas_job_id}`;
  const { png, json, frames, width, height } = await packAtlas(sprites, {
    imageName: "atlas.png",
    meta: {
      rig:    "Female",
      views:  [...new Set(parts.map((p) => p.view))],
      canvas: CANVAS,
      item: {
        submissionId: sub.id,
        name:         sub.name,
        category:     sub.category,
        subcategory:  sub.subcategory,
        layer:        layerOf(sub.category, sub.subcategory),
      },
    },
  });
  for (const f of frames) {
    if (f.sourceSize.w !== CANVAS.width || f.sourceSize.h !== CANVAS.height) {
      throw new Error(`${f.filename} is ${f.sourceSize.w}x${f.sourceSize.h}, expected ${CANVAS.width}x${CANVAS.height}.`);
    }
  }
  // The thumbnail shows one view — side when the item has it.
  const thumbView = parts[0].view;
  const thumbnail = await composeThumbnail(frames.filter((f) => {
    const name = f.filename.replace(/\.png$/, "");
    return name === garmentFrameName(thumbView, name.split("/").pop());
  }));

  const [atlasPng, atlasJson, thumb] = await Promise.all([
    storage.upload(`${jobDir}/atlas.png`, png, "image/png"),
    storage.upload(`${jobDir}/atlas.json`, Buffer.from(JSON.stringify(json, null, "\t")), "application/json"),
    storage.upload(`${jobDir}/thumbnail.webp`, thumbnail, "image/webp"),
  ]);

  // One variant per item, so admin approval (createItemsFromSubmission) turns
  // it into an items row the same way it does for legacy spritesheets.
  const itemId = sub.variants?.[0]?.itemId || uuidv4();
  const { data: done, error } = await supabase
    .from("submissions")
    .update({
      atlas_status:    "ready",
      atlas_url:       atlasPng.url,
      atlas_json_url:  atlasJson.url,
      thumbnail_url:   thumb.url,
      atlas_size:      { w: width, h: height },
      atlas_error:     null,
      atlas_packed_at: new Date().toISOString(),
      variants: [{ itemId, imageUrl: atlasPng.url, atlasJsonUrl: atlasJson.url, thumbnailUrl: thumb.url }],
    })
    .eq("id", sub.id)
    .eq("atlas_job_id", sub.atlas_job_id)
    .select("id");
  if (error) throw error;

  if (!done?.length) {
    // Superseded while packing — the newer job will produce its own atlas.
    await storage.remove([atlasPng.path, atlasJson.path, thumb.path]);
    return { superseded: true };
  }

  await cleanupOldFiles(sub);
  return { width, height, frames: frames.length };
}

// Earlier atlases and parts that were replaced since. Best effort.
async function cleanupOldFiles(sub) {
  try {
    const keep = new Set((sub.parts || []).map((p) => p.path));
    const all  = await storage.listSubmissionFiles(sub.id);
    const stale = all.filter((p) => !keep.has(p) && !p.includes(`/${sub.atlas_job_id}/`));
    await storage.remove(stale);
  } catch (err) {
    console.warn(`Atlas worker: cleanup for ${sub.id} failed:`, err.message);
  }
}

async function fail(sub, err) {
  const final = (sub.atlas_attempts || 0) >= MAX_ATTEMPTS;
  await supabase
    .from("submissions")
    .update({
      atlas_status:     final ? "failed" : "queued",
      atlas_error:      String(err.message || err).slice(0, 500),
      atlas_claimed_at: null,
    })
    .eq("id", sub.id)
    .eq("atlas_job_id", sub.atlas_job_id);
}

async function tick() {
  running = true;
  try {
    await requeueStale();
    let sub;
    while ((sub = await claimNext())) {
      const started = Date.now();
      try {
        const result = await packSubmission(sub);
        if (result.superseded) {
          console.log(`Atlas worker: ${sub.id} was re-queued while packing; discarded.`);
        } else {
          console.log(`Atlas worker: packed "${sub.name}" (${result.frames} parts, ${result.width}x${result.height}) in ${Date.now() - started} ms.`);
        }
      } catch (err) {
        console.error(`Atlas worker: packing ${sub.id} failed (attempt ${sub.atlas_attempts}):`, err.message);
        await fail(sub, err).catch(() => {});
      }
    }
  } catch (err) {
    // Most likely the migration hasn't been run yet. Say so once, keep polling.
    if (/atlas_|column/i.test(err.message || "")) {
      if (!schemaWarned) {
        schemaWarned = true;
        console.error("Atlas worker: submissions table is missing atlas columns — run migrations/creator_rig_submissions.sql.", err.message);
      }
    } else {
      console.error("Atlas worker error:", err.message || err);
    }
  } finally {
    running = false;
    if (timer) {
      timer = setTimeout(tick, wakeRequested ? 0 : POLL_MS);
      wakeRequested = false;
    }
  }
}

function startAtlasWorker() {
  if (timer) return;
  timer = setTimeout(tick, 0);
  console.log(`Atlas worker started (polling every ${POLL_MS} ms).`);
}

function stopAtlasWorker() {
  clearTimeout(timer);
  timer = null;
}

module.exports = { startAtlasWorker, stopAtlasWorker, enqueueAtlas, packSubmission, wake };

// `node workers/atlasWorker.js` — run standalone.
if (require.main === module) {
  startAtlasWorker();
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { stopAtlasWorker(); process.exit(0); });
}

// Storage for creator submissions: the raw body-part PNGs creators upload and
// the atlases the packing worker builds from them. Everything for one
// submission lives under its id:
//
//   <submissionId>/raw/<Part>-<rand>.png      uploaded pieces
//   <submissionId>/<jobId>/atlas.png|.json   packed atlas + its TexturePacker JSON
//   <submissionId>/<jobId>/thumbnail.webp    item thumbnail
//
// It goes in its own public bucket (SUPABASE_SUBMISSIONS_BUCKET, default
// "submissions"), created on first use. If that bucket can't be created the
// files fall back to the main bucket under a "submissions/" prefix instead.

const supabase = require("./supabase");

const SUBMISSIONS_BUCKET = process.env.SUPABASE_SUBMISSIONS_BUCKET || "submissions";
const FALLBACK_BUCKET    = process.env.SUPABASE_STORAGE_BUCKET || "kupllaqere";

let targetPromise = null;

function resolveTarget() {
  if (!targetPromise) {
    targetPromise = (async () => {
      const { data } = await supabase.storage.getBucket(SUBMISSIONS_BUCKET);
      if (data) return { bucket: SUBMISSIONS_BUCKET, prefix: "" };

      const { error } = await supabase.storage.createBucket(SUBMISSIONS_BUCKET, { public: true });
      if (!error || /already exists/i.test(error.message)) {
        console.log(`Created storage bucket "${SUBMISSIONS_BUCKET}" for submissions.`);
        return { bucket: SUBMISSIONS_BUCKET, prefix: "" };
      }
      console.warn(`Could not create bucket "${SUBMISSIONS_BUCKET}" (${error.message}); using "${FALLBACK_BUCKET}/submissions/".`);
      return { bucket: FALLBACK_BUCKET, prefix: "submissions/" };
    })();
    targetPromise.catch(() => { targetPromise = null; });
  }
  return targetPromise;
}

/** Uploads and returns { path, url }. `path` is what download/remove take. */
async function upload(path, buffer, contentType) {
  const { bucket, prefix } = await resolveTarget();
  const fullPath = prefix + path;
  const { error } = await supabase.storage
    .from(bucket)
    .upload(fullPath, buffer, { contentType, upsert: true, cacheControl: "31536000" });
  if (error) throw error;
  return { path: fullPath, url: supabase.storage.from(bucket).getPublicUrl(fullPath).data.publicUrl };
}

async function download(path) {
  const { bucket } = await resolveTarget();
  const { data, error } = await supabase.storage.from(bucket).download(path);
  if (error) throw error;
  return Buffer.from(await data.arrayBuffer());
}

async function remove(paths) {
  const list = (paths || []).filter(Boolean);
  if (!list.length) return;
  const { bucket } = await resolveTarget();
  const { error } = await supabase.storage.from(bucket).remove(list);
  if (error) console.error("Submission storage delete error:", error);
}

/** Every stored file under a submission, for cleanup. */
async function listSubmissionFiles(submissionId) {
  const { bucket, prefix } = await resolveTarget();
  const root = `${prefix}${submissionId}`;
  const out = [];
  async function walk(dir) {
    const { data, error } = await supabase.storage.from(bucket).list(dir, { limit: 1000 });
    if (error) throw error;
    for (const entry of data || []) {
      const p = `${dir}/${entry.name}`;
      if (entry.id) out.push(p); // folders have no id
      else await walk(p);
    }
  }
  await walk(root);
  return out;
}

module.exports = { upload, download, remove, listSubmissionFiles };

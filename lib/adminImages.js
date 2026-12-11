const multer = require("multer");
const sharp = require("sharp");

/**
 * Image uploads for the admin content editors (NPCs, quests): a PNG or WebP
 * comes in, a WebP (transparency kept) goes to Supabase Storage.
 */

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isPng = (buf) => buf.length >= 8 && buf.subarray(0, 8).equals(PNG_MAGIC);
const isWebp = (buf) => buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP";

/** An error message for a file that isn't an acceptable image, or null. */
function checkImage(file) {
  if (!file) return "Choose a PNG or WebP image.";
  if (!isPng(file.buffer) && !isWebp(file.buffer)) return "Only PNG or WebP images are supported.";
  return null;
}

/**
 * Converts to WebP, keeping transparency. `trim` crops empty transparent
 * margins (for a figure that should stand exactly on its spot); `maxSide`
 * caps the longest side.
 */
async function toWebp(buffer, { trim = false, maxSide = 1200 } = {}) {
  let img = sharp(buffer);
  if (trim) img = img.trim({ threshold: 1 });
  return img
    .resize({ width: maxSide, height: maxSide, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 90, alphaQuality: 100 })
    .toBuffer();
}

/** Storage path of an uploaded image in `folder`, from its public URL (null for anything else). */
function storagePathOf(url, folder) {
  const m = new RegExp(`/object/public/[^/]+/(${folder}/[^?]+)`).exec(String(url || ""));
  return m ? decodeURIComponent(m[1]) : null;
}

module.exports = { upload, checkImage, toWebp, storagePathOf };

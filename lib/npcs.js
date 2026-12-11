const { isMapId } = require("./maps");

/**
 * NPC content rules, shared by the admin editor routes.
 *
 * An NPC stands on one map at (x, y) — fractions of the map's width/height,
 * the point under its feet. It shows its uploaded image (or the default avatar
 * when it has none) and, when clicked, says one of its
 * idle lines at random.
 */

const ID_RE = /^[a-z0-9_]{2,40}$/;
const MAX_LINES = 50;
const MAX_LINE_LENGTH = 300;
const MIN_HEIGHT = 40;
const MAX_HEIGHT = 900;

/** "Old Man Willow!" -> "old_man_willow" — a starting point for a new NPC's id. */
function slugify(name) {
  return String(name || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
}

function cleanText(value, max) {
  if (value === undefined || value === null) return "";
  return String(value).replace(/\s+/g, " ").trim().slice(0, max + 1);
}

/**
 * Validates an NPC from the editor. Returns { ok: true, value } with a row
 * ready to upsert (image_url is never taken from the body — only the upload
 * route sets it), or { ok: false, errors }.
 */
function normalizeNpc(body, { idFromPath }) {
  const b = body || {};
  const errors = [];

  const id = String(idFromPath || "");
  if (!ID_RE.test(id)) errors.push("The id may only use a-z, 0-9 and _ (2–40 characters).");

  const name = cleanText(b.name, 40);
  if (!name) errors.push("Give the NPC a name.");
  if (name.length > 40) errors.push("The name can be at most 40 characters.");

  const title = cleanText(b.title, 60);
  if (title.length > 60) errors.push("The title can be at most 60 characters.");

  if (!isMapId(b.map_id)) errors.push("Pick a map.");

  const x = Number(b.x);
  const y = Number(b.y);
  if (!Number.isFinite(x) || x < 0 || x > 1 || !Number.isFinite(y) || y < 0 || y > 1) {
    errors.push("Click on the map to place the NPC.");
  }

  const imageHeight = Math.round(Number(b.image_height ?? 240));
  if (!Number.isFinite(imageHeight) || imageHeight < MIN_HEIGHT || imageHeight > MAX_HEIGHT) {
    errors.push(`Size must be between ${MIN_HEIGHT} and ${MAX_HEIGHT}.`);
  }

  const rawLines = Array.isArray(b.idle_lines) ? b.idle_lines : [];
  const lines = rawLines.map((l) => cleanText(l, MAX_LINE_LENGTH)).filter(Boolean);
  if (lines.length > MAX_LINES) errors.push(`At most ${MAX_LINES} dialogue lines.`);
  if (lines.some((l) => l.length > MAX_LINE_LENGTH)) errors.push(`Each line can be at most ${MAX_LINE_LENGTH} characters.`);

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      id,
      name,
      title: title || null,
      map_id: b.map_id,
      x: Math.round(x * 10000) / 10000,
      y: Math.round(y * 10000) / 10000,
      image_height: imageHeight,
      flip: !!b.flip,
      idle_lines: lines,
      is_active: b.is_active === undefined ? true : !!b.is_active,
    },
  };
}

module.exports = { slugify, normalizeNpc, ID_RE, MIN_HEIGHT, MAX_HEIGHT, MAX_LINES, MAX_LINE_LENGTH };

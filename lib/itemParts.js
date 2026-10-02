// Rig clothing: which body-part PNGs an item is made of, and the file naming
// convention creators upload them under. Served to the creator portal by
// GET /api/creator/item-types so the portal validates against the same rules
// the server enforces.
//
// Every PNG is a full 600x900 canvas — the canvas the avatar's body parts were
// cut from — holding the piece of the garment that sits on one body part. Its
// name says which part, then which item:
//
//   Left-upper-arm_Texas_rodeo.png  ->  part "Left_Upper_Arm", item "Texas rodeo"
//
// Body parts mirror fv-game/src/game/avatar/rigParts.js (the frames of the
// rig's spritesheet.json); keep the two lists in step.

const { CATEGORY_SUBCATEGORIES } = require("./categories");

const CANVAS = { width: 600, height: 900 };

const BODY_PARTS = [
  "Head",
  "Torso",
  "Left_Upper_Arm",
  "Left_Lower_Arm",
  "Right_Lower_Arm", // the rig's right arm is one piece, shoulder to hand
  "Left_Upper_Leg",
  "Left_Lower_Leg",
  "Left_Foot",
  "Right_Upper_Leg",
  "Right_Lower_Leg",
  "Right_Foot",
];

// Back-to-front draw order of the rig (rigParts.js PART_ORDER). Atlas frames
// and thumbnails are stacked in this order.
const DRAW_ORDER = [
  "Right_Lower_Arm", "Right_Foot", "Left_Foot", "Right_Upper_Leg", "Torso", "Left_Upper_Arm",
  "Right_Lower_Leg", "Left_Lower_Leg", "Left_Upper_Leg", "Left_Lower_Arm", "Head",
];

/** "Left_Upper_Arm" -> "Left-upper-arm" */
function partFileToken(part) {
  const [first, ...rest] = part.split("_");
  return [first, ...rest.map((w) => w.toLowerCase())].join("-");
}

const PART_BY_TOKEN = new Map(BODY_PARTS.map((p) => [partFileToken(p).toLowerCase(), p]));

const MAX_NAME_LENGTH = 40;
const FILE_RE = /^([A-Za-z]+(?:-[A-Za-z]+)*)_([A-Za-z0-9]+(?:_[A-Za-z0-9]+)*)\.png$/;

/**
 * Parses "Left-upper-arm_Texas_rodeo.png".
 * Returns { part, itemName, itemKey } or { error }.
 * The body part is case-insensitive; the item segment is the item's name with
 * underscores for spaces, and its lowercase form is what groups files into items.
 */
function parseFileName(fileName) {
  const base = String(fileName || "").split(/[\\/]/).pop();
  const m = FILE_RE.exec(base);
  if (!m) {
    if (!/\.png$/i.test(base)) return { error: `"${base}" is not a .png file.` };
    if (/\s/.test(base)) return { error: `"${base}" contains spaces — use underscores in the item name.` };
    return { error: `"${base}" doesn't follow Body-part_Item_name.png (e.g. Left-upper-arm_Texas_rodeo.png).` };
  }
  const part = PART_BY_TOKEN.get(m[1].toLowerCase());
  if (!part) {
    // "Left_upper_arm_Shirt.png" — the body part spelled with underscores.
    const lower = base.toLowerCase();
    const meant = BODY_PARTS.find((p) => p.includes("_") && lower.startsWith(`${p.toLowerCase()}_`));
    if (meant) {
      return { error: `"${base}": write the body part with hyphens — ${partFileToken(meant)}${base.slice(meant.length)}` };
    }
    return { error: `"${base}": unknown body part "${m[1]}". Use one of: ${BODY_PARTS.map(partFileToken).join(", ")}.` };
  }
  const itemName = m[2].replace(/_/g, " ");
  if (itemName.length > MAX_NAME_LENGTH) {
    return { error: `"${base}": item name must be ${MAX_NAME_LENGTH} characters or fewer.` };
  }
  return { part, itemName, itemKey: m[2].toLowerCase() };
}

// ── item types ───────────────────────────────────────────────────────────────
// required: parts the item must have. optional: parts it may add.
// minOptional: how many of the optional parts at least (for "either hand" items).

const ARMS      = ["Left_Upper_Arm", "Left_Lower_Arm", "Right_Lower_Arm"];
const LOWER_ARMS = ["Left_Lower_Arm", "Right_Lower_Arm"];
const UPPER_LEGS = ["Left_Upper_Leg", "Right_Upper_Leg"];
const LOWER_LEGS = ["Left_Lower_Leg", "Right_Lower_Leg"];
const LEGS      = [...UPPER_LEGS, ...LOWER_LEGS];
const FEET      = ["Left_Foot", "Right_Foot"];

const rule = (required, optional = [], minOptional = 0) => ({ required, optional, minOptional });

const ITEM_RULES = {
  "tops/longSleeve":        rule(["Torso", ...ARMS]),
  "tops/shortSleeve":       rule(["Torso", "Left_Upper_Arm", "Right_Lower_Arm"]),
  "tops/sleeveless":        rule(["Torso"]),
  "tops/baggy":             rule(["Torso"], ARMS),

  "bottoms/pants":          rule(LEGS, ["Torso"]),
  "bottoms/skinny":         rule(LEGS, ["Torso"]),
  "bottoms/shorts":         rule(UPPER_LEGS, ["Torso"]),
  "bottoms/skirt":          rule(UPPER_LEGS, ["Torso", ...LOWER_LEGS]),

  "onePiece/overall":       rule(["Torso", ...LEGS], ARMS),
  "onePiece/dress":         rule(["Torso", ...UPPER_LEGS], [...ARMS, ...LOWER_LEGS]),

  "coats/jackets":          rule(["Torso", ...ARMS]),
  "coats/hoodie":           rule(["Torso", ...ARMS], ["Head"]),
  "coats/vests":            rule(["Torso"]),

  "head/hats":              rule(["Head"]),
  "head/sunglasses":        rule(["Head"]),
  "head/decorations":       rule(["Head"]),
  "head/horns":             rule(["Head"]),
  "head/halos":             rule(["Head"]),

  "hair/short":             rule(["Head"]),
  "hair/medium":            rule(["Head"], ["Torso"]),
  "hair/long":              rule(["Head"], ["Torso"]),

  "accessories/bracelets":  rule([], LOWER_ARMS, 1),
  "accessories/belts":      rule(["Torso"]),
  "accessories/neckwear":   rule(["Torso"], ["Head"]),
  "accessories/necklace":   rule(["Torso"]),
  "accessories/bags":       rule(["Torso"], ARMS),
  "accessories/nails":      rule([], LOWER_ARMS, 1),

  "feet/shoes":             rule(FEET),
  "feet/boots":             rule(FEET, LOWER_LEGS),
  "feet/slipOns":           rule(FEET),
  "feet/socks":             rule(FEET, LOWER_LEGS),

  "hands/gloves":           rule(LOWER_ARMS),
  "hands/handheld":         rule([], LOWER_ARMS, 1),

  "appearance/eyes":        rule(["Head"]),
  "appearance/eyebrows":    rule(["Head"]),
  "appearance/nose":        rule(["Head"]),
  "appearance/mouth":       rule(["Head"]),
  "appearance/beard":       rule(["Head"]),

  "tattoos/back":           rule(["Torso"]),
  "tattoos/chest":          rule(["Torso"]),
  "tattoos/arms":           rule([], ARMS, 1),
  "tattoos/legs":           rule([], LEGS, 1),
};

// Stacking between items on the same body part, lowest first — skin-level
// things under clothes, coats over tops, hair and hats over everything.
const CATEGORY_LAYERS = {
  tattoos: 0, appearance: 1, feet: 2, bottoms: 3, onePiece: 4, tops: 5,
  accessories: 6, coats: 7, hands: 8, hair: 9, head: 10,
};
// Socks sit under the shoes they share the feet with.
const SUBCATEGORY_LAYERS = { "feet/socks": 1.5 };

function layerOf(category, subcategory) {
  return SUBCATEGORY_LAYERS[`${category}/${subcategory}`] ?? CATEGORY_LAYERS[category] ?? 5;
}

function getRule(category, subcategory) {
  return ITEM_RULES[`${category}/${subcategory}`] || null;
}

/** Problems with an item made of `parts` (body-part names). Empty when valid. */
function validateItemParts(category, subcategory, parts) {
  const errors = [];
  if (!CATEGORY_SUBCATEGORIES[category]?.includes(subcategory)) return ["Invalid item type."];
  const r = getRule(category, subcategory);
  if (!r) return ["This item type can't be uploaded yet."];

  const have = new Set(parts);
  const allowed = new Set([...r.required, ...r.optional]);
  for (const p of parts) {
    if (!allowed.has(p)) errors.push(`${partFileToken(p)} isn't used by ${category}/${subcategory}.`);
  }
  const missing = r.required.filter((p) => !have.has(p));
  if (missing.length) errors.push(`Missing: ${missing.map(partFileToken).join(", ")}.`);
  const optionalCount = r.optional.filter((p) => have.has(p)).length;
  if (optionalCount < r.minOptional) {
    errors.push(`Needs at least ${r.minOptional} of: ${r.optional.map(partFileToken).join(", ")}.`);
  }
  return errors;
}

/** Everything the creator portal needs to validate and preview uploads. */
function itemTypesPayload() {
  return {
    canvas:     CANVAS,
    bodyParts:  BODY_PARTS.map((name) => ({ name, token: partFileToken(name) })),
    categories: CATEGORY_SUBCATEGORIES,
    rules:      ITEM_RULES,
    layers:     Object.fromEntries(
      Object.keys(ITEM_RULES).map((k) => { const [c, s] = k.split("/"); return [k, layerOf(c, s)]; })
    ),
    maxNameLength: MAX_NAME_LENGTH,
  };
}

module.exports = {
  CANVAS,
  BODY_PARTS,
  DRAW_ORDER,
  ITEM_RULES,
  MAX_NAME_LENGTH,
  partFileToken,
  parseFileName,
  validateItemParts,
  layerOf,
  getRule,
  itemTypesPayload,
};

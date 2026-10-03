// Rig clothing: which body-part PNGs an item is made of, and the file naming
// convention creators upload them under. Served to the creator portal by
// GET /api/creator/item-types so the portal validates against the same rules
// the server enforces.
//
// Every PNG is a full 600x900 canvas — the canvas the avatar's body parts were
// cut from — holding the piece of the garment that sits on one body part. Its
// name says which item, then which part:
//
//   Texas_rodeo-left_upper_arm.png  ->  item "Texas rodeo", part "Left_Upper_Arm"
//
// Which files make up one item is decided in the portal (each item is its own
// drop zone), so the name is only a suggestion for the item's name.
//
// Body parts mirror fv-game/src/game/avatar/rigParts.js (the frames of the
// rig's qifsha.json); keep the two lists in step.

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

// Back-to-front stacking of clothing pieces (rigParts.js GARMENT_ORDER) — the
// rig's slot order in qifsha_ske.json, Head on top. Clothing is layered with
// the body parts it rides, so it shares their order; atlas frames and
// thumbnails are stacked this way.
const DRAW_ORDER = [
  "Right_Foot", "Right_Upper_Leg", "Right_Lower_Leg", "Left_Foot", "Left_Lower_Leg",
  "Left_Upper_Leg", "Right_Lower_Arm", "Torso", "Left_Lower_Arm", "Left_Upper_Arm", "Head",
];

/** "Left_Upper_Arm" -> "left_upper_arm", the body part as file names end in it. */
function partFileToken(part) {
  return part.toLowerCase();
}

const PART_BY_TOKEN = new Map(BODY_PARTS.map((p) => [partFileToken(p), p]));

const MAX_NAME_LENGTH = 40;
// Name, a hyphen, then the body part. The name may itself hold hyphens — the
// body part is whatever follows the last one.
const FILE_RE = /^([A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)*)-([A-Za-z]+(?:_[A-Za-z]+)*)\.png$/;
// The convention this replaced: "Left-upper-arm_Texas_rodeo.png".
const OLD_FILE_RE = /^([A-Za-z]+(?:-[A-Za-z]+)*)_([A-Za-z0-9_-]+)\.png$/;

/**
 * Parses "Texas_rodeo-left_upper_arm.png".
 * Returns { part, itemName } or { error }.
 * The body part is case-insensitive; the name uses underscores for spaces.
 */
function parseFileName(fileName) {
  const base = String(fileName || "").split(/[\\/]/).pop();
  const m = FILE_RE.exec(base);
  const part = m && PART_BY_TOKEN.get(m[2].toLowerCase());
  if (!part) {
    if (!/\.png$/i.test(base)) return { error: `"${base}" is not a .png file.` };
    if (/\s/.test(base)) return { error: `"${base}" contains spaces — use underscores in the name.` };
    const old = OLD_FILE_RE.exec(base);
    const oldPart = old && PART_BY_TOKEN.get(old[1].replace(/-/g, "_").toLowerCase());
    if (oldPart) return { error: `"${base}": the body part now goes last — rename it ${old[2]}-${partFileToken(oldPart)}.png` };
    if (m) return { error: `"${base}": unknown body part "${m[2]}". Use one of: ${BODY_PARTS.map(partFileToken).join(", ")}.` };
    return { error: `"${base}" doesn't follow Name-body_part.png (e.g. Texas_rodeo-left_upper_arm.png).` };
  }
  const itemName = m[1].replace(/_/g, " ");
  if (itemName.length > MAX_NAME_LENGTH) {
    return { error: `"${base}": name must be ${MAX_NAME_LENGTH} characters or fewer.` };
  }
  return { part, itemName };
}

// ── item types ───────────────────────────────────────────────────────────────
// The parts each type usually covers — suggestions only (see validateItemParts).
// required: the parts it normally has. optional: parts it may add.
// minOptional: how many of the optional parts it normally has at least.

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

// ── layering ─────────────────────────────────────────────────────────────────
// How items worn on the same body part stack — a shirt and a jacket both cover
// the torso and arms, and the jacket goes on top. Fixed by the item's type;
// creators can't change it. Bottom (closest to the skin) to top; types on one
// line share a layer, and between those the one put on later wins.
//
// Across body parts nothing here applies — that's the rig's own draw order
// (DRAW_ORDER), so a jacket sleeve on the far arm still sits behind the torso.
const LAYER_ORDER = [
  // skin
  ["tattoos/back", "tattoos/chest", "tattoos/arms", "tattoos/legs"],
  ["appearance/eyes", "appearance/nose"],
  ["appearance/eyebrows", "appearance/mouth"],
  ["appearance/beard"],
  ["accessories/nails"],
  // first layer of clothes
  ["feet/socks"],                                   // under trouser legs and shoes
  ["bottoms/pants", "bottoms/skinny", "bottoms/shorts", "bottoms/skirt"],
  ["feet/shoes", "feet/slipOns"],                   // over the trouser hem
  ["feet/boots"],                                   // trousers tucked in
  ["tops/longSleeve", "tops/shortSleeve", "tops/sleeveless", "tops/baggy"], // over the waistband
  ["onePiece/dress"],
  ["onePiece/overall"],                             // straps over a shirt
  // over clothes, under outerwear
  ["accessories/belts"],
  ["accessories/necklace"],
  // outerwear, innermost first
  ["coats/vests"],
  ["coats/hoodie"],
  ["coats/jackets"],
  // over everything worn on the body
  ["accessories/neckwear"],                         // scarves over the coat collar
  ["hands/gloves"],                                 // over the sleeve cuffs
  ["accessories/bracelets"],
  ["accessories/bags"],                             // strap across the coat
  // the head, back to front
  ["hair/short", "hair/medium", "hair/long"],       // over collars and shoulders
  ["head/horns"],
  ["head/decorations"],
  ["head/sunglasses"],
  ["head/hats"],                                    // over hair, horns and glasses
  ["head/halos"],
  // in front of the whole outfit
  ["hands/handheld"],
];

const LAYERS = new Map();
LAYER_ORDER.forEach((types, layer) => types.forEach((type) => LAYERS.set(type, layer)));

// Every item type needs a layer — fail at startup rather than guess.
for (const [category, subs] of Object.entries(CATEGORY_SUBCATEGORIES)) {
  for (const sub of subs) {
    if (!LAYERS.has(`${category}/${sub}`)) throw new Error(`itemParts: no layer for item type "${category}/${sub}"`);
  }
}

/** Where an item of this type stacks on a shared body part: higher is on top. */
function layerOf(category, subcategory) {
  return LAYERS.get(`${category}/${subcategory}`) ?? LAYERS.get("tops/longSleeve");
}

function getRule(category, subcategory) {
  return ITEM_RULES[`${category}/${subcategory}`] || null;
}

/**
 * Problems with an item made of `parts` (body-part names). Empty when valid.
 * Any non-empty set of body parts is accepted for now — ITEM_RULES only
 * suggests which parts a type usually covers (the portal shows them as hints).
 */
function validateItemParts(category, subcategory, parts) {
  if (!CATEGORY_SUBCATEGORIES[category]?.includes(subcategory)) return ["Invalid item type."];
  if (!parts.length) return ["Add at least one body-part image."];
  return [];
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
    defaultLayer: layerOf(null, null), // for a piece whose item has no type yet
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

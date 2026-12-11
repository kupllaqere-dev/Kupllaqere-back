const crypto = require("crypto");

/**
 * Quest content rules, shared by the admin editor routes
 * (schema: migrations/create_quests.sql).
 *
 * The game doesn't run quests yet — this only checks what the editor saves.
 */

const CATEGORIES = ["tutorial", "daily", "weekly", "event"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NPC_ID_RE = /^[a-z0-9_]{2,40}$/;
const OBJECTIVE_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const OBJECTIVE_TYPE_RE = /^[a-z0-9_]{1,40}$/;

const LIMITS = {
  title: 80,
  text: 1000,
  option: 60,
  objectives: 20,
  steps: 20,
  objectiveDescription: 200,
  hint: 300,
  objectiveAmount: 100000,
  prerequisites: 20,
  level: 999,
};

/** Collapses runs of spaces/tabs but keeps line breaks (dialogue can have paragraphs). */
function cleanText(value, { multiline = false } = {}) {
  if (value === undefined || value === null) return "";
  const s = String(value).replace(/\r\n?/g, "\n");
  return multiline
    ? s.split("\n").map((l) => l.replace(/[ \t]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim()
    : s.replace(/\s+/g, " ").trim();
}

function npcRef(value, label, errors) {
  if (value === undefined || value === null || value === "") return null;
  const id = String(value);
  if (!NPC_ID_RE.test(id)) errors.push(`Pick a valid ${label}.`);
  return id;
}

/**
 * Validates a quest from the editor. Returns { ok: true, value, prerequisites }
 * — a row ready to save plus the list of required quest ids — or
 * { ok: false, errors }. Image URLs are never taken from the body; only the
 * upload route sets them.
 */
function normalizeQuest(body) {
  const b = body || {};
  const errors = [];

  const category = String(b.category || "");
  if (!CATEGORIES.includes(category)) errors.push("Pick a category: tutorial, daily, weekly or event.");

  const title = cleanText(b.title);
  if (!title) errors.push("Give the quest a title.");
  if (title.length > LIMITS.title) errors.push(`The title can be at most ${LIMITS.title} characters.`);

  const startNpc = npcRef(b.start_npc_id, "starting NPC", errors);
  const endNpc = npcRef(b.end_npc_id, "ending NPC", errors);

  const minLevel = Number(b.min_level ?? 1);
  if (!Number.isInteger(minLevel) || minLevel < 1 || minLevel > LIMITS.level) {
    errors.push(`The required level must be a whole number from 1 to ${LIMITS.level}.`);
  }

  // Objectives are done in order. Each is either a single task, or a chain:
  // several steps, all of which must be done (in order) before the next
  // objective unlocks. Objectives and steps keep their ids across edits so
  // progress can be tracked against them later; ids are unique across the quest.
  const seenIds = new Set();
  const takeId = (raw) => {
    // "start" / "end" name the starting / ending NPC's conversation (lib/questImages.js).
    const ok = OBJECTIVE_ID_RE.test(String(raw || "")) && !["start", "end"].includes(String(raw)) && !seenIds.has(String(raw));
    const id = ok ? String(raw) : crypto.randomUUID();
    seenIds.add(id);
    return id;
  };

  /** One task: a whole single objective, or a step in a chain. */
  const normalizeTask = (o, label) => {
    const type = o?.type ? String(o.type) : null;
    if (type && !OBJECTIVE_TYPE_RE.test(type)) errors.push(`${label}: unknown type.`);
    const description = cleanText(o?.description);
    if (!description) errors.push(`${label}: describe what the player has to do.`);
    if (description.length > LIMITS.objectiveDescription) {
      errors.push(`${label}: the description can be at most ${LIMITS.objectiveDescription} characters.`);
    }
    const amount = Number(o?.amount ?? 1);
    if (!Number.isInteger(amount) || amount < 1 || amount > LIMITS.objectiveAmount) {
      errors.push(`${label}: the amount must be a whole number from 1 to ${LIMITS.objectiveAmount}.`);
    }
    // An NPC to go to for this task, and what they say when you do.
    const npcId = npcRef(o?.npc_id, `NPC for ${label.toLowerCase()}`, errors);
    const npcText = npcId ? cleanText(o?.npc_text, { multiline: true }) : "";
    if (npcText.length > LIMITS.text) errors.push(`${label}: what the NPC says can be at most ${LIMITS.text} characters.`);
    return { type, description, amount, npc_id: npcId, npc_text: npcText };
  };

  const rawObjectives = Array.isArray(b.objectives) ? b.objectives : [];
  if (rawObjectives.length > LIMITS.objectives) errors.push(`At most ${LIMITS.objectives} objectives.`);
  const objectives = rawObjectives.slice(0, LIMITS.objectives).map((o, i) => {
    const label = `Objective ${i + 1}`;
    const id = takeId(o?.id);
    // The hint belongs to the whole objective (chain or not): it's shown under
    // the quest title in the game's quest list while this objective is current.
    const hint = cleanText(o?.hint, { multiline: true });
    if (hint.length > LIMITS.hint) errors.push(`${label}: the hint can be at most ${LIMITS.hint} characters.`);
    if (o?.kind !== "chain") return { id, kind: "single", hint, ...normalizeTask(o, label) };

    const rawSteps = Array.isArray(o.steps) ? o.steps : [];
    if (!rawSteps.length) errors.push(`${label}: a chain needs at least one step.`);
    if (rawSteps.length > LIMITS.steps) errors.push(`${label}: at most ${LIMITS.steps} steps.`);
    const steps = rawSteps
      .slice(0, LIMITS.steps)
      .map((s, j) => ({ id: takeId(s?.id), ...normalizeTask(s, `${label}, step ${j + 1}`) }));
    return { id, kind: "chain", hint, steps };
  });

  // What the starting / ending NPC says, and the player's two answers. Only
  // kept when that NPC is set: without a starting NPC the quest just shows in
  // the quest list, without an ending NPC it's claimed from there.
  const texts = {};
  for (const [side, npc] of [["start", startNpc], ["end", endNpc]]) {
    texts[`${side}_text`] = npc ? cleanText(b[`${side}_text`], { multiline: true }) : "";
    if (texts[`${side}_text`].length > LIMITS.text) errors.push(`What an NPC says can be at most ${LIMITS.text} characters.`);
    for (const answer of ["accept", "decline"]) {
      const key = `${side}_${answer}`;
      texts[key] = npc ? cleanText(b[key]) : "";
      if (texts[key].length > LIMITS.option) errors.push(`An answer can be at most ${LIMITS.option} characters.`);
    }
  }

  const rawPrereqs = Array.isArray(b.prerequisites) ? b.prerequisites.map(String) : [];
  const prerequisites = [...new Set(rawPrereqs)];
  if (prerequisites.length > LIMITS.prerequisites) errors.push(`At most ${LIMITS.prerequisites} required quests.`);
  if (prerequisites.some((id) => !UUID_RE.test(id))) errors.push("A required quest doesn't exist.");

  if (errors.length) return { ok: false, errors: [...new Set(errors)] };
  return {
    ok: true,
    value: {
      category,
      title,
      start_npc_id: startNpc,
      end_npc_id: endNpc,
      min_level: minLevel,
      objectives,
      ...texts,
      is_active: !!b.is_active,
    },
    prerequisites,
  };
}

/**
 * Would making `questId` require `requiredIds` create a loop (A needs B, B
 * needs A)? `edges` are the current { quest_id, required_quest_id } rows.
 * Returns the id of a required quest that already (indirectly) needs this one,
 * or null.
 */
function findPrerequisiteCycle(questId, requiredIds, edges) {
  const needs = new Map();
  for (const e of edges) {
    if (e.quest_id === questId) continue; // this quest's old list is being replaced
    if (!needs.has(e.quest_id)) needs.set(e.quest_id, []);
    needs.get(e.quest_id).push(e.required_quest_id);
  }
  for (const start of requiredIds) {
    if (start === questId) return start;
    const seen = new Set();
    const stack = [start];
    while (stack.length) {
      const id = stack.pop();
      if (id === questId) return start;
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...(needs.get(id) || []));
    }
  }
  return null;
}

module.exports = { normalizeQuest, findPrerequisiteCycle, CATEGORIES, UUID_RE, LIMITS };

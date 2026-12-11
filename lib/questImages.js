/**
 * Pictures for a quest's conversations.
 *
 * Every conversation with an NPC in a quest can have its own two pictures:
 * a "portrait" (shown behind the chat box) and a "chatbox" (artwork for the
 * chat box itself). Conversations happen with:
 *   - the starting NPC   target "start" -> columns start_portrait_url / start_chatbox_url
 *   - the ending NPC     target "end"   -> columns end_portrait_url / end_chatbox_url
 *   - an objective's or a chain step's NPC, target = that task's id
 *                                       -> npc_portrait_url / npc_chatbox_url inside objectives
 *
 * A picture only exists while its conversation has an NPC: clearing the NPC
 * drops its pictures. Image URLs are never taken from the editor's form —
 * only the upload route sets them; saving the form carries them over.
 */

const KINDS = {
  portrait: { trim: true, maxSide: 1200 },
  chatbox: { trim: false, maxSide: 1800 },
};
const SIDES = ["start", "end"];

const sideColumn = (side, kind) => `${side}_${kind}_url`;
const taskField = (kind) => `npc_${kind}_url`;

/** Every task (single objective or chain step) in a list of objectives. */
function tasksOf(objectives) {
  return (objectives || []).flatMap((o) => (o.kind === "chain" ? o.steps || [] : [o]));
}

/** Every picture a quest has: [{ target, kind, url }]. */
function listImages(quest) {
  const out = [];
  for (const kind of Object.keys(KINDS)) {
    for (const side of SIDES) {
      const url = quest?.[sideColumn(side, kind)];
      if (url) out.push({ target: side, kind, url });
    }
    for (const t of tasksOf(quest?.objectives)) {
      if (t[taskField(kind)]) out.push({ target: t.id, kind, url: t[taskField(kind)] });
    }
  }
  return out;
}

/**
 * `value` (a freshly validated quest, no pictures) with the pictures `old`
 * already had, for every conversation that still has an NPC.
 */
function carryImages(old, value) {
  const next = { ...value };
  for (const kind of Object.keys(KINDS)) {
    for (const side of SIDES) {
      next[sideColumn(side, kind)] = next[`${side}_npc_id`] ? old?.[sideColumn(side, kind)] || null : null;
    }
  }
  const oldTasks = new Map(tasksOf(old?.objectives).map((t) => [t.id, t]));
  const carry = (t) => {
    const before = oldTasks.get(t.id);
    const withImages = { ...t };
    for (const kind of Object.keys(KINDS)) {
      const url = t.npc_id && before ? before[taskField(kind)] : null;
      if (url) withImages[taskField(kind)] = url;
      else delete withImages[taskField(kind)];
    }
    return withImages;
  };
  next.objectives = (value.objectives || []).map((o) =>
    o.kind === "chain" ? { ...o, steps: (o.steps || []).map(carry) } : carry(o)
  );
  return next;
}

/** The picture currently in a slot, or undefined if the slot doesn't exist / has no NPC. */
function imageAt(quest, target, kind) {
  if (!KINDS[kind]) return undefined;
  if (SIDES.includes(target)) return quest[`${target}_npc_id`] ? quest[sideColumn(target, kind)] || null : undefined;
  const task = tasksOf(quest.objectives).find((t) => t.id === target);
  return task?.npc_id ? task[taskField(kind)] || null : undefined;
}

/**
 * The update that puts `url` (or null to clear) into a slot, or null when the
 * slot doesn't exist or its conversation has no NPC.
 */
function imagePatch(quest, target, kind, url) {
  if (imageAt(quest, target, kind) === undefined) return null;
  if (SIDES.includes(target)) return { [sideColumn(target, kind)]: url };
  const set = (t) => {
    if (t.id !== target) return t;
    const next = { ...t };
    if (url) next[taskField(kind)] = url;
    else delete next[taskField(kind)];
    return next;
  };
  return {
    objectives: quest.objectives.map((o) => (o.kind === "chain" ? { ...o, steps: o.steps.map(set) } : set(o))),
  };
}

module.exports = { KINDS, SIDES, listImages, carryImages, imageAt, imagePatch };

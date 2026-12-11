const supabase = require("./supabase");
const { getPlayerPresence } = require("./realtime");
const { ID_RE } = require("./npcs");

/**
 * The NPCs in the world and what they say when clicked.
 *
 * The roster is small and read on every map load and every click, so it is
 * cached in memory. The admin editor calls invalidate() after each change;
 * otherwise the cache refreshes itself after TTL_MS, so a hand edit in the
 * Supabase dashboard shows up within a minute without a restart.
 */

const TTL_MS = 60_000;

let cached = null;
let cachedAt = 0;
let inflight = null;

function invalidate() {
  cached = null;
  cachedAt = 0;
}

async function loadNpcs() {
  if (cached && Date.now() - cachedAt < TTL_MS) return cached;
  if (!inflight) {
    inflight = supabase
      .from("npcs")
      .select("*")
      .then(({ data, error }) => {
        if (error) throw new Error(`Failed to load NPCs — ${error.message}`);
        cached = new Map(data.map((n) => [n.id, n]));
        cachedAt = Date.now();
        return cached;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/** The NPCs Phaser should spawn (all active ones; the client filters by map). */
async function listNpcs() {
  const npcs = await loadNpcs();
  return [...npcs.values()]
    .filter((n) => n.is_active)
    .map((n) => ({
      id: n.id,
      name: n.name,
      title: n.title,
      mapId: n.map_id,
      x: Number(n.x),
      y: Number(n.y),
      sign: n.sign,
      image: n.image_url || null,
      portrait: n.portrait_url || null,
      imageHeight: n.image_height || 240,
      flip: !!n.flip,
    }));
}

/** One of the NPC's lines at random (null when it has none). */
function randomLine(npc) {
  const lines = (npc?.idle_lines || []).filter(Boolean);
  return lines.length ? lines[Math.floor(Math.random() * lines.length)] : null;
}

/**
 * The player clicked an NPC: after checking they are really on its map,
 * returns { ok, npc, text } — its name plate, portrait and a random line.
 */
async function openNpcDialogue(userId, npcId) {
  const fail = (status, message) => ({ ok: false, status, message });
  if (!ID_RE.test(String(npcId))) return fail(404, "Unknown NPC.");
  const npc = (await loadNpcs()).get(npcId);
  if (!npc || !npc.is_active) return fail(404, "Unknown NPC.");

  const presence = getPlayerPresence(userId);
  if (!presence) return fail(409, "Join the game world to talk to NPCs.");
  if (presence.map !== npc.map_id) return fail(403, `${npc.name} isn't here.`);

  return {
    ok: true,
    npc: {
      id: npc.id,
      name: npc.name,
      title: npc.title,
      // The dialogue portrait if one was uploaded, otherwise the in-game picture.
      image: npc.portrait_url || npc.image_url || null,
    },
    text: randomLine(npc),
  };
}

module.exports = { listNpcs, openNpcDialogue, invalidate, randomLine };

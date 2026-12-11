const test = require("node:test");
const assert = require("node:assert/strict");
const { listImages, carryImages, imageAt, imagePatch } = require("../lib/questImages");
const { normalizeQuest } = require("../lib/quests");

const saved = {
  start_npc_id: "luna",
  end_npc_id: "aria",
  start_portrait_url: "S-P",
  start_chatbox_url: null,
  end_portrait_url: null,
  end_chatbox_url: "E-C",
  objectives: [
    { id: "o1", kind: "single", npc_id: "luna", npc_portrait_url: "O1-P" },
    { id: "c1", kind: "chain", steps: [
      { id: "s1", npc_id: "aria", npc_chatbox_url: "S1-C" },
      { id: "s2", npc_id: null },
    ] },
  ],
};

test("lists every picture with its conversation", () => {
  assert.deepEqual(
    listImages(saved).map((i) => `${i.target}:${i.kind}=${i.url}`).sort(),
    ["end:chatbox=E-C", "o1:portrait=O1-P", "s1:chatbox=S1-C", "start:portrait=S-P"]
  );
});

test("saving carries pictures over, and drops them where the NPC is gone", () => {
  const value = {
    start_npc_id: "luna",
    end_npc_id: null, // ending NPC removed
    objectives: [
      { id: "o1", kind: "single", npc_id: null }, // NPC removed
      { id: "c1", kind: "chain", steps: [{ id: "s1", npc_id: "aria" }, { id: "s3", npc_id: "luna" }] },
    ],
  };
  const next = carryImages(saved, value);
  assert.equal(next.start_portrait_url, "S-P");
  assert.equal(next.end_chatbox_url, null);
  assert.equal("npc_portrait_url" in next.objectives[0], false);
  assert.equal(next.objectives[1].steps[0].npc_chatbox_url, "S1-C");
  assert.equal("npc_portrait_url" in next.objectives[1].steps[1], false, "a new step has no pictures yet");
  assert.deepEqual(listImages(next).map((i) => i.url).sort(), ["S-P", "S1-C"]);
});

test("a new quest starts with no pictures", () => {
  const next = carryImages(null, { start_npc_id: "luna", end_npc_id: null, objectives: [{ id: "o1", kind: "single", npc_id: "luna" }] });
  assert.equal(listImages(next).length, 0);
});

test("picture slots only exist where there is an NPC", () => {
  assert.equal(imageAt(saved, "start", "portrait"), "S-P");
  assert.equal(imageAt(saved, "start", "chatbox"), null);
  assert.equal(imageAt(saved, "s1", "chatbox"), "S1-C");
  assert.equal(imageAt(saved, "s2", "portrait"), undefined, "no NPC on that step");
  assert.equal(imageAt(saved, "nope", "portrait"), undefined);
  assert.equal(imageAt(saved, "start", "banner"), undefined);
  assert.equal(imagePatch(saved, "s2", "portrait", "x"), null);
});

test("patches set or clear one picture without touching the rest", () => {
  assert.deepEqual(imagePatch(saved, "end", "portrait", "NEW"), { end_portrait_url: "NEW" });
  const patch = imagePatch(saved, "s1", "chatbox", null);
  assert.equal("npc_chatbox_url" in patch.objectives[1].steps[0], false);
  assert.equal(patch.objectives[0].npc_portrait_url, "O1-P");
  const set = imagePatch(saved, "o1", "chatbox", "O1-C");
  assert.equal(set.objectives[0].npc_chatbox_url, "O1-C");
  assert.equal(set.objectives[0].npc_portrait_url, "O1-P");
});

test("the editor can't sneak picture URLs in, or take the start/end ids", () => {
  const res = normalizeQuest({
    category: "daily",
    title: "x",
    start_npc_id: "luna",
    start_portrait_url: "https://evil",
    objectives: [{ id: "start", description: "a", npc_id: "luna", npc_portrait_url: "https://evil" }],
  });
  assert.equal(res.ok, true);
  assert.equal("start_portrait_url" in res.value, false);
  assert.equal("npc_portrait_url" in res.value.objectives[0], false);
  assert.notEqual(res.value.objectives[0].id, "start");
});

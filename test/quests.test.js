const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeQuest, findPrerequisiteCycle } = require("../lib/quests");

const A = "00000000-0000-0000-0000-00000000000a";
const B = "00000000-0000-0000-0000-00000000000b";
const C = "00000000-0000-0000-0000-00000000000c";

const valid = (over = {}) => ({
  category: "tutorial",
  title: "  Meet   Luna ",
  start_npc_id: "luna",
  end_npc_id: "",
  min_level: 3,
  objectives: [{ id: "obj1", type: null, description: " Say hi ", amount: "2", hint: " Luna is in the Garden. ", npc_id: "luna", npc_text: "Oh, hi!" }],
  start_text: "Hello there!\r\n\r\n\r\n\r\nCould you   help me?",
  start_accept: " Sure! ",
  start_decline: "Not now.",
  end_text: "Thank you!",
  end_accept: "Here you go!",
  end_decline: "Not yet.",
  prerequisites: [A, A],
  is_active: true,
  portrait_url: "https://evil.example/x.webp",
  ...over,
});

test("a valid quest normalises", () => {
  const res = normalizeQuest(valid());
  assert.equal(res.ok, true);
  assert.equal(res.value.title, "Meet Luna");
  assert.equal(res.value.end_npc_id, null);
  assert.equal(res.value.start_accept, "Sure!");
  assert.equal(res.value.start_text, "Hello there!\n\nCould you help me?");
  assert.deepEqual(res.value.objectives, [
    { id: "obj1", kind: "single", hint: "Luna is in the Garden.", type: null, description: "Say hi", amount: 2, npc_id: "luna", npc_text: "Oh, hi!" },
  ]);
  assert.deepEqual(res.prerequisites, [A]);
  assert.equal("portrait_url" in res.value, false, "image URLs only come from the upload route");
});

test("objectives without an id get a fresh one; duplicate ids are replaced", () => {
  const res = normalizeQuest(valid({ objectives: [{ description: "a" }, { id: "x", description: "b" }, { id: "x", description: "c" }] }));
  assert.equal(res.ok, true);
  const ids = res.value.objectives.map((o) => o.id);
  assert.equal(new Set(ids).size, 3);
  assert.equal(ids[1], "x");
  assert.equal(res.value.objectives[0].amount, 1);
});

test("bad input is refused with every reason", () => {
  const res = normalizeQuest({
    category: "monthly",
    title: "",
    start_npc_id: "Not An Id!",
    min_level: 0,
    objectives: [{ description: "", amount: 0 }],
    start_accept: "x".repeat(61),
    prerequisites: ["nope"],
  });
  assert.equal(res.ok, false);
  const all = res.errors.join("\n");
  for (const bit of ["category", "title", "starting NPC", "level", "Objective 1: describe", "Objective 1: the amount", "answer", "required quest"]) {
    assert.match(all, new RegExp(bit), `expected an error about ${bit}`);
  }
});

test("prerequisite loops are caught, including indirect ones", () => {
  // B needs A, C needs B.
  const edges = [
    { quest_id: B, required_quest_id: A },
    { quest_id: C, required_quest_id: B },
  ];
  assert.equal(findPrerequisiteCycle(A, [C], edges), C, "A needing C would loop A -> C -> B -> A");
  assert.equal(findPrerequisiteCycle(A, [B], edges), B);
  assert.equal(findPrerequisiteCycle(C, [A], edges), null, "C needing A too is fine");
  assert.equal(findPrerequisiteCycle(A, [A], edges), A, "a quest can't need itself");
  // Replacing B's own list: B used to need A; now B needs C — C needs B, so that loops.
  assert.equal(findPrerequisiteCycle(B, [C], edges), C);
  // ...but B's old edge (B needs A) is ignored, so A needing B is checked against the new list only.
  assert.equal(findPrerequisiteCycle(B, [], edges), null);
});

test("without a starting / ending NPC their lines and answers are dropped", () => {
  const res = normalizeQuest(valid({ start_npc_id: null, end_npc_id: "" }));
  assert.equal(res.ok, true);
  assert.equal(res.value.start_npc_id, null);
  for (const key of ["start_text", "start_accept", "start_decline", "end_text", "end_accept", "end_decline"]) {
    assert.equal(res.value[key], "", key);
  }
});

test("an objective's NPC line is only kept when it has an NPC", () => {
  const res = normalizeQuest(valid({ objectives: [{ description: "Look around", npc_id: "", npc_text: "orphaned" }] }));
  assert.equal(res.ok, true);
  assert.equal(res.value.objectives[0].npc_id, null);
  assert.equal(res.value.objectives[0].npc_text, "");
  assert.equal(res.value.objectives[0].hint, "");
  const bad = normalizeQuest(valid({ objectives: [{ description: "x", npc_id: "Bad Id", hint: "h".repeat(301) }] }));
  assert.equal(bad.ok, false);
  const all = bad.errors.join(" | ");
  assert.match(all, /NPC for objective 1/);
  assert.match(all, /hint/);
});

test("a chain objective keeps its steps, each a full task with unique ids", () => {
  const res = normalizeQuest(valid({
    objectives: [
      { id: "c1", kind: "chain", description: "ignored", hint: " Start with Luna ", steps: [
        { id: "s1", description: "Talk to Luna", npc_id: "luna", npc_text: "Hi!" },
        { id: "c1", description: "Water flowers", amount: 3, npc_id: "", npc_text: "dropped" },
      ] },
      { id: "o2", description: "Come back" },
    ],
  }));
  assert.equal(res.ok, true, res.errors?.join(" | "));
  const [chain, single] = res.value.objectives;
  assert.equal(chain.kind, "chain");
  assert.equal(chain.hint, "Start with Luna");
  assert.equal("description" in chain, false, "a chain has no name of its own");
  assert.equal("hint" in chain.steps[0], false, "steps have no hint — the objective does");
  assert.equal(chain.steps.length, 2);
  assert.equal(chain.steps[0].npc_id, "luna");
  assert.equal(chain.steps[1].amount, 3);
  assert.equal(chain.steps[1].npc_text, "");
  assert.notEqual(chain.steps[1].id, "c1", "a step can't reuse its chain's id");
  assert.equal(single.kind, "single");
});

test("a chain needs at least one valid step", () => {
  const res = normalizeQuest(valid({ objectives: [{ kind: "chain", steps: [] }, { kind: "chain", steps: [{ description: "" }] }] }));
  assert.equal(res.ok, false);
  const all = res.errors.join(" | ");
  assert.match(all, /Objective 1: a chain needs at least one step/);
  assert.match(all, /Objective 2, step 1: describe/);
});

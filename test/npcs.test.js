const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeNpc, slugify } = require("../lib/npcs");

test("slugify makes a usable NPC id", () => {
  assert.equal(slugify("Old Man Willow!"), "old_man_willow");
  assert.equal(slugify("  Zoë  "), "zoe");
});

test("a valid NPC normalises; lines are trimmed and blanks dropped", () => {
  const res = normalizeNpc(
    { name: " Luna ", map_id: "garden", x: 0.54321, y: 0.6, image_height: "260", idle_lines: ["  Hi there!  ", "", "   "], image_url: "https://evil" },
    { idFromPath: "luna" }
  );
  assert.equal(res.ok, true);
  assert.equal(res.value.name, "Luna");
  assert.equal(res.value.x, 0.5432);
  assert.equal(res.value.image_height, 260);
  assert.deepEqual(res.value.idle_lines, ["Hi there!"]);
  assert.equal("image_url" in res.value, false, "the image is only ever set by the upload route");
});

test("bad NPC input is refused with every reason", () => {
  const res = normalizeNpc({ name: "", map_id: "moon", x: 2, image_height: 5, idle_lines: ["x".repeat(400)] }, { idFromPath: "Bad Id" });
  assert.equal(res.ok, false);
  assert.equal(res.errors.length, 6);
});

test("an NPC says one of its own lines, or nothing when it has none", () => {
  // npcRoster pulls in the Supabase client, which needs its env vars to load.
  process.env.SUPABASE_URL ||= "http://localhost";
  process.env.SUPABASE_SERVICE_KEY ||= "test";
  const { randomLine } = require("../lib/npcRoster");
  const lines = ["Hello!", "Nice weather."];
  for (let i = 0; i < 20; i += 1) assert.ok(lines.includes(randomLine({ idle_lines: lines })));
  assert.equal(randomLine({ idle_lines: [] }), null);
  assert.equal(randomLine(null), null);
});

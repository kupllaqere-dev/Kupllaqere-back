const { countedInventory } = require("./countedInventory");

/**
 * Per-player seed counts (table: seed_inventory — see
 * migrations/create_seed_inventory.sql). The compare-and-set machinery that
 * moves the counts lives in lib/countedInventory.js, shared with consumables.
 */
const seeds = countedInventory({ table: "seed_inventory", keyColumn: "seed_id" });

module.exports = {
  listSeeds: seeds.list,
  adjustSeed: seeds.adjust,
  grantSeed: seeds.grant,
  spendSeed: seeds.spend,
};

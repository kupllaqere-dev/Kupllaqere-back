const { countedInventory } = require("./countedInventory");

/**
 * Consumables: one-shot items a player buys in the shop and then spends from
 * the Collectibles bag, alongside seeds. One row per (player, item) holding a
 * count — see migrations/create_consumables.sql.
 *
 * The catalogue is code rather than data, the way seeds are (lib/seeds.js):
 * each entry's behaviour has to be implemented somewhere anyway, so there is
 * nothing to gain from a row an admin could add that nothing knows how to use.
 */

const CATALOGUE = [
  {
    id: "name_change",
    name: "Name Change",
    icon: "📝",
    cost: 20,
    currency: "gems", // Lis
    description:
      "Changes your display name once. Use it from your Collectibles bag.",
  },
  // Used from the Collectibles bag (or the Mine's panel) through
  // POST /api/consumables/use; the effect lives in lib/mining.js.
  {
    id: "miner_tonic",
    name: "Miner's Tonic",
    icon: "⚗️",
    cost: 10,
    currency: "gems", // Lis
    description: "Clears every Mining Fatigue stack at once, so the Mine pays in full again.",
  },
  // Farm buffs, sold by the gardener on the Farm rather than in the shop
  // (`vendor`), and mixed into a plot at sowing time rather than "used" from
  // the bag. Their effects live in lib/farm.js.
  {
    id: "fertilizer",
    name: "Fertilizer",
    icon: "🪱",
    cost: 5,
    currency: "gems", // Lis
    vendor: "farm",
    usable: false,
    description: "Mix it in when you sow a plot and the plant grows 50% faster.",
  },
  {
    id: "protection_potion",
    name: "Protection Potion",
    icon: "🧪",
    cost: 10,
    currency: "gems", // Lis
    vendor: "farm",
    usable: false,
    description: "Pour it on when you sow a plot and nobody else can destroy the plant.",
  },
  // Trophies granted by lib/vials.js when a Nectar/Lis vial fills — not sold
  // in the shop and nothing happens when "used", so both are flagged off.
  {
    id: "nectar_vial",
    name: "Vial of Nectar",
    icon: "🍯",
    description: "A keepsake for filling a vial of Nectar.",
    purchasable: false,
    usable: false,
  },
  {
    id: "lis_vial",
    name: "Vial of Lis",
    icon: "💧",
    description: "A keepsake for filling a vial of Lis.",
    purchasable: false,
    usable: false,
  },
];

const BY_ID = new Map(CATALOGUE.map((c) => [c.id, c]));

/** The catalogue entry for `id`, or undefined if nothing sells under that id. */
const find = (id) => BY_ID.get(id);

const store = countedInventory({ table: "consumables", keyColumn: "item_id" });

module.exports = {
  CATALOGUE,
  find,
  listConsumables: store.list,
  grantConsumable: store.grant,
  spendConsumable: store.spend,
};

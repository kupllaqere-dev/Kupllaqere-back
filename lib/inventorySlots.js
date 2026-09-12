/**
 * Capacity of the *clothing* inventory — the wardrobe the store fills
 * (table: inventory). Seeds and crops live in their own bag
 * (lib/seedInventory.js) and never count against these slots.
 *
 * The column is profiles.inventory_slots; see
 * migrations/add_inventory_slots.sql for the range check and the RPC that
 * sells an expansion atomically.
 */

/** Every account starts here, and can never fall below it. */
const START = 100;

/** Hard ceiling: nine expansions past START. */
const MAX = 1000;

/** The one expansion the shop's Account tab sells: +100 slots for 50 Lis. */
const PACK = { amount: 100, cost: 50, currency: "gems" };

/** profiles.inventory_slots, defaulted for rows written before the column existed. */
function slotsOf(profile) {
  const slots = profile?.inventory_slots;
  return Number.isFinite(slots) ? slots : START;
}

module.exports = { START, MAX, PACK, slotsOf };

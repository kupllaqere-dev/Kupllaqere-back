/**
 * The shop's real-money catalogue: Lis top-ups and membership.
 *
 * Prices live here rather than in the client because they are what a payment
 * provider will eventually be charged against — the server has to be the one
 * that says what a product costs, or a client could name its own price. The
 * client only renders what this hands it.
 *
 * Amounts are in cents of `CURRENCY` so nothing has to survive a round trip
 * through a float. Nothing here is purchasable yet: there is no payment
 * provider wired up, so the shop renders the catalogue and stops at checkout.
 */

const CURRENCY = "EUR";

/** Lis top-ups, smallest first — the Lis tab renders them in this order. */
const LIS_PACKS = [
  { id: "lis_200",  lis: 200,  priceCents: 499 },
  { id: "lis_450",  lis: 450,  priceCents: 999 },
  { id: "lis_1000", lis: 1000, priceCents: 1999 },
  { id: "lis_3000", lis: 3000, priceCents: 4999 },
  { id: "lis_7000", lis: 7000, priceCents: 9999 },
];

/** The single membership product. Perks are still to be decided. */
const MEMBERSHIP = {
  id: "membership",
  name: "Membership",
  priceCents: 699,
};

module.exports = { CURRENCY, LIS_PACKS, MEMBERSHIP };

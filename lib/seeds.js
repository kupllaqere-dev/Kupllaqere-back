/**
 * Seed catalogue — the authority for what drops in the Garden, how often, and
 * what a grown plant pays out.
 *
 * The client keeps a matching list in fv-game/src/game/PlanterSystem.js for the
 * art (emoji) and for showing the payout before you plant, but the payout that
 * actually lands in the player's balance is the one here. The two lists must
 * stay in sync — an id the client doesn't know renders as a blank pickup, and
 * one the server doesn't know can never drop.
 */
const SEEDS = [
  { id: "sunflower", name: "Sunflower", rarity: "common",    weight: 20, reward: { type: "coins", amount: 500 } },
  { id: "tulip",     name: "Tulip",     rarity: "common",    weight: 20, reward: { type: "coins", amount: 500 } },
  { id: "mint",      name: "Mint",      rarity: "common",    weight: 20, reward: { type: "xp",    amount: 5000 } },
  { id: "chamomile", name: "Chamomile", rarity: "common",    weight: 20, reward: { type: "xp",    amount: 5000 } },
  { id: "rose",      name: "Rose",      rarity: "uncommon",  weight: 14, reward: { type: "coins", amount: 1200 } },
  { id: "sage",      name: "Sage",      rarity: "rare",      weight: 5,  reward: { type: "xp",    amount: 400 } },
  { id: "mandrake",  name: "Mandrake",  rarity: "legendary", weight: 1,  reward: { type: "xp",    amount: 1500 } },
];

const SEED_IDS = new Set(SEEDS.map((s) => s.id));
const TOTAL_WEIGHT = SEEDS.reduce((sum, s) => sum + s.weight, 0);

function isSeedId(value) {
  return typeof value === "string" && SEED_IDS.has(value);
}

/**
 * Weighted pick. The weights above sum to 100, so each is already a
 * percentage: any one common 20%, the four commons together 80%, a Rose 14%,
 * Sage 5%, and a Mandrake once in a hundred.
 */
function rollSeed() {
  let roll = Math.random() * TOTAL_WEIGHT;
  for (const seed of SEEDS) {
    roll -= seed.weight;
    if (roll < 0) return seed;
  }
  return SEEDS[0];
}

function getSeed(seedId) {
  return SEEDS.find((s) => s.id === seedId) || null;
}

module.exports = { SEEDS, isSeedId, getSeed, rollSeed };

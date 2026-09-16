/**
 * What one player can buy another: ten trinkets and the two memberships.
 *
 * Prices are in Lis (the `gems` column) and live here rather than in the client
 * for the same reason lib/shopCatalogue.js does — the server has to be the one
 * that says what something costs, or a client could name its own price. The
 * gift tab renders whatever GET /api/gifts/catalogue hands it.
 *
 * `id` is what a sent gift row stores, so an id is permanent: renaming a gift
 * is fine, re-using an id for a different gift would rewrite history on every
 * profile that ever received the old one.
 */

/** Trinkets, cheapest first — the gift grid renders them in this order. */
const GIFTS = [
  { id: "rose",      name: "Rose",        icon: "🌹", price: 5   },
  { id: "cupcake",   name: "Cupcake",     icon: "🧁", price: 10  },
  { id: "balloon",   name: "Balloon",     icon: "🎈", price: 20  },
  { id: "teddy",     name: "Teddy Bear",  icon: "🧸", price: 30  },
  { id: "chocolate", name: "Chocolates",  icon: "🍫", price: 45  },
  { id: "bouquet",   name: "Bouquet",     icon: "💐", price: 60  },
  { id: "perfume",   name: "Perfume",     icon: "🧴", price: 80  },
  { id: "cake",      name: "Cake",        icon: "🎂", price: 100 },
  { id: "crown",     name: "Crown",       icon: "👑", price: 130 },
  { id: "diamond",   name: "Diamond",     icon: "💎", price: 175 },
];

/**
 * The two memberships, gifted as one month each. `tier` ranks them: gifting a
 * higher tier over a lower one upgrades the recipient, the other way round only
 * adds time (see the send_gift function in migrations/create_gifts.sql).
 */
const MEMBERSHIP_DAYS = 30;

const MEMBERSHIPS = [
  {
    id: "membership_vip",
    name: "VIP Membership",
    icon: "🌟",
    price: 200,
    tier: "vip",
    days: MEMBERSHIP_DAYS,
    blurb: "One month of VIP.",
  },
  {
    id: "membership_elite",
    name: "Elite Membership",
    icon: "👑",
    price: 500,
    tier: "elite",
    days: MEMBERSHIP_DAYS,
    blurb: "One month of Elite.",
  },
];

const BY_ID = new Map([...GIFTS, ...MEMBERSHIPS].map((p) => [p.id, p]));

/** The product a client asked for, or undefined — never trust the posted price. */
function find(id) {
  return BY_ID.get(id);
}

/** True for the two membership products, which also move profile columns. */
function isMembership(product) {
  return !!product?.tier;
}

module.exports = { GIFTS, MEMBERSHIPS, MEMBERSHIP_DAYS, find, isMembership };

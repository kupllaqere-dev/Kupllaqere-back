-- ── seed_inventory ────────────────────────────────────────
-- Seeds a player has picked up in the Garden and can sow in the Farm planter.
-- One row per (player, seed kind); the seed kinds themselves are code, not
-- data — see lib/seeds.js.
CREATE TABLE seed_inventory (
  user_id    UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  seed_id    TEXT NOT NULL,
  count      INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (user_id, seed_id)
);

CREATE INDEX seed_inventory_user_id_idx ON seed_inventory (user_id);

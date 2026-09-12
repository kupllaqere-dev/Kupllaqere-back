-- ============================================================
-- Per-player farms
-- Run this in the Supabase SQL editor.
--
-- Every player owns one planter bed. A plot holds a seed and the moment it was
-- sown; ripeness is derived from that timestamp rather than stored, so crops
-- keep growing while the player is offline and nothing has to tick in the
-- background. Harvesting deletes the row.
-- ============================================================

-- ── farms ─────────────────────────────────────────────────
-- One row per player: the bed itself, and the name on its plaque.
CREATE TABLE IF NOT EXISTS farms (
  user_id    UUID PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  name       TEXT NOT NULL DEFAULT 'PLANTER' CHECK (char_length(name) <= 24),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ── farm_plots ────────────────────────────────────────────
-- One row per *occupied* plot. An empty plot is simply the absence of a row,
-- so the primary key is what stops two seeds landing in the same spot.
-- plot_index is the 5x5 bed read left-to-right, back-to-front (see COLS/ROWS
-- in fv-game/src/game/PlanterSystem.js).
CREATE TABLE IF NOT EXISTS farm_plots (
  user_id    UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  plot_index SMALLINT NOT NULL CHECK (plot_index BETWEEN 0 AND 24),
  seed_id    TEXT NOT NULL,
  planted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, plot_index)
);

CREATE INDEX IF NOT EXISTS farm_plots_user_id_idx ON farm_plots (user_id);

-- ── profiles.xp ───────────────────────────────────────────
-- XP earned toward the *current* level, so this can be added to accounts that
-- already carry a level without demoting anyone. The server rolls it over into
-- profiles.level using the level curve in lib/xp.js. INTEGER is enough because
-- this only ever holds progress within one level, and the most expensive level
-- on the curve costs 300,000,000 — well inside int4. Lifetime XP (~5.4e9) would
-- need BIGINT, so store that in its own column if it is ever needed.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS xp INTEGER NOT NULL DEFAULT 0;

-- Row level security: the Express backend uses the service_role key, which
-- bypasses RLS, and nothing else touches these tables. Enabling RLS with no
-- policies keeps them closed to anon/authenticated clients, matching the rest
-- of the schema.
ALTER TABLE farms      ENABLE ROW LEVEL SECURITY;
ALTER TABLE farm_plots ENABLE ROW LEVEL SECURITY;
-- Same for the seed bag, which create_seed_inventory.sql left open.
ALTER TABLE seed_inventory ENABLE ROW LEVEL SECURITY;

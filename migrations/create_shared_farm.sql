-- ============================================================
-- Shared Farm
-- Run this in the Supabase SQL editor, after create_farms.sql and
-- create_consumables.sql.
--
-- The Farm is a public map now: its three 5x3 beds are one set of plots that
-- every player sows into, rather than a private copy each. A plot belongs to
-- whoever planted it — only they can harvest it, and anyone else may destroy
-- it unless it was sown with a Protection Potion.
--
-- plot_index runs straight through the beds: 0-14 is the first, 15-29 the
-- second, 30-44 the third. (shared_farm_shelf.sql later widens it to 0-59
-- for the 10x6 greenhouse shelf.)
--
-- The old per-player farm_plots table is left in place but no longer read.
-- ============================================================

CREATE TABLE IF NOT EXISTS shared_farm_plots (
  -- One row per *occupied* plot. The primary key is what stops two players
  -- sowing into the same spot at once.
  plot_index SMALLINT PRIMARY KEY CHECK (plot_index BETWEEN 0 AND 44),
  user_id    UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  seed_id    TEXT NOT NULL,
  planted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Stored rather than derived: Fertilizer shortens it, so it differs per plot.
  ready_at   TIMESTAMPTZ NOT NULL,
  fertilized BOOLEAN NOT NULL DEFAULT FALSE,
  -- Sown with a Protection Potion: nobody but the owner can remove it.
  shielded   BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS shared_farm_plots_user_id_idx ON shared_farm_plots (user_id);

-- Only the Express backend (service_role, which bypasses RLS) touches this.
ALTER TABLE shared_farm_plots ENABLE ROW LEVEL SECURITY;

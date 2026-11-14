-- ============================================================
-- Shared Farm: greenhouse shelf
-- Run this in the Supabase SQL editor, after create_shared_farm.sql.
--
-- The Farm's three 5x3 beds are replaced by one shelf of pots, 10 wide and
-- 6 high. plot_index now runs 0-59, row by row from the top-left (see
-- PLOT_COUNT in lib/farm.js and COLS/ROWS in
-- fv-game/src/game/PlanterSystem.js).
--
-- Plants sown into the old beds keep their index, so they reappear in the
-- shelf's top rows and grow on as before.
-- ============================================================

ALTER TABLE shared_farm_plots DROP CONSTRAINT IF EXISTS shared_farm_plots_plot_index_check;
ALTER TABLE shared_farm_plots
  ADD CONSTRAINT shared_farm_plots_plot_index_check CHECK (plot_index BETWEEN 0 AND 59);

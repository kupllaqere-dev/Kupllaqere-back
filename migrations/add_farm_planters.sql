-- ============================================================
-- Extra planters on the Farm
-- Run this in the Supabase SQL editor, after create_farms.sql.
--
-- A farm now has three 5x5 beds side by side. The first is free; the other
-- two are bought with Lis (profiles.gems), in order. plot_index keeps
-- numbering straight through the beds — 0-24 is the first, 25-49 the second,
-- 50-74 the third (see PLOTS_PER_PLANTER in lib/farm.js).
-- ============================================================

-- How many beds the player has opened, counting the free one.
ALTER TABLE farms
  ADD COLUMN IF NOT EXISTS unlocked_planters SMALLINT NOT NULL DEFAULT 1
  CHECK (unlocked_planters BETWEEN 1 AND 3);

-- Widen the plot range to cover all three beds.
ALTER TABLE farm_plots DROP CONSTRAINT IF EXISTS farm_plots_plot_index_check;
ALTER TABLE farm_plots
  ADD CONSTRAINT farm_plots_plot_index_check CHECK (plot_index BETWEEN 0 AND 74);

-- Opens bed `p_planter` (2 or 3) for `p_cost` Lis. The profile and farm rows
-- are both locked, so the balance check, the charge and the unlock are one
-- step, and beds can only be opened in order — a double click can't pay twice
-- for the same bed.
CREATE OR REPLACE FUNCTION unlock_farm_planter(
  p_user_id UUID,
  p_planter SMALLINT,
  p_cost    INTEGER
) RETURNS JSON AS $$
DECLARE
  v_gems     INTEGER;
  v_unlocked SMALLINT;
BEGIN
  SELECT gems INTO v_gems
    FROM profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN json_build_object('ok', false, 'reason', 'not_found');
  END IF;

  INSERT INTO farms (user_id) VALUES (p_user_id) ON CONFLICT (user_id) DO NOTHING;
  SELECT unlocked_planters INTO v_unlocked
    FROM farms WHERE user_id = p_user_id FOR UPDATE;

  IF p_planter <> v_unlocked + 1 THEN
    RETURN json_build_object('ok', false, 'reason', 'out_of_order',
                             'unlocked', v_unlocked, 'gems', v_gems);
  END IF;
  IF v_gems < p_cost THEN
    RETURN json_build_object('ok', false, 'reason', 'insufficient_gems',
                             'unlocked', v_unlocked, 'gems', v_gems);
  END IF;

  UPDATE profiles SET gems = gems - p_cost
   WHERE id = p_user_id
   RETURNING gems INTO v_gems;

  UPDATE farms SET unlocked_planters = p_planter
   WHERE user_id = p_user_id;

  RETURN json_build_object('ok', true, 'unlocked', p_planter, 'gems', v_gems);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

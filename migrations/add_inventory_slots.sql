-- ── Clothing inventory capacity ──────────────────────────────────────────────
-- How many store items a player can hold at once. Seeds and crops have their
-- own bag (seed_inventory) and are deliberately not counted here.
-- Mirrored in lib/inventorySlots.js — keep the bounds in step.
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS inventory_slots INTEGER NOT NULL DEFAULT 100;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'inventory_slots_range'
  ) THEN
    ALTER TABLE profiles
      ADD CONSTRAINT inventory_slots_range
      CHECK (inventory_slots BETWEEN 100 AND 1000);
  END IF;
END $$;

-- ── Buy one expansion ────────────────────────────────────────────────────────
-- Read-modify-write from the API would let two clicks land together and spend
-- the gems twice; SELECT ... FOR UPDATE holds the row so the balance check and
-- the deduction are one step. Returns a reason instead of raising so the route
-- can turn a refusal into a 400 without parsing an error string.
CREATE OR REPLACE FUNCTION purchase_inventory_slots(
  p_user_id UUID,
  p_amount  INTEGER,
  p_cost    INTEGER,
  p_max     INTEGER
) RETURNS JSON AS $$
DECLARE
  v_slots INTEGER;
  v_gems  INTEGER;
BEGIN
  SELECT inventory_slots, gems INTO v_slots, v_gems
    FROM profiles WHERE id = p_user_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN json_build_object('ok', false, 'reason', 'not_found');
  END IF;
  IF v_slots + p_amount > p_max THEN
    RETURN json_build_object('ok', false, 'reason', 'at_max', 'slots', v_slots, 'gems', v_gems);
  END IF;
  IF v_gems < p_cost THEN
    RETURN json_build_object('ok', false, 'reason', 'insufficient_gems', 'slots', v_slots, 'gems', v_gems);
  END IF;

  UPDATE profiles
     SET gems            = gems - p_cost,
         inventory_slots = inventory_slots + p_amount
   WHERE id = p_user_id
   RETURNING gems, inventory_slots INTO v_gems, v_slots;

  RETURN json_build_object('ok', true, 'slots', v_slots, 'gems', v_gems);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

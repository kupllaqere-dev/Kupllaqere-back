-- ── consumables ──────────────────────────────────────────────────────────────
-- One-shot items bought in the shop and spent from the Collectibles bag,
-- alongside seeds. One row per (player, item); the items themselves are code,
-- not data — see lib/consumables.js. Shaped to match seed_inventory so both
-- can share the compare-and-set machinery in lib/countedInventory.js.
CREATE TABLE IF NOT EXISTS consumables (
  user_id    UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  item_id    TEXT NOT NULL,
  count      INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (user_id, item_id)
);

CREATE INDEX IF NOT EXISTS consumables_user_id_idx ON consumables (user_id);

-- ── Buy one consumable ───────────────────────────────────────────────────────
-- Spending Lis and granting the item have to be one step, or a double-click
-- could pay once and receive twice (or the reverse). SELECT ... FOR UPDATE on
-- the profile serialises the balance check against the deduction, and the
-- upsert lands in the same transaction. Returns a reason rather than raising,
-- so the route can turn a refusal into a 400.
CREATE OR REPLACE FUNCTION purchase_consumable(
  p_user_id UUID,
  p_item_id TEXT,
  p_cost    INTEGER
) RETURNS JSON AS $$
DECLARE
  v_gems  INTEGER;
  v_count INTEGER;
BEGIN
  SELECT gems INTO v_gems
    FROM profiles WHERE id = p_user_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN json_build_object('ok', false, 'reason', 'not_found');
  END IF;
  IF v_gems < p_cost THEN
    RETURN json_build_object('ok', false, 'reason', 'insufficient_gems', 'gems', v_gems);
  END IF;

  UPDATE profiles SET gems = gems - p_cost
   WHERE id = p_user_id
   RETURNING gems INTO v_gems;

  INSERT INTO consumables (user_id, item_id, count)
  VALUES (p_user_id, p_item_id, 1)
  ON CONFLICT (user_id, item_id)
  DO UPDATE SET count = consumables.count + 1, updated_at = NOW()
  RETURNING count INTO v_count;

  RETURN json_build_object('ok', true, 'gems', v_gems, 'count', v_count);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

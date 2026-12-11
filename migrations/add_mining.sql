-- ── The Mine ────────────────────────────────────────────────────────────────
-- AFK nectar mining (lib/mining.js). Sessions run in server memory while the
-- player is mining; what has to outlive a session — how long the current
-- shift has run and the fatigue stacks still wearing off — is kept here so
-- leaving the mine or logging out can't be used to shake off fatigue.
--
-- Shape: { shiftMs, stacksEarned, stacks: [expiresAtMs, ...], lastMinedAt }
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS mining_state JSONB NOT NULL DEFAULT '{}'::jsonb;

-- ── Pay one mining tick ─────────────────────────────────────────────────────
-- An atomic increment rather than read-then-write, since a payout can land
-- at the same moment as a shop purchase or a harvest moving the same balance.
CREATE OR REPLACE FUNCTION mine_payout(
  p_user_id UUID,
  p_amount  INTEGER
) RETURNS INTEGER AS $$
DECLARE
  v_coins INTEGER;
BEGIN
  UPDATE profiles SET coins = coins + GREATEST(p_amount, 0)
   WHERE id = p_user_id
   RETURNING coins INTO v_coins;
  RETURN v_coins;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

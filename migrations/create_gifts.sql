-- ============================================================
-- Player-to-player gifts.
--
-- One row per gift sent. The row is the receipt: the recipient's profile
-- renders its gift shelf straight out of this table, so a gift is never
-- consumed or deleted — it just accumulates.
--
-- The two membership products also move profile.membership_tier /
-- membership_expires_at; everything else is cosmetic.
--
-- Catalogue (ids, prices, tiers) lives in lib/giftCatalogue.js — keep the
-- two in step. Run this in the Supabase SQL editor. Safe to re-run.
-- ============================================================

-- ── Membership state on the recipient ───────────────────────
-- NULL tier means no membership. `expires_at` in the past means it lapsed;
-- nothing sweeps expired rows, readers compare against NOW().
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS membership_tier       TEXT;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS membership_expires_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_membership_tier_check') THEN
    ALTER TABLE profiles
      ADD CONSTRAINT profiles_membership_tier_check
      CHECK (membership_tier IS NULL OR membership_tier IN ('vip', 'elite'));
  END IF;
END $$;

-- ── gifts ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS gifts (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id    UUID        REFERENCES profiles(id) ON DELETE SET NULL,
  recipient_id UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  -- Catalogue id ('rose', 'membership_vip', …). Kept even if the catalogue
  -- entry is later retired, so an old gift still renders.
  gift_id      TEXT        NOT NULL,
  -- Name and icon are snapshotted at send time: a shelf full of gifts should
  -- keep reading the way it did when each one arrived, and this saves the
  -- profile view a catalogue join it would otherwise do on every render.
  name         TEXT        NOT NULL DEFAULT '',
  icon         TEXT        NOT NULL DEFAULT '',
  -- 'gift' or 'membership'.
  kind         TEXT        NOT NULL DEFAULT 'gift',
  -- Lis the sender actually paid, for the record.
  price        INTEGER     NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (sender_id IS NULL OR sender_id <> recipient_id)
);

CREATE INDEX IF NOT EXISTS gifts_recipient_idx ON gifts (recipient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS gifts_sender_idx    ON gifts (sender_id, created_at DESC);

-- Only the Express server touches this table and the service role bypasses
-- RLS, so enabling it with no policies closes the table to everyone else.
ALTER TABLE gifts ENABLE ROW LEVEL SECURITY;

-- ── Send one gift ───────────────────────────────────────────
-- Read-modify-write from the API would let two clicks land together and spend
-- the Lis twice, so both profile rows are locked up front — in id order, so two
-- players gifting each other at the same instant queue instead of deadlocking.
-- Returns a reason rather than raising, so the route can turn a refusal into a
-- 400 without parsing an error string.
--
-- p_tier/p_days are NULL for an ordinary gift. For a membership, time always
-- accrues from whichever is later of now and the current expiry (so a lapsed
-- membership restarts, and a live one is extended rather than overwritten), and
-- the tier moves to the higher of the two — gifting VIP to an Elite member tops
-- up their time without demoting them.
CREATE OR REPLACE FUNCTION send_gift(
  p_sender_id    UUID,
  p_recipient_id UUID,
  p_gift_id      TEXT,
  p_name         TEXT,
  p_icon         TEXT,
  p_kind         TEXT,
  p_price        INTEGER,
  p_tier         TEXT    DEFAULT NULL,
  p_days         INTEGER DEFAULT NULL
) RETURNS JSON AS $$
DECLARE
  v_gems         INTEGER;
  v_next_tier    TEXT;
  v_next_expires TIMESTAMPTZ;
  v_gift         gifts%ROWTYPE;
BEGIN
  IF p_sender_id = p_recipient_id THEN
    RETURN json_build_object('ok', false, 'reason', 'self');
  END IF;

  PERFORM 1 FROM profiles
    WHERE id IN (p_sender_id, p_recipient_id)
    ORDER BY id
    FOR UPDATE;

  SELECT gems INTO v_gems FROM profiles WHERE id = p_sender_id;
  IF NOT FOUND THEN
    RETURN json_build_object('ok', false, 'reason', 'sender_not_found');
  END IF;

  PERFORM 1 FROM profiles WHERE id = p_recipient_id;
  IF NOT FOUND THEN
    RETURN json_build_object('ok', false, 'reason', 'recipient_not_found');
  END IF;

  IF v_gems < p_price THEN
    RETURN json_build_object('ok', false, 'reason', 'insufficient_gems', 'gems', v_gems);
  END IF;

  UPDATE profiles SET gems = gems - p_price WHERE id = p_sender_id RETURNING gems INTO v_gems;

  INSERT INTO gifts (sender_id, recipient_id, gift_id, name, icon, kind, price)
  VALUES (p_sender_id, p_recipient_id, p_gift_id, p_name, p_icon, p_kind, p_price)
  RETURNING * INTO v_gift;

  IF p_tier IS NOT NULL AND p_days IS NOT NULL THEN
    UPDATE profiles SET
      -- A tier whose expiry has already passed ranks as none, so it can't hold
      -- a lapsed Elite over a freshly gifted VIP.
      membership_tier = CASE
        WHEN membership_expires_at IS NULL OR membership_expires_at <= NOW() THEN p_tier
        WHEN membership_tier = 'elite' OR p_tier = 'elite'                   THEN 'elite'
        ELSE COALESCE(membership_tier, p_tier)
      END,
      membership_expires_at =
        GREATEST(COALESCE(membership_expires_at, NOW()), NOW()) + (p_days || ' days')::INTERVAL
    WHERE id = p_recipient_id
    RETURNING membership_tier, membership_expires_at INTO v_next_tier, v_next_expires;
  END IF;

  RETURN json_build_object(
    'ok', true,
    'gems', v_gems,
    'gift', json_build_object(
      'id',        v_gift.id,
      'giftId',    v_gift.gift_id,
      'name',      v_gift.name,
      'icon',      v_gift.icon,
      'kind',      v_gift.kind,
      'price',     v_gift.price,
      'createdAt', v_gift.created_at
    ),
    'membership', CASE
      WHEN p_tier IS NULL THEN NULL
      ELSE json_build_object('tier', v_next_tier, 'expiresAt', v_next_expires)
    END
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

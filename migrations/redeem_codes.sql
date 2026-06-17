-- ============================================================
-- Redeem Codes Feature
-- Run this in the Supabase SQL editor
-- No new columns needed — Lis is stored as gems in profiles
-- ============================================================

-- 1. Redeem codes — admin-managed promo codes
CREATE TABLE IF NOT EXISTS redeem_codes (
  id          UUID    PRIMARY KEY DEFAULT gen_random_uuid(),
  code        TEXT    UNIQUE NOT NULL,
  lis_amount  INTEGER NOT NULL DEFAULT 10,
  enabled     BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. One-use-per-player tracking (DB-level uniqueness constraint)
CREATE TABLE IF NOT EXISTS redeem_code_uses (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code_id     UUID NOT NULL REFERENCES redeem_codes(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES profiles(id)    ON DELETE CASCADE,
  redeemed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(code_id, user_id)
);

CREATE INDEX IF NOT EXISTS redeem_code_uses_user_idx ON redeem_code_uses (user_id);

-- RLS (match the pattern used by all other tables in this project)
ALTER TABLE redeem_codes      ENABLE ROW LEVEL SECURITY;
ALTER TABLE redeem_code_uses  ENABLE ROW LEVEL SECURITY;

CREATE POLICY "allow_all_redeem_codes"     ON redeem_codes     FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "allow_all_redeem_code_uses" ON redeem_code_uses FOR ALL USING (true) WITH CHECK (true);

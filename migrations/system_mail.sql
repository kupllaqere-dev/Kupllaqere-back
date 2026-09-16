-- ============================================================
-- System mail — messages the game itself sends a player, with
-- an optional reward bundle they have to claim.
-- Run this in the Supabase SQL editor. Safe to re-run.
-- ============================================================

CREATE TABLE IF NOT EXISTS system_mail (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  -- What produced the mail ('level_up', …). Lets a later feature find or
  -- de-duplicate its own mails without parsing the subject.
  kind       TEXT        NOT NULL DEFAULT 'system',
  -- Shown as the sender name in the mail list.
  sender     TEXT        NOT NULL DEFAULT 'System',
  subject    TEXT        NOT NULL,
  body       TEXT        NOT NULL DEFAULT '',
  -- [{ "type": "coins", "amount": 1000 }, …]. Empty means nothing to claim,
  -- and such a mail can be deleted straight away.
  rewards    JSONB       NOT NULL DEFAULT '[]'::jsonb,
  read       BOOLEAN     NOT NULL DEFAULT false,
  -- NULL until the player presses Claim. Doubles as the guard that stops a
  -- rewarded mail being deleted, and as the lock against a double payout.
  claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE system_mail ADD COLUMN IF NOT EXISTS kind       TEXT        NOT NULL DEFAULT 'system';
ALTER TABLE system_mail ADD COLUMN IF NOT EXISTS sender     TEXT        NOT NULL DEFAULT 'System';
ALTER TABLE system_mail ADD COLUMN IF NOT EXISTS body       TEXT        NOT NULL DEFAULT '';
ALTER TABLE system_mail ADD COLUMN IF NOT EXISTS rewards    JSONB       NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE system_mail ADD COLUMN IF NOT EXISTS read       BOOLEAN     NOT NULL DEFAULT false;
ALTER TABLE system_mail ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
ALTER TABLE system_mail ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS system_mail_user_idx   ON system_mail (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS system_mail_unread_idx ON system_mail (user_id) WHERE read = false;

-- ============================================================
-- Notifications table — run this in the Supabase SQL editor
-- Safe to run on an existing table (uses IF NOT EXISTS / IF EXISTS)
-- ============================================================

CREATE TABLE IF NOT EXISTS notifications (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  type       TEXT,
  title      TEXT        NOT NULL DEFAULT '',
  body       TEXT        NOT NULL DEFAULT '',
  link       TEXT,
  read       BOOLEAN     NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Add any columns that may be missing from a manually-created table
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS type       TEXT;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS link       TEXT;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS read       BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at DESC);

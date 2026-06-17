-- ============================================================
-- Daily Rewards Feature
-- Run this in the Supabase SQL editor
-- ============================================================

CREATE TABLE IF NOT EXISTS daily_rewards (
  user_id      UUID  PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  streak       INTEGER NOT NULL DEFAULT 0,
  last_claimed DATE
);

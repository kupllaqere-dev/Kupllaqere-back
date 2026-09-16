-- ============================================================
-- Popularity ledger
--
-- profiles.popularity stays the running total everything reads (the
-- leaderboard orders by it, the profile header prints it). This table is the
-- receipt trail behind that number: one row per award, which is what makes the
-- daily caps in lib/popularity.js enforceable and lets a like be taken back
-- for exactly what it gave.
--
-- Run this in the Supabase SQL editor. Safe to re-run.
-- ============================================================

CREATE TABLE IF NOT EXISTS popularity_events (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Whose popularity went up.
  user_id    UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  -- Who caused it. NULL for anonymous sources, such as a logged-out visitor
  -- reading the profile on the website.
  actor_id   UUID        REFERENCES profiles(id) ON DELETE SET NULL,
  -- Matches a key in POPULARITY in lib/popularity.js.
  kind       TEXT        NOT NULL,
  -- What was actually paid, recorded so a later change to the points table
  -- can't make a revoke subtract the wrong amount.
  points     INTEGER     NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS popularity_events_user_idx ON popularity_events (user_id, created_at DESC);
-- The index the daily-cap counts ride on.
CREATE INDEX IF NOT EXISTS popularity_events_cap_idx  ON popularity_events (user_id, kind, actor_id, created_at DESC);

-- ── apply_popularity ────────────────────────────────────────
-- Moves the counter by p_delta in one statement, so two awards landing at once
-- can't read the same total and overwrite each other. Floors at zero.
CREATE OR REPLACE FUNCTION apply_popularity(p_user_id UUID, p_delta INTEGER)
RETURNS INTEGER AS $$
DECLARE
  v_popularity INTEGER;
BEGIN
  UPDATE profiles
    SET popularity = GREATEST(popularity + p_delta, 0)
    WHERE id = p_user_id
    RETURNING popularity INTO v_popularity;
  RETURN COALESCE(v_popularity, 0);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ── toggle_profile_like, without the popularity side effect ──
-- The old version paid a hardcoded +1 and took back -1. Popularity is now the
-- popularity library's job — it owns the points table and the caps — so this
-- only flips the like row and reports the total as it currently stands.
CREATE OR REPLACE FUNCTION toggle_profile_like(
  p_liker_id UUID,
  p_liked_id UUID
) RETURNS JSON AS $$
DECLARE
  v_exists     BOOLEAN;
  v_popularity INTEGER;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM profile_likes
    WHERE liker_id = p_liker_id AND liked_id = p_liked_id
  ) INTO v_exists;

  IF v_exists THEN
    DELETE FROM profile_likes WHERE liker_id = p_liker_id AND liked_id = p_liked_id;
  ELSE
    INSERT INTO profile_likes (liker_id, liked_id) VALUES (p_liker_id, p_liked_id);
  END IF;

  SELECT popularity INTO v_popularity FROM profiles WHERE id = p_liked_id;
  RETURN json_build_object('liked', NOT v_exists, 'popularity', COALESCE(v_popularity, 0));
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

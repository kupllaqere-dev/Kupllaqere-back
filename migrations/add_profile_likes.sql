-- ── popularity counter on profiles ──────────────────────────────────────────
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS popularity INTEGER NOT NULL DEFAULT 0;

ALTER TABLE profiles
  ADD CONSTRAINT popularity_min CHECK (popularity >= 0);

-- ── profile_likes ─────────────────────────────────────────────────────────────
-- One row per (liker → liked) pair. Used to enforce one-like-per-person
-- and to let the viewer know whether they have already liked a profile.
CREATE TABLE IF NOT EXISTS profile_likes (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  liker_id   UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  liked_id   UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (liker_id, liked_id),
  CHECK  (liker_id <> liked_id)
);

CREATE INDEX IF NOT EXISTS profile_likes_liker_idx ON profile_likes (liker_id);
CREATE INDEX IF NOT EXISTS profile_likes_liked_idx ON profile_likes (liked_id);

ALTER TABLE profile_likes ENABLE ROW LEVEL SECURITY;

-- ── toggle_profile_like RPC ───────────────────────────────────────────────────
-- Call with (p_liker_id, p_liked_id).
-- Returns JSON: { liked: bool, popularity: int }
--   liked = true  → like was added   (+1 popularity)
--   liked = false → like was removed (-1 popularity, floor 0)
CREATE OR REPLACE FUNCTION toggle_profile_like(
  p_liker_id UUID,
  p_liked_id  UUID
) RETURNS JSON AS $$
DECLARE
  v_exists    BOOLEAN;
  v_popularity INTEGER;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM profile_likes
    WHERE liker_id = p_liker_id AND liked_id = p_liked_id
  ) INTO v_exists;

  IF v_exists THEN
    DELETE FROM profile_likes WHERE liker_id = p_liker_id AND liked_id = p_liked_id;
    UPDATE profiles
      SET popularity = GREATEST(popularity - 1, 0)
      WHERE id = p_liked_id
      RETURNING popularity INTO v_popularity;
    RETURN json_build_object('liked', false, 'popularity', v_popularity);
  ELSE
    INSERT INTO profile_likes (liker_id, liked_id) VALUES (p_liker_id, p_liked_id);
    UPDATE profiles
      SET popularity = popularity + 1
      WHERE id = p_liked_id
      RETURNING popularity INTO v_popularity;
    RETURN json_build_object('liked', true, 'popularity', v_popularity);
  END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

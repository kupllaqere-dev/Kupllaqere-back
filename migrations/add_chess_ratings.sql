-- ── chess_rating column ──────────────────────────────────────────────────────
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS chess_rating INTEGER NOT NULL DEFAULT 1000;

ALTER TABLE profiles
  ADD CONSTRAINT chess_rating_min CHECK (chess_rating >= 0);

-- ── chess_games history ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS chess_games (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  winner_id  UUID        REFERENCES profiles(id) ON DELETE SET NULL,
  loser_id   UUID        REFERENCES profiles(id) ON DELETE SET NULL,
  is_draw    BOOLEAN     NOT NULL DEFAULT FALSE,
  ended_by   TEXT        CHECK (ended_by IN ('checkmate', 'resignation', 'draw', 'disconnect')),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS chess_games_winner_idx  ON chess_games (winner_id);
CREATE INDEX IF NOT EXISTS chess_games_loser_idx   ON chess_games (loser_id);
CREATE INDEX IF NOT EXISTS chess_games_created_idx ON chess_games (created_at DESC);

ALTER TABLE chess_games ENABLE ROW LEVEL SECURITY;

-- ── Atomic rating update RPC ─────────────────────────────────────────────────
-- Called by the Express server (service role bypasses RLS).
-- Draws record the game but do not change ratings.
CREATE OR REPLACE FUNCTION update_chess_ratings(
  p_winner_id UUID,
  p_loser_id  UUID,
  p_is_draw   BOOLEAN,
  p_ended_by  TEXT
) RETURNS void AS $$
BEGIN
  IF NOT p_is_draw THEN
    IF p_winner_id IS NOT NULL THEN
      UPDATE profiles
        SET chess_rating = chess_rating + 30
        WHERE id = p_winner_id;
    END IF;
    IF p_loser_id IS NOT NULL THEN
      UPDATE profiles
        SET chess_rating = GREATEST(chess_rating - 30, 0)
        WHERE id = p_loser_id;
    END IF;
  END IF;

  INSERT INTO chess_games (winner_id, loser_id, is_draw, ended_by)
  VALUES (p_winner_id, p_loser_id, p_is_draw, p_ended_by);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

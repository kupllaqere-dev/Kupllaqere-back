-- ============================================================
-- Daily quests
-- Run this in the Supabase SQL editor.
--
-- The quest catalogue itself (which 15 quests exist, their targets and XP)
-- lives in code — lib/quests.js — not in a table. These tables only hold each
-- player's progress on the day's 5 quests and which of those they've pinned.
--
-- Which 5 of the 15 catalogue quests are "today's" is never stored either:
-- it's derived by seeding a PRNG with (userId, questDay), so every request —
-- from any device, any time that day — recomputes the exact same 5 without a
-- selection table or a race to write one. A progress row is created lazily,
-- upserted the first time that quest is read or ticks forward.
-- ============================================================

-- ── quest_progress ────────────────────────────────────────
-- One row per (player, day, quest). target and xp_reward are snapshotted from
-- the catalogue at creation time, so a later tuning change doesn't reach back
-- into a day already in progress.
CREATE TABLE IF NOT EXISTS quest_progress (
  user_id      UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  quest_day    DATE NOT NULL,
  quest_key    TEXT NOT NULL,
  progress     INTEGER NOT NULL DEFAULT 0,
  target       INTEGER NOT NULL,
  xp_reward    INTEGER NOT NULL,
  completed_at TIMESTAMPTZ,
  claimed_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, quest_day, quest_key)
);

CREATE INDEX IF NOT EXISTS quest_progress_user_day_idx ON quest_progress (user_id, quest_day);

-- ── quest_pins ────────────────────────────────────────────
-- Up to 3 quest keys a player has pinned to their HUD. Pins outlive the day
-- they were set on; if tomorrow's random 5 doesn't include a pinned key, the
-- client just doesn't render it — no cleanup needed here.
CREATE TABLE IF NOT EXISTS quest_pins (
  user_id   UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  quest_key TEXT NOT NULL,
  pinned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, quest_key)
);

-- ── increment_quest_progress ──────────────────────────────
-- Atomically bumps one quest's progress (locked so two events landing at once
-- can't both read the same starting value) and reports whether this call was
-- the one that crossed the finish line.
CREATE OR REPLACE FUNCTION increment_quest_progress(
  p_user_id UUID,
  p_quest_day DATE,
  p_quest_key TEXT,
  p_amount INTEGER
) RETURNS TABLE (progress INTEGER, target INTEGER, completed BOOLEAN, newly_completed BOOLEAN) AS $$
DECLARE
  v_before INTEGER;
  v_target INTEGER;
  v_was_completed BOOLEAN;
BEGIN
  SELECT qp.progress, qp.target, (qp.completed_at IS NOT NULL)
    INTO v_before, v_target, v_was_completed
  FROM quest_progress qp
  WHERE qp.user_id = p_user_id AND qp.quest_day = p_quest_day AND qp.quest_key = p_quest_key
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE quest_progress qp
  SET progress = LEAST(v_target, v_before + p_amount),
      completed_at = CASE
        WHEN v_was_completed THEN qp.completed_at
        WHEN LEAST(v_target, v_before + p_amount) >= v_target THEN NOW()
        ELSE NULL
      END
  WHERE qp.user_id = p_user_id AND qp.quest_day = p_quest_day AND qp.quest_key = p_quest_key;

  RETURN QUERY
  SELECT qp.progress, qp.target, (qp.completed_at IS NOT NULL), (NOT v_was_completed AND qp.completed_at IS NOT NULL)
  FROM quest_progress qp
  WHERE qp.user_id = p_user_id AND qp.quest_day = p_quest_day AND qp.quest_key = p_quest_key;
END;
$$ LANGUAGE plpgsql;

-- ── claim_quest ────────────────────────────────────────────
-- Atomically flips claimed_at, but only once — locked so a doubled click can't
-- both pass the "not yet claimed" check and pay out twice.
CREATE OR REPLACE FUNCTION claim_quest(
  p_user_id UUID,
  p_quest_day DATE,
  p_quest_key TEXT
) RETURNS TABLE (ok BOOLEAN, xp_reward INTEGER) AS $$
DECLARE
  v_row quest_progress%ROWTYPE;
BEGIN
  SELECT * INTO v_row
  FROM quest_progress
  WHERE user_id = p_user_id AND quest_day = p_quest_day AND quest_key = p_quest_key
  FOR UPDATE;

  IF NOT FOUND OR v_row.completed_at IS NULL OR v_row.claimed_at IS NOT NULL THEN
    RETURN QUERY SELECT FALSE, 0;
    RETURN;
  END IF;

  UPDATE quest_progress SET claimed_at = NOW()
  WHERE user_id = p_user_id AND quest_day = p_quest_day AND quest_key = p_quest_key;

  RETURN QUERY SELECT TRUE, v_row.xp_reward;
END;
$$ LANGUAGE plpgsql;

-- Row level security: the Express backend uses the service_role key, which
-- bypasses RLS, and nothing else touches these tables. Enabling RLS with no
-- policies keeps them closed to anon/authenticated clients, matching the rest
-- of the schema.
ALTER TABLE quest_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE quest_pins     ENABLE ROW LEVEL SECURITY;

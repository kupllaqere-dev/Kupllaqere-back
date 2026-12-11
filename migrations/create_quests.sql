-- ============================================================
-- Quests (admin editor)
-- Run this in the Supabase SQL editor, after create_npcs.sql (and after
-- drop_quest_system.sql if you had the earlier quest system). Safe to re-run.
--
-- A quest is written in the admin Quests page:
--   category        tutorial | daily | weekly | event
--   start_npc_id    who gives the quest (null = no NPC: the quest just
--                   shows in the quest list)
--   end_npc_id      who you hand it in to (null = no NPC: the rewards are
--                   claimed from the quest list)
--   min_level       the level a player needs before it's offered
--   objectives      what to do, in order. Each one is either a single task
--                     { id, kind: "single", hint, type, description, amount, npc_id, npc_text }
--                   or a chain of steps
--                     { id, kind: "chain", hint, steps: [{ id, type, description, amount, npc_id, npc_text }, ...] }
--                   that must all be done, in order, before the next objective
--                   unlocks. `hint` is shown under the quest title in the
--                   game's quest list while that objective is the current one.
--                   A task can name an NPC to go to and what they say, plus
--                   npc_portrait_url / npc_chatbox_url pictures for that
--                   conversation. `type` is a free key for now; the game
--                   doesn't track any yet.
--   start_text / start_accept / start_decline
--                   what the starting NPC says when offering it (empty when
--                   there's no starting NPC), and the
--                   player's two answers (e.g. "I'll help!" / "Not now.")
--   end_text / end_accept / end_decline
--                   what the ending NPC says when you come back, and the
--                   player's two answers (e.g. "Here you go!" / "Not yet.")
--   start_portrait_url / start_chatbox_url, end_portrait_url / end_chatbox_url
--                   pictures for the starting / ending NPC's conversation:
--                   one behind the chat box (null = the NPC's own conversation
--                   picture) and artwork for the chat box itself (null = the
--                   normal chat box). Only set while that NPC is.
--
-- quest_prerequisites: quests that must be completed before this one.
-- The game doesn't read these tables yet.
-- ============================================================

DO $$
BEGIN
  -- The earlier quest system used a different quests table.
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'quests' AND column_name = 'turn_in_npc_id'
  ) THEN
    RAISE EXCEPTION 'The old quests table is still there. Run migrations/drop_quest_system.sql first.';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS quests (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category       TEXT NOT NULL CHECK (category IN ('tutorial', 'daily', 'weekly', 'event')),
  title          TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
  start_npc_id   TEXT REFERENCES npcs(id) ON DELETE SET NULL,
  end_npc_id     TEXT REFERENCES npcs(id) ON DELETE SET NULL,
  min_level      INTEGER NOT NULL DEFAULT 1 CHECK (min_level BETWEEN 1 AND 999),
  objectives     JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(objectives) = 'array'),
  start_text     TEXT NOT NULL DEFAULT '' CHECK (char_length(start_text) <= 1000),
  start_accept   TEXT NOT NULL DEFAULT '' CHECK (char_length(start_accept) <= 60),
  start_decline  TEXT NOT NULL DEFAULT '' CHECK (char_length(start_decline) <= 60),
  end_text       TEXT NOT NULL DEFAULT '' CHECK (char_length(end_text) <= 1000),
  end_accept     TEXT NOT NULL DEFAULT '' CHECK (char_length(end_accept) <= 60),
  end_decline    TEXT NOT NULL DEFAULT '' CHECK (char_length(end_decline) <= 60),
  start_portrait_url  TEXT,
  start_chatbox_url   TEXT,
  end_portrait_url    TEXT,
  end_chatbox_url     TEXT,
  is_active      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Pictures moved from one pair per quest to one pair per conversation.
ALTER TABLE quests ADD COLUMN IF NOT EXISTS start_portrait_url TEXT;
ALTER TABLE quests ADD COLUMN IF NOT EXISTS start_chatbox_url  TEXT;
ALTER TABLE quests ADD COLUMN IF NOT EXISTS end_portrait_url   TEXT;
ALTER TABLE quests ADD COLUMN IF NOT EXISTS end_chatbox_url    TEXT;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'quests' AND column_name = 'portrait_url'
  ) THEN
    -- The old quest-wide pictures go to the starting NPC's conversation.
    EXECUTE 'UPDATE quests SET start_portrait_url = COALESCE(start_portrait_url, portrait_url),
                                start_chatbox_url  = COALESCE(start_chatbox_url, chatbox_url)
             WHERE start_npc_id IS NOT NULL';
    ALTER TABLE quests DROP COLUMN portrait_url;
    ALTER TABLE quests DROP COLUMN chatbox_url;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS quests_category_idx ON quests (category, created_at);

CREATE TABLE IF NOT EXISTS quest_prerequisites (
  quest_id           UUID NOT NULL REFERENCES quests(id) ON DELETE CASCADE,
  required_quest_id  UUID NOT NULL REFERENCES quests(id) ON DELETE CASCADE,
  PRIMARY KEY (quest_id, required_quest_id),
  CHECK (quest_id <> required_quest_id)
);

CREATE INDEX IF NOT EXISTS quest_prerequisites_required_idx ON quest_prerequisites (required_quest_id);

CREATE OR REPLACE FUNCTION quests_touch_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS quests_touch ON quests;
CREATE TRIGGER quests_touch BEFORE UPDATE ON quests FOR EACH ROW EXECUTE FUNCTION quests_touch_updated_at();

-- Only the backend (service_role, which bypasses RLS) reads or writes these.
ALTER TABLE quests              ENABLE ROW LEVEL SECURITY;
ALTER TABLE quest_prerequisites ENABLE ROW LEVEL SECURITY;

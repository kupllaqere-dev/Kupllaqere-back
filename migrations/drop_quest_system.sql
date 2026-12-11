-- ============================================================
-- Remove the quest system (both the old daily quests and the database-driven
-- quest system), keeping NPCs.
-- Run this in the Supabase SQL editor, then run create_npcs.sql. Safe to re-run:
-- it never touches the quests made in the admin Quests page (create_quests.sql).
--
-- Deletes every quest, every player's quest progress and claim history, and
-- the scripted NPC conversations. Nectar, Lis, XP and items players already
-- earned from quests are NOT taken back.
-- ============================================================

BEGIN;

-- Database-driven quest system: RPCs first, then the tables.
DROP FUNCTION IF EXISTS quest_accept;
DROP FUNCTION IF EXISTS quest_progress;
DROP FUNCTION IF EXISTS quest_complete;
DROP FUNCTION IF EXISTS quest_deliver;
DROP FUNCTION IF EXISTS quest_abandon;
DROP FUNCTION IF EXISTS fv_apply_xp;

DROP TABLE IF EXISTS npc_dialogue_options    CASCADE;
DROP TABLE IF EXISTS npc_dialogues           CASCADE;
DROP TABLE IF EXISTS quest_reward_claims     CASCADE;
DROP TABLE IF EXISTS player_quest_objectives CASCADE;
DROP TABLE IF EXISTS player_quests           CASCADE;
DROP TABLE IF EXISTS quest_rewards           CASCADE;
DROP TABLE IF EXISTS quest_objectives        CASCADE;

-- quests / quest_prerequisites are only dropped when they are the old ones:
-- the tables create_quests.sql makes (the admin editor's) share the names.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'quests' AND column_name = 'turn_in_npc_id'
  ) THEN
    DROP TABLE IF EXISTS quest_prerequisites CASCADE;
    DROP TABLE IF EXISTS quests CASCADE;
  END IF;
END $$;
DROP TABLE IF EXISTS quest_objective_types   CASCADE;
DROP TABLE IF EXISTS xp_levels               CASCADE;

-- The npcs table stays. Its old updated_at trigger used the quest system's
-- function and goes with it (create_npcs.sql gives it its own).
DROP FUNCTION IF EXISTS quest_touch_updated_at CASCADE;

-- The old daily quests (from the earlier create_quests.sql).
DROP FUNCTION IF EXISTS increment_quest_progress;
DROP FUNCTION IF EXISTS claim_quest;
DROP TABLE IF EXISTS quest_pins     CASCADE;
DROP TABLE IF EXISTS quest_progress CASCADE;

COMMIT;

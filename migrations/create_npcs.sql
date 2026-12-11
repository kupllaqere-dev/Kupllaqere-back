-- ============================================================
-- NPCs
-- Run this in the Supabase SQL editor. Safe to re-run: on a database that
-- already has the npcs table it only adds what's missing.
--
-- An NPC stands on one map at (x, y) — fractions of the map's width/height,
-- the point under its feet — and is edited in the admin NPCs page.
--
--   image_url     uploaded PNG/WebP shown in the world (null = default avatar rig)
--   portrait_url  picture shown behind the dialogue box (null = image_url)
--   image_height  how tall the image stands in the world, in world pixels
--                 (maps are 1080 px tall)
--   flip          mirror the image horizontally
--   idle_lines    things the NPC says at random when clicked
-- ============================================================

CREATE TABLE IF NOT EXISTS npcs (
  id          TEXT PRIMARY KEY CHECK (id ~ '^[a-z0-9_]{2,40}$'),
  name        TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  title       TEXT CHECK (char_length(title) <= 60),
  map_id      TEXT NOT NULL,
  x           NUMERIC(6,4) NOT NULL CHECK (x BETWEEN 0 AND 1),
  y           NUMERIC(6,4) NOT NULL CHECK (y BETWEEN 0 AND 1),
  sign        TEXT CHECK (char_length(sign) <= 8),
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE npcs ADD COLUMN IF NOT EXISTS image_url    TEXT;
ALTER TABLE npcs ADD COLUMN IF NOT EXISTS portrait_url TEXT;
ALTER TABLE npcs ADD COLUMN IF NOT EXISTS image_height INTEGER NOT NULL DEFAULT 240;
ALTER TABLE npcs ADD COLUMN IF NOT EXISTS flip         BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE npcs ADD COLUMN IF NOT EXISTS idle_lines   TEXT[]  NOT NULL DEFAULT '{}';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'npcs_image_height_range') THEN
    ALTER TABLE npcs ADD CONSTRAINT npcs_image_height_range CHECK (image_height BETWEEN 40 AND 900);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'npcs_idle_lines_count') THEN
    ALTER TABLE npcs ADD CONSTRAINT npcs_idle_lines_count CHECK (cardinality(idle_lines) <= 50);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS npcs_map_idx ON npcs (map_id) WHERE is_active;

CREATE OR REPLACE FUNCTION npcs_touch_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS npcs_touch ON npcs;
CREATE TRIGGER npcs_touch BEFORE UPDATE ON npcs FOR EACH ROW EXECUTE FUNCTION npcs_touch_updated_at();

-- The backend uses the service_role key, which bypasses RLS. For anyone else
-- NPCs are readable world content and nothing is writable.
ALTER TABLE npcs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS npcs_read ON npcs;
CREATE POLICY npcs_read ON npcs FOR SELECT TO authenticated USING (true);

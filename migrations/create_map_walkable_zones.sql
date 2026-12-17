-- ============================================================
-- Map walkable zones
-- Run this in the Supabase SQL editor. Safe to re-run.
--
-- The areas players can walk on, drawn in the admin Maps page. One row per
-- map; a map with no row uses the game's built-in collision (the static
-- colliders.json, the Mine/Farm floors, or "walk anywhere").
--
--   zones  JSON array of polygons; each polygon is an array of [x, y] points,
--          fractions (0..1) of the map's width and height:
--          [ [[0.01, 0.25], [0.7, 0.29], [0.72, 0.88], [0.01, 0.89]], ... ]
--          An empty array means the whole map is walkable.
-- ============================================================

CREATE TABLE IF NOT EXISTS map_walkable_zones (
  map_id      TEXT PRIMARY KEY CHECK (map_id ~ '^[a-z0-9_]{2,40}$'),
  zones       JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(zones) = 'array'),
  updated_by  UUID,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION map_walkable_zones_touch() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS map_walkable_zones_touch ON map_walkable_zones;
CREATE TRIGGER map_walkable_zones_touch BEFORE UPDATE ON map_walkable_zones
  FOR EACH ROW EXECUTE FUNCTION map_walkable_zones_touch();

-- The backend uses the service_role key, which bypasses RLS. For anyone else
-- zones are readable world content and nothing is writable.
ALTER TABLE map_walkable_zones ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS map_walkable_zones_read ON map_walkable_zones;
CREATE POLICY map_walkable_zones_read ON map_walkable_zones FOR SELECT TO authenticated USING (true);

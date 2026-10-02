-- Rig clothing submissions: creators upload one 600x900 PNG per body part
-- (Body-part_Item_name.png) and the atlas worker packs them into a
-- TexturePacker atlas. Legacy spritesheet submissions keep format = 'spritesheet'.

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS format           TEXT NOT NULL DEFAULT 'spritesheet',
  -- [{ part, fileName, path, url }] — the raw uploads, one per body part
  ADD COLUMN IF NOT EXISTS parts            JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS atlas_status     TEXT,
  ADD COLUMN IF NOT EXISTS atlas_job_id     UUID,
  ADD COLUMN IF NOT EXISTS atlas_attempts   INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS atlas_claimed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS atlas_packed_at  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS atlas_error      TEXT,
  ADD COLUMN IF NOT EXISTS atlas_url        TEXT,
  ADD COLUMN IF NOT EXISTS atlas_json_url   TEXT,
  ADD COLUMN IF NOT EXISTS atlas_size       JSONB,
  ADD COLUMN IF NOT EXISTS thumbnail_url    TEXT;

DO $$ BEGIN
  ALTER TABLE submissions ADD CONSTRAINT submissions_format_check
    CHECK (format IN ('spritesheet', 'rig'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE submissions ADD CONSTRAINT submissions_atlas_status_check
    CHECK (atlas_status IS NULL OR atlas_status IN ('queued', 'packing', 'ready', 'failed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The worker's queue scan.
CREATE INDEX IF NOT EXISTS submissions_atlas_queue_idx
  ON submissions (atlas_status, created_at)
  WHERE atlas_status IN ('queued', 'packing');

-- Approved rig items carry their atlas JSON next to the atlas image (image_url).
ALTER TABLE items ADD COLUMN IF NOT EXISTS atlas_json_url TEXT;

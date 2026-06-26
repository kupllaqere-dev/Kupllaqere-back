-- Run in the Supabase SQL editor
-- Adds the forum_reports table for content moderation

CREATE TABLE IF NOT EXISTS forum_reports (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id  UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  post_id      UUID REFERENCES forum_posts(id) ON DELETE CASCADE,
  reply_id     UUID REFERENCES forum_replies(id) ON DELETE CASCADE,
  content      TEXT NOT NULL DEFAULT '',
  author_name  TEXT NOT NULL DEFAULT '',
  reason       TEXT NOT NULL DEFAULT '',
  resolved     BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT one_target CHECK (
    (post_id IS NOT NULL)::int + (reply_id IS NOT NULL)::int = 1
  )
);

CREATE INDEX IF NOT EXISTS forum_reports_post_id_idx   ON forum_reports (post_id)   WHERE post_id  IS NOT NULL;
CREATE INDEX IF NOT EXISTS forum_reports_reply_id_idx  ON forum_reports (reply_id)  WHERE reply_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS forum_reports_resolved_idx  ON forum_reports (resolved);
CREATE INDEX IF NOT EXISTS forum_reports_created_at_idx ON forum_reports (created_at DESC);

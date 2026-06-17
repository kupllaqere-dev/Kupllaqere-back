-- Profile avatar view preferences (pose, zoom, pan, lock, theme)
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS profile_view_locked  BOOLEAN          DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS profile_pose_index   INTEGER          DEFAULT 0,
  ADD COLUMN IF NOT EXISTS profile_zoom_index   INTEGER          DEFAULT 0,
  ADD COLUMN IF NOT EXISTS profile_pan_x        DOUBLE PRECISION DEFAULT 0,
  ADD COLUMN IF NOT EXISTS profile_pan_y        DOUBLE PRECISION DEFAULT 0,
  ADD COLUMN IF NOT EXISTS profile_theme        TEXT             DEFAULT 'Violet Dream';

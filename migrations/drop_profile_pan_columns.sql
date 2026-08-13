-- Avatar drag-to-pan removed from the profile view; pan offset is no longer stored.
ALTER TABLE profiles
  DROP COLUMN IF EXISTS profile_pan_x,
  DROP COLUMN IF EXISTS profile_pan_y;

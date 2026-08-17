-- Avatar skin tint chosen in the profile's Look tab.
-- NULL means "use the character base's own tone" (see BASE_SKIN_TONE in the client).
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS skin_color TEXT;

-- ── Nectar & Lis vial progress ──────────────────────────────────────────────
-- The HUD's Nectar and Lis vials now fill from spending (lib/vials.js),
-- mirroring how the XP vial fills from earning. *_progress holds what's been
-- spent into the current vial; *_vials counts how many have been completed
-- and cashed in for a trophy consumable (nectar_vial / lis_vial).
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS nectar_progress INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS nectar_vials    INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS lis_progress    INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS lis_vials       INTEGER NOT NULL DEFAULT 0;

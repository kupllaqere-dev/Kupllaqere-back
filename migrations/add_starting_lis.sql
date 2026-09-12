-- ── Starting Lis ─────────────────────────────────────────────────────────────
-- Every account holds 1000 Lis (profiles.gems): new ones by default, existing
-- ones by the reset below.
--
-- Nothing in the API sets the balance at signup — handle_new_user() inserts
-- only (id, email) (db/migration.sql §9), so the column default is what new
-- players actually get.
ALTER TABLE profiles
  ALTER COLUMN gems SET DEFAULT 1000;

-- Levels every existing account to the same 1000, rather than topping it up:
-- balances above it come down, balances below it come up. Destructive and not
-- undoable — anyone who had banked more than 1000 Lis loses the difference.
UPDATE profiles
   SET gems = 1000;

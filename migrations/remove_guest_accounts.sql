-- ── Guest accounts, removed ──────────────────────────────────────────────────
-- The "Play as Guest" path is gone from the code: POST /api/auth/guest, its
-- rate limiter, the isGuest payload field, and every UI branch that read it.
-- Nothing reads the flag any more, so the column goes too.
--
-- This does NOT remove the guest rows themselves. Guests were created by
-- routes/auth.js with a `guest_<uuid>@guest.fv` address, which is the only
-- marker left once this column is dropped — so if you want them cleared out,
-- do that FIRST, while `is_guest` is still there to select on, and check what
-- you are about to remove before removing it.
--
-- After the drop the accounts stay, and behave as ordinary ones: their names
-- are still Guest_xxxxxx and they can no longer be signed into, since the
-- passwords were random and discarded at creation.
ALTER TABLE profiles
  DROP COLUMN IF EXISTS is_guest;

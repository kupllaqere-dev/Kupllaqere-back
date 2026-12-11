const express = require("express");
const rateLimit = require("express-rate-limit");
const supabase = require("../lib/supabase");
const { createSessionClient } = require("../lib/supabase");
const auth = require("../middleware/auth");

const { xpForLevel, xpPercent, MAX_LEVEL } = require("../lib/xp");
const vials = require("../lib/vials");
const inventorySlots = require("../lib/inventorySlots");
const { spendConsumable, grantConsumable } = require("../lib/consumables");

const router = express.Router();

// Confirmation emails point back at the game's /auth/callback screen, which
// redeems the link and drops the player into the world (see fv-game/src/auth).
//
// Dev and production serve the game from different origins, so the link is
// built from the origin the request actually came from — but only if it is one
// we know about, otherwise anyone could point our confirmation emails at their
// own site. GAME_URL is a comma-separated list of allowed origins; the first
// one is the fallback for requests that arrive without an Origin header.
// Whatever ends up here must also be listed under Supabase's Redirect URLs.
const GAME_ORIGINS = (process.env.GAME_URL || "http://localhost:5173")
  .split(",")
  .map((url) => url.trim().replace(/\/+$/, ""))
  .filter(Boolean);

const authCallbackUrl = (req, type) => {
  const origin = (req.get("origin") || "").replace(/\/+$/, "");
  const base = GAME_ORIGINS.includes(origin) ? origin : GAME_ORIGINS[0];
  return `${base}/auth/callback?type=${type}`;
};

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { message: "Too many login attempts. Try again in 15 minutes." },
  standardHeaders: true,
  legacyHeaders: false,
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: { message: "Too many accounts created from this IP. Try again later." },
  standardHeaders: true,
  legacyHeaders: false,
});

// email is read-only — synced from auth.users by the DB trigger
function toPublic(profile) {
  const roles = [...new Set([profile.role || "player", ...(profile.roles || [])])];
  const needsSetup = !profile.name;
  const level = profile.level || 1;
  const xpNeeded = xpForLevel(level);
  return {
    id:           profile.id,
    name:         profile.name || "",
    email:        profile.email,
    gender:       profile.gender,
    avatar:       profile.avatar || "",
    bio:          profile.bio || "",
    selectedBadge: profile.selected_badge || null,
    isBanned:     profile.is_banned || false,
    role:         profile.role || "player",
    roles,
    level,
    coins:        profile.coins || 0,
    gems:         profile.gems || 0,
    // Wardrobe capacity. Occupancy isn't in here — the shop asks for it when
    // it opens (GET /api/store/inventory/slots), since buying and selling move
    // it far more often than this payload is refetched.
    inventorySlots: inventorySlots.slotsOf(profile),
    maxInventorySlots: inventorySlots.MAX,
    // XP earned into the current level, what the next one costs on the curve
    // (lib/xp.js), and how full the HUD's vial should be. null at the cap.
    xp:           profile.xp || 0,
    xpForNextLevel: Number.isFinite(xpNeeded) ? xpNeeded : null,
    xpPercent:    xpPercent(level, profile.xp || 0),
    maxLevel:     MAX_LEVEL,
    // Nectar/Lis vials fill from spending rather than earning (lib/vials.js) —
    // same shape as the XP fields above, one pair per currency.
    nectarProgress: profile.nectar_progress || 0,
    nectarNeeded:   vials.costForVial("nectar", profile.nectar_vials || 0),
    nectarVials:    profile.nectar_vials || 0,
    nectarPct:      vials.pct("nectar", profile.nectar_progress || 0, profile.nectar_vials || 0),
    lisProgress:    profile.lis_progress || 0,
    lisNeeded:      vials.costForVial("lis", profile.lis_vials || 0),
    lisVials:       profile.lis_vials || 0,
    lisPct:         vials.pct("lis", profile.lis_progress || 0, profile.lis_vials || 0),
    customization: profile.customization || {},
    ...(needsSetup ? { needsSetup: true } : {}),
  };
}

// ── Register ──────────────────────────────────────────────
// Uses Supabase signUp — respects project email-confirmation setting.
// Profile is created automatically by the DB trigger on auth.users insert.
router.post("/register", registerLimiter, async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ message: "Email and password are required." });
    }
    if (password.length < 6) {
      return res.status(400).json({ message: "Password must be at least 6 characters." });
    }

    const { data, error } = await createSessionClient().auth.signUp({
      email: email.toLowerCase(),
      password,
      options: { emailRedirectTo: authCallbackUrl(req, "signup") },
    });

    if (error) {
      if (error.message?.toLowerCase().includes("already registered")) {
        return res.status(409).json({ message: "Email already in use." });
      }
      throw error;
    }

    // Email confirmation required — session is null until confirmed
    if (!data.session) {
      return res.status(201).json({ message: "Check your email to confirm your account." });
    }

    // Profile was created by the DB trigger
    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", data.user.id)
      .single();
    if (profileError || !profile) return res.status(500).json({ message: "Profile creation failed." });

    res.status(201).json({ user: toPublic(profile), token: data.session.access_token, refreshToken: data.session.refresh_token });
  } catch (err) {
    console.error("Registration error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// ── Login ─────────────────────────────────────────────────
router.post("/login", loginLimiter, async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ message: "Email and password are required." });
    }

    const { data: { session }, error } = await createSessionClient().auth.signInWithPassword({
      email: email.toLowerCase(),
      password,
    });
    if (error) return res.status(401).json({ message: "Invalid email or password." });

    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", session.user.id)
      .single();
    if (profileError || !profile) return res.status(404).json({ message: "Profile not found." });

    res.json({ user: toPublic(profile), token: session.access_token, refreshToken: session.refresh_token });
  } catch (err) {
    res.status(500).json({ message: "Server error." });
  }
});

// ── Refresh ───────────────────────────────────────────────
// For clients without their own Supabase client (the admin panel): trades a
// refresh token for a new session. Refresh tokens are single-use, so the
// caller must store the refreshToken returned here in place of the old one.
const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { message: "Too many refresh attempts. Try again later." },
  standardHeaders: true,
  legacyHeaders: false,
});

router.post("/refresh", refreshLimiter, async (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken || typeof refreshToken !== "string") {
      return res.status(400).json({ message: "Refresh token is required." });
    }
    const { data, error } = await createSessionClient().auth.refreshSession({ refresh_token: refreshToken });
    if (error || !data?.session) return res.status(401).json({ message: "Session expired." });
    res.json({ token: data.session.access_token, refreshToken: data.session.refresh_token });
  } catch (err) {
    res.status(500).json({ message: "Server error." });
  }
});

// ── Me (used after OAuth redirect to fetch profile) ───────
router.get("/me", auth, async (req, res) => {
  try {
    let { data: profile } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", req.userId)
      .single();

    if (!profile) {
      // Auth user exists but profile was deleted — recreate it
      const { data: { user: authUser } } = await supabase.auth.admin.getUserById(req.userId);
      const { data: created, error: insertError } = await supabase
        .from("profiles")
        .insert({ id: req.userId, email: authUser?.email || null })
        .select()
        .single();
      if (insertError || !created) return res.status(404).json({ message: "Profile not found." });
      profile = created;
    }

    res.json({ user: toPublic(profile) });
  } catch (err) {
    console.error("Me error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// ── Setup (choose name + gender after first login) ────────
router.post("/setup", auth, async (req, res) => {
  try {
    const { name, gender } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ message: "Name is required." });
    if (gender && !["male", "female"].includes(gender)) {
      return res.status(400).json({ message: "Invalid gender." });
    }

    const update = { name: name.trim() };
    if (gender) update.gender = gender;

    const { data: profile, error } = await supabase
      .from("profiles")
      .update(update)
      .eq("id", req.userId)
      .select()
      .single();
    if (error || !profile) return res.status(404).json({ message: "User not found." });

    res.json({ user: toPublic(profile) });
  } catch (err) {
    console.error("Setup error:", err);
    res.status(500).json({ message: "Server error." });
  }
});


// ── Change display name ───────────────────────────────────
// Costs one "name_change" consumable, bought in the shop's Account tab. The
// charge is enforced here rather than only in the UI, since the endpoint is
// reachable without it. The initial name is set by POST /setup instead, which
// is free — this route is only ever a *re*name.
const NAME_MAX = 20;

router.patch("/name", auth, async (req, res) => {
  try {
    const { name } = req.body;
    if (typeof name !== "string") return res.status(400).json({ message: "Name must be a string." });
    const trimmed = name.trim();
    if (!trimmed) return res.status(400).json({ message: "Name is required." });
    if (trimmed.length > NAME_MAX) {
      return res.status(400).json({ message: `Name must be ${NAME_MAX} characters or fewer.` });
    }

    // Names are how players find each other (GET /user, whispers, mail), so
    // they have to stay unique. There is no DB constraint yet, so check here.
    // `%` and `_` are wildcards to ilike — escape them or "a%" matches everyone.
    const { data: taken } = await supabase
      .from("profiles")
      .select("id")
      .ilike("name", trimmed.replace(/[\\%_]/g, "\\$&"))
      .neq("id", req.userId)
      .limit(1);
    if (taken?.length) return res.status(409).json({ message: "That name is already taken." });

    // Spent only once the name is known to be usable, so a rejected name never
    // costs the item. Everything after this point has to put it back on failure.
    const remaining = await spendConsumable(req.userId, "name_change");
    if (remaining === null) {
      return res.status(403).json({
        message: "You need a Name Change item. Buy one in the shop's Account tab.",
      });
    }

    const { data: profile, error } = await supabase
      .from("profiles")
      .update({ name: trimmed })
      .eq("id", req.userId)
      .select("id, name")
      .single();
    if (error || !profile) {
      await grantConsumable(req.userId, "name_change").catch(() => {});
      return res.status(404).json({ message: "User not found." });
    }

    // Keep the live world in sync: the in-memory row is what new joiners get in
    // the online list, and the event refreshes nameplates already on screen.
    const players = req.app.locals.players;
    if (players) {
      for (const p of players.values()) {
        if (p.userId !== req.userId) continue;
        p.name = trimmed;
        req.app.locals.io?.emit("player:name", { id: p.id, userId: req.userId, name: trimmed });
      }
    }

    res.json({ name: trimmed, nameChangesLeft: remaining });
  } catch (err) {
    console.error("Name update error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

function extractOutfitShallow(customization) {
  const outfit = {};
  if (!customization) return outfit;
  for (const [cat, subs] of Object.entries(customization)) {
    if (!subs || typeof subs !== "object") continue;
    for (const sub of Object.keys(subs)) {
      const url = subs[sub];
      if (url) {
        outfit[cat] = { imageUrl: url };
        break;
      }
    }
  }
  return outfit;
}

// ── Lookup user by name (case-insensitive exact match) ────
router.get("/user", auth, async (req, res) => {
  try {
    const name = (req.query.name || "").trim();
    if (!name) return res.status(400).json({ message: "Name required." });
    if (name.length > 100) return res.status(400).json({ message: "Name too long." });

    const { data: user } = await supabase
      .from("profiles")
      .select("id, name, gender, bio, selected_badge, popularity")
      .ilike("name", name)
      .maybeSingle();

    if (!user) return res.status(404).json({ message: "User not found." });

    const { data: equippedRows } = await supabase
      .from("equipped_items")
      .select("slot, item_id")
      .eq("user_id", user.id);
    const outfit = {};
    if (equippedRows?.length) {
      const { data: items } = await supabase
        .from("items")
        .select("id, image_url")
        .in("id", equippedRows.map((r) => r.item_id));
      const itemMap = new Map((items || []).map((i) => [i.id, i.image_url]));
      for (const row of equippedRows) {
        const imageUrl = itemMap.get(row.item_id);
        if (imageUrl) outfit[row.slot] = { imageUrl };
      }
    }

    const { data: smRow } = await supabase
      .from("soulmates")
      .select("user_id, partner_id")
      .or(`user_id.eq.${user.id},partner_id.eq.${user.id}`)
      .eq("status", "accepted")
      .maybeSingle();

    let soulMate = null;
    if (smRow) {
      const smId = smRow.user_id === user.id ? smRow.partner_id : smRow.user_id;
      const { data: sm } = await supabase.from("profiles").select("id, name").eq("id", smId).single();
      if (sm) soulMate = { id: sm.id, name: sm.name };
    }

    res.json({
      user: {
        id:           user.id,
        name:         user.name,
        gender:       user.gender,
        bio:          user.bio || "",
        selectedBadge: user.selected_badge || null,
        popularity:   user.popularity ?? 0,
        outfit,
        soulMate,
      },
    });
  } catch (err) {
    console.error("User lookup error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// ── Update bio ────────────────────────────────────────────
router.patch("/bio", auth, async (req, res) => {
  try {
    const { bio } = req.body;
    if (typeof bio !== "string") return res.status(400).json({ message: "Bio must be a string." });
    const trimmed = bio.trim();
    if (trimmed.length > 500) return res.status(400).json({ message: "Bio must be 500 characters or fewer." });

    const { data: profile, error } = await supabase
      .from("profiles")
      .update({ bio: trimmed })
      .eq("id", req.userId)
      .select("id, bio")
      .single();
    if (error || !profile) return res.status(404).json({ message: "User not found." });

    const players = req.app.locals.players;
    if (players) {
      for (const p of players.values()) {
        if (p.userId === req.userId) p.bio = trimmed;
      }
    }

    req.app.locals.io?.emit("player:bio", { userId: req.userId, bio: trimmed });
    res.json({ bio: trimmed });
  } catch (err) {
    console.error("Bio update error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

const ALLOWED_BADGES = ["diamond", "flame", "medal", "paint", "verified"];

// ── Update badge ──────────────────────────────────────────
router.patch("/badge", auth, async (req, res) => {
  try {
    const { badge } = req.body;
    if (badge !== null && !ALLOWED_BADGES.includes(badge)) {
      return res.status(400).json({ message: "Invalid badge." });
    }

    const { data: profile, error } = await supabase
      .from("profiles")
      .update({ selected_badge: badge ?? null })
      .eq("id", req.userId)
      .select("id, selected_badge")
      .single();
    if (error || !profile) return res.status(404).json({ message: "User not found." });

    const players = req.app.locals.players;
    if (players) {
      for (const p of players.values()) {
        if (p.userId === req.userId) p.selectedBadge = badge;
      }
    }

    req.app.locals.io?.emit("player:badge", { userId: req.userId, badge });
    res.json({ selectedBadge: badge });
  } catch (err) {
    console.error("Badge update error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// ── Save profile view (pose, zoom) ──────────────────
router.patch("/profile-view", auth, async (req, res) => {
  try {
    const { poseIndex, zoomIndex } = req.body;
    if (!Number.isInteger(poseIndex) || poseIndex < 0 || poseIndex > 5)
      return res.status(400).json({ message: "Invalid poseIndex." });
    if (!Number.isInteger(zoomIndex) || zoomIndex < 0 || zoomIndex > 4)
      return res.status(400).json({ message: "Invalid zoomIndex." });

    const { error } = await supabase
      .from("profiles")
      .update({
        profile_pose_index:  poseIndex,
        profile_zoom_index:  zoomIndex,
        profile_view_locked: true,
      })
      .eq("id", req.userId);
    if (error) throw error;

    res.json({ success: true });
  } catch (err) {
    console.error("Profile view save error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// ── Clear profile view lock ───────────────────────────────
router.delete("/profile-view", auth, async (req, res) => {
  try {
    const { error } = await supabase
      .from("profiles")
      .update({
        profile_view_locked: false,
        profile_pose_index:  0,
        profile_zoom_index:  0,
      })
      .eq("id", req.userId);
    if (error) throw error;

    res.json({ success: true });
  } catch (err) {
    console.error("Profile view unlock error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// ── Save profile theme ────────────────────────────────────
router.patch("/theme", auth, async (req, res) => {
  try {
    const { themeName } = req.body;
    if (typeof themeName !== "string" || !themeName.trim())
      return res.status(400).json({ message: "Invalid theme name." });

    const { error } = await supabase
      .from("profiles")
      .update({ profile_theme: themeName.trim() })
      .eq("id", req.userId);
    if (error) throw error;

    res.json({ themeName: themeName.trim() });
  } catch (err) {
    console.error("Theme update error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// ── Update presence status ────────────────────────────────
const ALLOWED_PRESENCE = ["online", "away", "invisible"];

router.patch("/presence", auth, async (req, res) => {
  try {
    const { status } = req.body;
    if (!ALLOWED_PRESENCE.includes(status)) {
      return res.status(400).json({ message: "Invalid status. Use: online, away, invisible." });
    }

    await supabase
      .from("profiles")
      .update({ presence_status: status })
      .eq("id", req.userId);

    const online = require("../lib/online");
    online.setManualStatus(req.userId, status);
    const effective = online.getEffectiveStatus(req.userId);
    online.setLastEmitted(req.userId, effective);

    const io = req.app.locals.io;
    const socketsForUser = req.app.locals.socketsForUser;
    if (io && socketsForUser) {
      // Broadcast to all connected clients — the client filters by userId
      io.emit("friend:status", { userId: String(req.userId), status: effective, manualStatus: status });
      // Notify self (so other open tabs update)
      const selfPayload = { status: effective, manualStatus: status };
      for (const sid of socketsForUser(req.userId)) {
        io.to(sid).emit("user:status", selfPayload);
      }
    }

    res.json({ status: effective, manualStatus: status });
  } catch (err) {
    console.error("Presence update error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

module.exports = router;

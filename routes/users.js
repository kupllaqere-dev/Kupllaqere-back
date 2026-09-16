const express = require("express");
const supabase = require("../lib/supabase");
const online   = require("../lib/online");
const auth     = require("../middleware/auth");
const { awardProfileView, awardProfileLike, revokeProfileLike } = require("../lib/popularity");

const router = express.Router();

// GET /api/users/appearance/:name — public appearance data by player name
router.get("/appearance/:name", async (req, res) => {
  try {
    const { data: user, error } = await supabase
      .from("profiles")
      .select("id, gender, skin_color")
      .ilike("name", req.params.name)
      .maybeSingle();

    if (error) throw error;
    if (!user) return res.status(404).json({ message: "User not found." });

    const { data: equippedRows } = await supabase
      .from("equipped_items")
      .select("slot, item_id")
      .eq("user_id", user.id);

    const outfit = {};
    if (equippedRows && equippedRows.length > 0) {
      const itemIds = equippedRows.map((r) => r.item_id);
      const { data: items } = await supabase
        .from("items")
        .select("id, image_url")
        .in("id", itemIds);
      const itemMap = new Map((items || []).map((i) => [i.id, i.image_url]));
      for (const row of equippedRows) {
        const imageUrl = itemMap.get(row.item_id);
        if (imageUrl) outfit[row.slot] = { imageUrl };
      }
    }

    res.json({ gender: user.gender, skinColor: user.skin_color || null, outfit });
  } catch (err) {
    console.error("Appearance lookup error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// GET /api/users/:id/status — returns effective presence status and manual preference
router.get("/:id/status", async (req, res) => {
  try {
    const { id } = req.params;

    if (online.isOnline(id)) {
      return res.json({
        status:       online.getEffectiveStatus(id),
        manualStatus: online.getManualStatus(id),
      });
    }

    // User is offline — check DB for their saved manual preference
    const { data: profile } = await supabase
      .from("profiles")
      .select("presence_status")
      .eq("id", id)
      .maybeSingle();

    res.json({
      status:       "offline",
      manualStatus: profile?.presence_status || "online",
    });
  } catch (err) {
    console.error("Status fetch error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// GET /api/users/:id/profile-view — public, returns saved avatar pose/zoom
router.get("/:id/profile-view", async (req, res) => {
  try {
    const { data: profile, error } = await supabase
      .from("profiles")
      .select("profile_view_locked, profile_pose_index, profile_zoom_index, profile_theme")
      .eq("id", req.params.id)
      .maybeSingle();

    if (error) throw error;
    if (!profile) return res.status(404).json({ message: "User not found." });

    res.json({
      locked:    profile.profile_view_locked ?? false,
      poseIndex: profile.profile_pose_index  ?? 0,
      zoomIndex: profile.profile_zoom_index  ?? 0,
      themeName: profile.profile_theme       ?? "Violet Dream",
    });
  } catch (err) {
    console.error("Profile view fetch error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// GET /api/users/:id/like-state — returns whether the current user has liked this profile + current popularity
router.get("/:id/like-state", auth, async (req, res) => {
  try {
    const { id } = req.params;
    const [{ data: profile }, { data: like }] = await Promise.all([
      supabase.from("profiles").select("popularity").eq("id", id).maybeSingle(),
      supabase.from("profile_likes")
        .select("id")
        .eq("liker_id", req.userId)
        .eq("liked_id", id)
        .maybeSingle(),
    ]);
    res.json({ liked: !!like, popularity: profile?.popularity ?? 0 });
  } catch (err) {
    console.error("Like-state fetch error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// POST /api/users/:id/visit — count a profile opening towards its owner's
// popularity. Capped at one a day per visitor by lib/popularity.js, so the
// client is free to call it every time the profile is opened.
router.post("/:id/visit", auth, async (req, res) => {
  try {
    const { popularity } = await awardProfileView(req.params.id, req.userId);
    res.json({ popularity });
  } catch (err) {
    console.error("Profile visit error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// POST /api/users/:id/like — toggle like on/off; returns { liked, popularity }
router.post("/:id/like", auth, async (req, res) => {
  try {
    const { id } = req.params;
    if (id === req.userId) return res.status(400).json({ message: "Cannot like your own profile." });

    // The RPC only flips the like row — the points it's worth, and taking them
    // back on an unlike, belong to the popularity library.
    const { data, error } = await supabase.rpc("toggle_profile_like", {
      p_liker_id: req.userId,
      p_liked_id: id,
    });
    if (error) throw error;

    const { popularity } = data.liked
      ? await awardProfileLike(id, req.userId)
      : await revokeProfileLike(id, req.userId);

    res.json({ liked: data.liked, popularity });
  } catch (err) {
    console.error("Like toggle error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

module.exports = router;

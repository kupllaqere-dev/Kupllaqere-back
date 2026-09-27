const express = require("express");
const auth = require("../middleware/auth");
const supabase = require("../lib/supabase");
const catalogue = require("../lib/giftCatalogue");
const { sendSystemMail } = require("../lib/systemMail");
const { emitToUser } = require("../lib/realtime");
const { trackQuestEvent } = require("../lib/quests");
const vials = require("../lib/vials");
const { grantConsumable } = require("../lib/consumables");

const router = express.Router();

// How many gifts a profile's shelf shows. The shelf doesn't scroll, so the
// client only ever renders the newest handful — the rest stay in the table.
const SHELF_LIMIT = 40;

function giftView(row) {
  return {
    id:        row.id,
    giftId:    row.gift_id,
    name:      row.name,
    icon:      row.icon,
    kind:      row.kind,
    price:     row.price,
    createdAt: row.created_at,
    sender: row.sender
      ? { id: row.sender.id, name: row.sender.name }
      : null,
  };
}

// ── GET /api/gifts/catalogue ──────────────────────────────
// What the gift tab sells. Static, but served rather than baked into the
// client so a send can only ever be charged the price this hands out.
router.get("/catalogue", auth, (req, res) => {
  res.json({ gifts: catalogue.GIFTS, memberships: catalogue.MEMBERSHIPS });
});

// ── GET /api/gifts/received/:userId ───────────────────────
// A profile's gift shelf. Public in the same sense the profile is: anyone who
// can open the profile can see what it was sent.
router.get("/received/:userId", async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("gifts")
      .select("id, gift_id, name, icon, kind, price, created_at, sender:profiles!sender_id(id, name)")
      .eq("recipient_id", req.params.userId)
      .order("created_at", { ascending: false })
      .limit(SHELF_LIMIT);
    if (error) throw error;
    res.json({ gifts: (data || []).map(giftView) });
  } catch (err) {
    console.error("Gift shelf fetch error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// ── POST /api/gifts/send ──────────────────────────────────
// Buys one catalogue product for another player. The price comes from the
// catalogue, never from the body, and the RPC does the spend and the insert
// under one lock (migrations/create_gifts.sql).
router.post("/send", auth, async (req, res) => {
  try {
    const { recipientId, giftId } = req.body || {};
    if (!recipientId || !giftId) {
      return res.status(400).json({ message: "recipientId and giftId are required." });
    }
    if (String(recipientId) === String(req.userId)) {
      return res.status(400).json({ message: "You can't send yourself a gift." });
    }

    const product = catalogue.find(giftId);
    if (!product) return res.status(400).json({ message: "That gift doesn't exist." });

    const isMembership = catalogue.isMembership(product);

    const { data, error } = await supabase.rpc("send_gift", {
      p_sender_id:    req.userId,
      p_recipient_id: recipientId,
      p_gift_id:      product.id,
      p_name:         product.name,
      p_icon:         product.icon,
      p_kind:         isMembership ? "membership" : "gift",
      p_price:        product.price,
      p_tier:         isMembership ? product.tier : null,
      p_days:         isMembership ? product.days : null,
    });
    if (error) throw error;

    if (!data?.ok) {
      const message =
        data?.reason === "insufficient_gems"
          ? `Not enough Lis. Need ${product.price}, have ${data.gems ?? 0}.`
          : data?.reason === "recipient_not_found"
            ? "That player no longer exists."
            : data?.reason === "self"
              ? "You can't send yourself a gift."
              : "Could not send the gift.";
      return res.status(data?.reason === "recipient_not_found" ? 404 : 400).json({ message });
    }

    // Who it came from, for the mail and the live toast. The gift row already
    // has the id; the name is what the recipient actually reads.
    const { data: sender } = await supabase
      .from("profiles")
      .select("id, name")
      .eq("id", req.userId)
      .maybeSingle();
    const senderName = sender?.name || "Someone";
    const gift = { ...data.gift, sender: { id: req.userId, name: senderName } };

    // Best-effort: the gift is already paid for and stored, so neither the
    // mail nor the push may be allowed to fail the send.
    sendSystemMail(recipientId, {
      kind: "gift",
      sender: senderName,
      subject: isMembership ? `${senderName} sent you a membership` : `${senderName} sent you a gift`,
      body: isMembership
        ? `${senderName} gifted you ${product.name} — ${product.days} days. It's already active on your account.`
        : `${senderName} sent you ${product.icon} ${product.name}. It's on display on your profile.`,
    }).catch((err) => console.error("Gift mail error:", err));

    emitToUser(recipientId, "gift:received", gift);
    if (data.membership) emitToUser(recipientId, "membership:updated", data.membership);
    void trackQuestEvent(req.userId, "gift_send");

    const lis = await vials.recordSpend(supabase, grantConsumable, req.userId, "gems", product.price);

    res.json({
      success: true,
      gems: data.gems,
      gift,
      membership: data.membership ?? null,
      ...(lis ? { vial: { lis } } : {}),
    });
  } catch (err) {
    console.error("Gift send error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

module.exports = router;

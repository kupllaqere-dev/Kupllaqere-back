const express = require("express");
const auth = require("../middleware/auth");
const {
  listSystemMail,
  markRead,
  claimSystemMail,
  deleteSystemMail,
} = require("../lib/systemMail");

const router = express.Router();

// GET /api/system-mail — every system mail the player has, newest first
router.get("/", auth, async (req, res) => {
  try {
    res.json(await listSystemMail(req.userId));
  } catch (err) {
    console.error("System mail list error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// PATCH /api/system-mail/:id/read
router.patch("/:id/read", auth, async (req, res) => {
  try {
    const mail = await markRead(req.userId, req.params.id);
    if (!mail) return res.status(404).json({ message: "Mail not found." });
    res.json(mail);
  } catch (err) {
    console.error("System mail read error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// POST /api/system-mail/:id/claim — pay the rewards out
router.post("/:id/claim", auth, async (req, res) => {
  try {
    const { error, mail, balances } = await claimSystemMail(req.userId, req.params.id);
    if (error === "not_found") return res.status(404).json({ message: "Mail not found." });
    if (error === "already_claimed") return res.status(409).json({ message: "Already claimed." });
    res.json({ mail, ...balances });
  } catch (err) {
    console.error("System mail claim error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

// DELETE /api/system-mail/:id — blocked while a reward is still unclaimed
router.delete("/:id", auth, async (req, res) => {
  try {
    const { error } = await deleteSystemMail(req.userId, req.params.id);
    if (error === "not_found") return res.status(404).json({ message: "Mail not found." });
    if (error === "unclaimed") {
      return res.status(409).json({ message: "Claim the rewards before deleting this mail." });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error("System mail delete error:", err);
    res.status(500).json({ message: "Server error." });
  }
});

module.exports = router;

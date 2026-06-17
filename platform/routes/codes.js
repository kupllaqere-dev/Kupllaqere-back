const express  = require('express');
const auth     = require('../../middleware/auth');
const supabase = require('../../lib/supabase');

const router = express.Router();

async function requireAdmin(req, res, next) {
  try {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', req.userId)
      .single();
    if (profile?.role !== 'admin') {
      return res.status(403).json({ message: 'Admin access required.' });
    }
    next();
  } catch {
    return res.status(403).json({ message: 'Admin access required.' });
  }
}

// POST /api/platform/codes/redeem — redeem a code (authenticated players)
router.post('/redeem', auth, async (req, res) => {
  try {
    const raw = req.body?.code;
    if (!raw?.trim()) {
      return res.status(400).json({ message: 'Code is required.' });
    }
    const code = raw.trim().toUpperCase();

    const { data: codeRow, error: codeErr } = await supabase
      .from('redeem_codes')
      .select('*')
      .eq('code', code)
      .single();

    if (codeErr || !codeRow) {
      return res.status(404).json({ message: 'Invalid or expired code.' });
    }

    if (!codeRow.enabled) {
      return res.status(400).json({ message: 'This code is no longer active.' });
    }

    const { data: existingUse } = await supabase
      .from('redeem_code_uses')
      .select('id')
      .eq('code_id', codeRow.id)
      .eq('user_id', req.userId)
      .maybeSingle();

    if (existingUse) {
      return res.status(400).json({ message: 'You have already redeemed this code.' });
    }

    const { data: profile, error: profErr } = await supabase
      .from('profiles')
      .select('gems')
      .eq('id', req.userId)
      .single();

    if (profErr || !profile) {
      return res.status(404).json({ message: 'User not found.' });
    }

    const { error: updateErr } = await supabase
      .from('profiles')
      .update({ gems: (profile.gems ?? 0) + codeRow.lis_amount })
      .eq('id', req.userId);

    if (updateErr) throw updateErr;

    await supabase
      .from('redeem_code_uses')
      .insert({ code_id: codeRow.id, user_id: req.userId });

    const newGems = (profile.gems ?? 0) + codeRow.lis_amount;

    // Push live balance update to the game client if the player is connected
    const io             = req.app.locals.io;
    const socketsForUser = req.app.locals.socketsForUser;
    if (io && socketsForUser) {
      for (const sid of socketsForUser(req.userId)) {
        io.to(sid).emit('user:balance_update', { gems: newGems });
      }
    }

    // Best-effort platform notification
    const { error: notifErr } = await supabase.from('notifications').insert({
      user_id: req.userId,
      type:    'code_redeemed',
      title:   'Code Redeemed!',
      body:    `You received ${codeRow.lis_amount} Lis for redeeming code "${codeRow.code}".`,
      link:    '/store',
    });
    if (notifErr) console.error('Notification insert failed:', notifErr.message, notifErr.details);

    res.json({ success: true, lisAwarded: codeRow.lis_amount });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/platform/codes — list all codes (admin only)
router.get('/', auth, requireAdmin, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('redeem_codes')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/platform/codes — create a new code (admin only)
router.post('/', auth, requireAdmin, async (req, res) => {
  try {
    const raw        = req.body?.code;
    const lis_amount = parseInt(req.body?.lis_amount) || 10;

    if (!raw?.trim()) {
      return res.status(400).json({ message: 'Code is required.' });
    }
    if (lis_amount < 1) {
      return res.status(400).json({ message: 'Lis amount must be at least 1.' });
    }

    const { data, error } = await supabase
      .from('redeem_codes')
      .insert({ code: raw.trim().toUpperCase(), lis_amount, enabled: true })
      .select()
      .single();

    if (error) {
      if (error.code === '23505') {
        return res.status(409).json({ message: 'A code with that name already exists.' });
      }
      throw error;
    }

    res.status(201).json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// PATCH /api/platform/codes/:id/toggle — enable or disable a code (admin only)
router.patch('/:id/toggle', auth, requireAdmin, async (req, res) => {
  try {
    const { data: current, error: fetchErr } = await supabase
      .from('redeem_codes')
      .select('enabled')
      .eq('id', req.params.id)
      .single();

    if (fetchErr || !current) {
      return res.status(404).json({ message: 'Code not found.' });
    }

    const { data, error } = await supabase
      .from('redeem_codes')
      .update({ enabled: !current.enabled })
      .eq('id', req.params.id)
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;

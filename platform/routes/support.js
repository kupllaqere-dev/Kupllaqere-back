const express = require('express');
const { v4: uuidv4 } = require('uuid');
const auth = require('../../middleware/auth');
const supabase = require('../../lib/supabase');
const sanitizeHtml = require('sanitize-html');

function strip(str) {
  return sanitizeHtml(str, { allowedTags: [], allowedAttributes: {} });
}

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

const VALID_CATEGORIES = ['account', 'bug', 'technical', 'payment'];

// POST /api/platform/support/tickets — submit a ticket (authenticated players)
router.post('/tickets', auth, async (req, res) => {
  try {
    const { category, message } = req.body;

    if (!VALID_CATEGORIES.includes(category)) {
      return res.status(400).json({ message: 'Invalid category.' });
    }
    if (!message?.trim()) {
      return res.status(400).json({ message: 'Message is required.' });
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('platform_username, name')
      .eq('id', req.userId)
      .single();

    const { data: authUser } = await supabase.auth.admin.getUserById(req.userId);

    const { data, error } = await supabase
      .from('support_tickets')
      .insert({
        id:                uuidv4(),
        user_id:           req.userId,
        platform_username: profile?.platform_username || profile?.name || null,
        user_email:        authUser?.user?.email || null,
        category,
        message:           strip(message).trim().slice(0, 2000),
        status:            'open',
      })
      .select()
      .single();

    if (error) throw error;
    res.status(201).json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/platform/support/tickets — list all tickets (admin only)
router.get('/tickets', auth, requireAdmin, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('support_tickets')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/platform/support/tickets/:id — single ticket (admin only)
router.get('/tickets/:id', auth, requireAdmin, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('support_tickets')
      .select('*')
      .eq('id', req.params.id)
      .single();

    if (error || !data) return res.status(404).json({ message: 'Ticket not found.' });
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/platform/support/tickets/:id/reply — send a reply (admin only)
router.post('/tickets/:id/reply', auth, requireAdmin, async (req, res) => {
  try {
    const { message } = req.body;
    if (!message?.trim()) {
      return res.status(400).json({ message: 'Reply message is required.' });
    }

    const { data, error } = await supabase
      .from('support_tickets')
      .update({
        admin_reply: strip(message).trim().slice(0, 5000),
        updated_at:  new Date().toISOString(),
      })
      .eq('id', req.params.id)
      .select()
      .single();

    if (error || !data) return res.status(404).json({ message: 'Ticket not found.' });

    // Fire notification to the ticket owner (best-effort — never fails the request)
    if (data.user_id) {
      const categoryLabels = { account: 'My Account', bug: 'Bug Reports', technical: 'Technical Issues', payment: 'Payment Issues' };
      const label = categoryLabels[data.category] || data.category;
      supabase.from('notifications').insert({
        user_id: data.user_id,
        type:    'support_reply',
        title:   'Support ticket replied',
        body:    `Your ${label} support ticket has received a response from our team.`,
        link:    '/support',
      }).then(() => {}).catch(() => {});
    }

    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// PATCH /api/platform/support/tickets/:id/status — update status (admin only)
router.patch('/tickets/:id/status', auth, requireAdmin, async (req, res) => {
  try {
    const { status } = req.body;
    if (!['open', 'replied', 'closed'].includes(status)) {
      return res.status(400).json({ message: 'Invalid status.' });
    }

    const { data, error } = await supabase
      .from('support_tickets')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .select()
      .single();

    if (error || !data) return res.status(404).json({ message: 'Ticket not found.' });
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;

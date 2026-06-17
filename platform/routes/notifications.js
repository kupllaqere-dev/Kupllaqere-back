const express = require('express');
const auth    = require('../../middleware/auth');
const supabase = require('../../lib/supabase');

const router = express.Router();

// GET /api/platform/notifications?page=1&limit=10
router.get('/', auth, async (req, res) => {
  try {
    const page  = Math.max(1, parseInt(req.query.page)  || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 10);
    const from  = (page - 1) * limit;
    const to    = from + limit - 1;

    const { data, error, count } = await supabase
      .from('notifications')
      .select('*', { count: 'exact' })
      .eq('user_id', req.userId)
      .order('created_at', { ascending: false })
      .range(from, to);

    if (error) throw error;
    res.json({ notifications: data, total: count, page, limit });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/platform/notifications/unread-count
router.get('/unread-count', auth, async (req, res) => {
  try {
    const { count, error } = await supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', req.userId)
      .eq('read', false);

    if (error) throw error;
    res.json({ count: count ?? 0 });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/platform/notifications/recent?limit=3
router.get('/recent', auth, async (req, res) => {
  try {
    const limit = Math.min(10, parseInt(req.query.limit) || 3);

    const { data, error } = await supabase
      .from('notifications')
      .select('*')
      .eq('user_id', req.userId)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) throw error;
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// PATCH /api/platform/notifications/:id/read
router.patch('/:id/read', auth, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('notifications')
      .update({ read: true })
      .eq('id', req.params.id)
      .eq('user_id', req.userId)
      .select()
      .single();

    if (error || !data) return res.status(404).json({ message: 'Notification not found.' });
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// PATCH /api/platform/notifications/read-all
router.patch('/read-all', auth, async (req, res) => {
  try {
    const { error } = await supabase
      .from('notifications')
      .update({ read: true })
      .eq('user_id', req.userId)
      .eq('read', false);

    if (error) throw error;
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;

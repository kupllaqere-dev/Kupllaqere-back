const express = require('express');
const router = express.Router();
const supabase = require('../../lib/supabase');

// GET /api/platform/players/popular
router.get('/popular', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('id, name, platform_username, popularity')
      .eq('is_guest', false)
      .order('popularity', { ascending: false })
      .limit(3);

    if (error) throw error;
    res.json(data || []);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/platform/players/:id/view — increment popularity (best-effort, no auth required)
router.post('/:id/view', async (req, res) => {
  try {
    const { error } = await supabase.rpc('increment_popularity', { p_id: req.params.id });
    if (error) throw error;
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/platform/players/chess-leaderboard
router.get('/chess-leaderboard', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('id, name, platform_username, chess_rating')
      .eq('is_guest', false)
      .order('chess_rating', { ascending: false })
      .limit(3);

    if (error) throw error;
    res.json(data || []);
  } catch (err) {
    console.error('Chess leaderboard error:', err);
    res.status(500).json({ message: err.message });
  }
});

// GET /api/platform/players/search?q=...
router.get('/search', async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (q.length < 3) return res.json([]);

    const { data, error } = await supabase
      .from('profiles')
      .select('id, name, platform_username')
      .or(`platform_username.ilike.%${q}%,name.ilike.%${q}%`)
      .limit(6);

    if (error) throw error;
    res.json(data || []);
  } catch (err) {
    console.error('Player search error:', err);
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;

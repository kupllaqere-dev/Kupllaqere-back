const express = require('express');
const router = express.Router();
const supabase = require('../../lib/supabase');
const auth = require('../../middleware/auth');
const requireAdmin = require('../../middleware/admin');
const sanitizeHtml = require('sanitize-html');

function strip(str) {
  return sanitizeHtml(str, { allowedTags: [], allowedAttributes: {} });
}

// GET /api/platform/forum/posts?limit=N
router.get('/posts', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 50, 100);
    const category = req.query.category;

    let query = supabase
      .from('forum_posts')
      .select('id, title, author_name, category, category_color, is_pinned, reply_count, created_at, updated_at')
      .order('is_pinned', { ascending: false })
      .order('updated_at', { ascending: false })
      .limit(limit);

    if (category) query = query.eq('category', category);

    const { data, error } = await query;
    if (error) throw error;
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/platform/forum/posts
router.post('/posts', auth, async (req, res) => {
  try {
    const { title, body, category = 'General', category_color = '#8b5cf6' } = req.body;

    if (!title?.trim()) return res.status(400).json({ message: 'Title is required.' });
    if (!body?.trim())  return res.status(400).json({ message: 'Body is required.' });

    const { data: profile } = await supabase
      .from('profiles')
      .select('name')
      .eq('id', req.userId)
      .single();

    const { data, error } = await supabase
      .from('forum_posts')
      .insert({
        title:          strip(title).trim().slice(0, 200),
        body:           strip(body).trim().slice(0, 10000),
        author_id:      req.userId,
        author_name:    profile?.name || 'Anonymous',
        category:       category.slice(0, 50),
        category_color,
      })
      .select()
      .single();

    if (error) throw error;
    res.status(201).json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/platform/forum/posts/:id
router.get('/posts/:id', async (req, res) => {
  try {
    const { id } = req.params;

    const [postResult, repliesResult] = await Promise.all([
      supabase.from('forum_posts').select('*').eq('id', id).single(),
      supabase.from('forum_replies').select('*').eq('post_id', id).order('created_at', { ascending: true }),
    ]);

    if (postResult.error || !postResult.data) {
      return res.status(404).json({ message: 'Thread not found.' });
    }

    res.json({ post: postResult.data, replies: repliesResult.data || [] });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/platform/forum/posts/:id/replies
router.post('/posts/:id/replies', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { body, parent_reply_id = null } = req.body;

    if (!body?.trim()) return res.status(400).json({ message: 'Reply body is required.' });

    const { data: post } = await supabase
      .from('forum_posts')
      .select('id')
      .eq('id', id)
      .single();

    if (!post) return res.status(404).json({ message: 'Thread not found.' });

    if (parent_reply_id) {
      const { data: parent } = await supabase
        .from('forum_replies')
        .select('id')
        .eq('id', parent_reply_id)
        .single();
      if (!parent) return res.status(404).json({ message: 'Parent reply not found.' });
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('name')
      .eq('id', req.userId)
      .single();

    const { data, error } = await supabase
      .from('forum_replies')
      .insert({
        post_id:         id,
        author_id:       req.userId,
        author_name:     profile?.name || 'Anonymous',
        body:            strip(body).trim().slice(0, 5000),
        parent_reply_id: parent_reply_id || null,
      })
      .select()
      .single();

    if (error) throw error;
    res.status(201).json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/platform/forum/posts/:id/report
router.post('/posts/:id/report', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { reason = '' } = req.body;

    const { data: post } = await supabase
      .from('forum_posts')
      .select('id, body, author_name')
      .eq('id', id)
      .single();
    if (!post) return res.status(404).json({ message: 'Post not found.' });

    const { error } = await supabase
      .from('forum_reports')
      .insert({
        reporter_id: req.userId,
        post_id:     id,
        content:     post.body.slice(0, 500),
        author_name: post.author_name,
        reason:      strip(reason).trim().slice(0, 500),
      });
    if (error) throw error;
    res.status(201).json({ message: 'Report submitted.' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/platform/forum/replies/:id/report
router.post('/replies/:id/report', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { reason = '' } = req.body;

    const { data: reply } = await supabase
      .from('forum_replies')
      .select('id, body, author_name, post_id')
      .eq('id', id)
      .single();
    if (!reply) return res.status(404).json({ message: 'Reply not found.' });

    const { error } = await supabase
      .from('forum_reports')
      .insert({
        reporter_id: req.userId,
        reply_id:    id,
        content:     reply.body.slice(0, 500),
        author_name: reply.author_name,
        reason:      strip(reason).trim().slice(0, 500),
      });
    if (error) throw error;
    res.status(201).json({ message: 'Report submitted.' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/platform/forum/reports  (admin)
router.get('/reports', requireAdmin, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('forum_reports')
      .select('id, reporter_id, post_id, reply_id, content, author_name, reason, resolved, created_at')
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw error;

    const replyIds = data.filter(r => r.reply_id).map(r => r.reply_id);
    let replyPostMap = {};
    if (replyIds.length > 0) {
      const { data: replies } = await supabase
        .from('forum_replies')
        .select('id, post_id')
        .in('id', replyIds);
      if (replies) replies.forEach(r => { replyPostMap[r.id] = r.post_id; });
    }

    res.json(data.map(r => ({
      ...r,
      thread_post_id: r.post_id || (r.reply_id ? replyPostMap[r.reply_id] : null),
    })));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// PATCH /api/platform/forum/reports/:id/resolve  (admin)
router.patch('/reports/:id/resolve', requireAdmin, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('forum_reports')
      .update({ resolved: true })
      .eq('id', req.params.id)
      .select()
      .single();
    if (error) throw error;
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// DELETE /api/platform/forum/posts/:id  (admin)
router.delete('/posts/:id', requireAdmin, async (req, res) => {
  try {
    const { error } = await supabase
      .from('forum_posts')
      .delete()
      .eq('id', req.params.id);
    if (error) throw error;
    res.json({ message: 'Post deleted.' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// DELETE /api/platform/forum/replies/:id  (admin)
router.delete('/replies/:id', requireAdmin, async (req, res) => {
  try {
    const { error } = await supabase
      .from('forum_replies')
      .delete()
      .eq('id', req.params.id);
    if (error) throw error;
    res.json({ message: 'Reply deleted.' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;

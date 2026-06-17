const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const { v4: uuidv4 } = require('uuid');
const auth = require('../../middleware/auth');
const supabase = require('../../lib/supabase');
const { uploadFile, deleteFiles } = require('../../lib/storage');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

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

// GET /api/platform/news
router.get('/', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 50, 100);
    const { data, error } = await supabase
      .from('platform_news')
      .select('id, title, content, image_url, author_name, created_at')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/platform/news/:id
router.get('/:id', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('platform_news')
      .select('*')
      .eq('id', req.params.id)
      .single();
    if (error || !data) return res.status(404).json({ message: 'Article not found.' });
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/platform/news
router.post('/', auth, requireAdmin, upload.single('image'), async (req, res) => {
  try {
    const { title, content } = req.body;

    if (!title?.trim()) return res.status(400).json({ message: 'Title is required.' });
    if (!content?.trim()) return res.status(400).json({ message: 'Content is required.' });
    if (!req.file) return res.status(400).json({ message: 'Image is required.' });

    const { data: profile } = await supabase
      .from('profiles')
      .select('name')
      .eq('id', req.userId)
      .single();

    const articleId = uuidv4();
    const webpBuffer = await sharp(req.file.buffer).webp({ quality: 85 }).toBuffer();
    const imageUrl = await uploadFile(`platform/news/${articleId}.webp`, webpBuffer, 'image/webp');

    const { data, error } = await supabase
      .from('platform_news')
      .insert({
        id:          articleId,
        title:       title.trim().slice(0, 200),
        content:     content.trim().slice(0, 50000),
        image_url:   imageUrl,
        author_id:   req.userId,
        author_name: profile?.name || 'Admin',
      })
      .select()
      .single();
    if (error) throw error;

    res.status(201).json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// DELETE /api/platform/news/:id
router.delete('/:id', auth, requireAdmin, async (req, res) => {
  try {
    const { data: article } = await supabase
      .from('platform_news')
      .select('id')
      .eq('id', req.params.id)
      .single();
    if (!article) return res.status(404).json({ message: 'Article not found.' });

    await supabase.from('platform_news').delete().eq('id', req.params.id);
    await deleteFiles([`platform/news/${req.params.id}.webp`]);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;

const express  = require('express');
const multer   = require('multer');
const sharp    = require('sharp');
const { v4: uuidv4 } = require('uuid');
const auth     = require('../../middleware/auth');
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

// GET /api/platform/competitions
router.get('/', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('platform_competitions')
      .select('id, title, description, image_url, reg_start, reg_end, voting_end, author_name, created_at')
      .order('created_at', { ascending: false });
    if (error) throw error;
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/platform/competitions/:id
router.get('/:id', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('platform_competitions')
      .select('*')
      .eq('id', req.params.id)
      .single();
    if (error || !data) return res.status(404).json({ message: 'Competition not found.' });
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/platform/competitions/:id/entries  (optional auth — reveals liked_by_me)
router.get('/:id/entries', async (req, res) => {
  try {
    let userId = null;
    const header = req.headers.authorization;
    if (header?.startsWith('Bearer ')) {
      try {
        const { data: { user } } = await supabase.auth.getUser(header.split(' ')[1]);
        if (user) userId = user.id;
      } catch {}
    }

    const { data: entries, error } = await supabase
      .from('competition_entries')
      .select('id, user_id, username, image_url, created_at')
      .eq('competition_id', req.params.id)
      .order('created_at', { ascending: true });
    if (error) throw error;

    if (!entries.length) return res.json([]);

    const entryIds = entries.map(e => e.id);
    const { data: votes } = await supabase
      .from('competition_votes')
      .select('entry_id, voter_id')
      .in('entry_id', entryIds);

    const counts  = {};
    const likedBy = new Set();
    for (const v of (votes || [])) {
      counts[v.entry_id] = (counts[v.entry_id] || 0) + 1;
      if (userId && v.voter_id === userId) likedBy.add(v.entry_id);
    }

    res.json(entries.map(e => ({
      ...e,
      like_count:   counts[e.id] || 0,
      liked_by_me:  likedBy.has(e.id),
    })));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/platform/competitions/:id/entries/:entryId/like  (toggle)
router.post('/:id/entries/:entryId/like', auth, async (req, res) => {
  try {
    const { data: comp } = await supabase
      .from('platform_competitions')
      .select('reg_end, voting_end')
      .eq('id', req.params.id)
      .single();
    if (!comp) return res.status(404).json({ message: 'Competition not found.' });

    const now     = Date.now();
    const regEnd  = new Date(comp.reg_end).getTime();
    const voteEnd = new Date(comp.voting_end).getTime();
    if (now < regEnd)  return res.status(400).json({ message: 'Voting has not started yet.' });
    if (now >= voteEnd) return res.status(400).json({ message: 'Voting is closed.' });

    const { data: entry } = await supabase
      .from('competition_entries')
      .select('id, user_id')
      .eq('id', req.params.entryId)
      .eq('competition_id', req.params.id)
      .single();
    if (!entry) return res.status(404).json({ message: 'Entry not found.' });
    if (entry.user_id === req.userId) {
      return res.status(400).json({ message: 'You cannot like your own entry.' });
    }

    const { data: existing } = await supabase
      .from('competition_votes')
      .select('id')
      .eq('entry_id', req.params.entryId)
      .eq('voter_id', req.userId)
      .maybeSingle();

    if (existing) {
      await supabase.from('competition_votes').delete().eq('id', existing.id);
      return res.json({ liked: false });
    }

    await supabase.from('competition_votes').insert({
      competition_id: req.params.id,
      entry_id:       req.params.entryId,
      voter_id:       req.userId,
    });
    res.json({ liked: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/platform/competitions/:id/my-entry  (requires auth)
router.get('/:id/my-entry', auth, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('competition_entries')
      .select('id, image_url, created_at')
      .eq('competition_id', req.params.id)
      .eq('user_id', req.userId)
      .maybeSingle();
    if (error) throw error;
    res.json({ registered: !!data, entry: data || null });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/platform/competitions/:id/register
router.post('/:id/register', auth, upload.single('image'), async (req, res) => {
  try {
    const { data: comp, error: compErr } = await supabase
      .from('platform_competitions')
      .select('id, reg_start, reg_end')
      .eq('id', req.params.id)
      .single();
    if (compErr || !comp) return res.status(404).json({ message: 'Competition not found.' });

    const now      = Date.now();
    const regStart = new Date(comp.reg_start).getTime();
    const regEnd   = new Date(comp.reg_end).getTime();
    if (now < regStart) return res.status(400).json({ message: 'Registrations have not opened yet.' });
    if (now >= regEnd)  return res.status(400).json({ message: 'Registrations are closed.' });

    const { data: existing } = await supabase
      .from('competition_entries')
      .select('id')
      .eq('competition_id', req.params.id)
      .eq('user_id', req.userId)
      .maybeSingle();
    if (existing) return res.status(409).json({ message: 'You are already registered for this competition.' });

    if (!req.file) return res.status(400).json({ message: 'Image is required.' });

    const { data: profile } = await supabase
      .from('profiles')
      .select('platform_username, name')
      .eq('id', req.userId)
      .single();

    const entryId    = uuidv4();
    const webpBuffer = await sharp(req.file.buffer).webp({ quality: 85 }).toBuffer();
    const imageUrl   = await uploadFile(
      `platform/competition-entries/${req.params.id}/${entryId}.webp`,
      webpBuffer,
      'image/webp'
    );

    const { data, error } = await supabase
      .from('competition_entries')
      .insert({
        id:             entryId,
        competition_id: req.params.id,
        user_id:        req.userId,
        username:       profile?.platform_username || profile?.name || 'Unknown',
        image_url:      imageUrl,
      })
      .select()
      .single();
    if (error) throw error;

    res.status(201).json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/platform/competitions  (admin create)
router.post('/', auth, requireAdmin, upload.single('image'), async (req, res) => {
  try {
    const { title, description, reg_start, reg_end, voting_end } = req.body;

    if (!title?.trim())       return res.status(400).json({ message: 'Title is required.' });
    if (!description?.trim()) return res.status(400).json({ message: 'Description is required.' });
    if (!reg_start)           return res.status(400).json({ message: 'Registration start date is required.' });
    if (!reg_end)             return res.status(400).json({ message: 'Registration end date is required.' });
    if (!voting_end)          return res.status(400).json({ message: 'Voting end date is required.' });
    if (!req.file)            return res.status(400).json({ message: 'Image is required.' });

    const start  = new Date(`${reg_start}T00:00:00.000Z`);
    const end    = new Date(`${reg_end}T00:00:00.000Z`);
    const voting = new Date(`${voting_end}T00:00:00.000Z`);

    if (isNaN(start) || isNaN(end) || isNaN(voting)) {
      return res.status(400).json({ message: 'Invalid date format.' });
    }
    if (end <= start)  return res.status(400).json({ message: 'Registration end must be after registration start.' });
    if (voting <= end) return res.status(400).json({ message: 'Voting end must be after registration end.' });

    const { data: profile } = await supabase
      .from('profiles')
      .select('name')
      .eq('id', req.userId)
      .single();

    const competitionId = uuidv4();
    const webpBuffer    = await sharp(req.file.buffer).webp({ quality: 85 }).toBuffer();
    const imageUrl      = await uploadFile(`platform/competitions/${competitionId}.webp`, webpBuffer, 'image/webp');

    const { data, error } = await supabase
      .from('platform_competitions')
      .insert({
        id:          competitionId,
        title:       title.trim().slice(0, 200),
        description: description.trim().slice(0, 10000),
        image_url:   imageUrl,
        reg_start:   start.toISOString(),
        reg_end:     end.toISOString(),
        voting_end:  voting.toISOString(),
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

// DELETE /api/platform/competitions/:id
router.delete('/:id', auth, requireAdmin, async (req, res) => {
  try {
    const { data: competition } = await supabase
      .from('platform_competitions')
      .select('id')
      .eq('id', req.params.id)
      .single();
    if (!competition) return res.status(404).json({ message: 'Competition not found.' });

    await supabase.from('platform_competitions').delete().eq('id', req.params.id);
    await deleteFiles([`platform/competitions/${req.params.id}.webp`]);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;

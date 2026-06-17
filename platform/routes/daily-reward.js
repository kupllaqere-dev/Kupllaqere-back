const express  = require('express');
const auth     = require('../../middleware/auth');
const supabase = require('../../lib/supabase');

const router = express.Router();

function todayUTC() {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD
}

function yesterdayUTC() {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function coinsForStreak(streak) {
  return 100 + (streak - 1) * 50;
}

function buildStatus(row) {
  const today     = todayUTC();
  const yesterday = yesterdayUTC();

  const claimedToday   = row?.last_claimed === today;
  const isConsecutive  = row?.last_claimed === yesterday;
  const storedStreak   = row?.streak ?? 0;

  if (claimedToday) {
    return {
      streak:       storedStreak,
      claimedToday: true,
      todayCoins:   coinsForStreak(storedStreak),
      tomorrowCoins: coinsForStreak(storedStreak + 1),
    };
  }

  const nextStreak = isConsecutive ? storedStreak + 1 : 1;
  return {
    streak:       nextStreak,
    claimedToday: false,
    todayCoins:   coinsForStreak(nextStreak),
    tomorrowCoins: coinsForStreak(nextStreak + 1),
  };
}

// GET /api/platform/daily-reward — current streak + reward amounts
router.get('/', auth, async (req, res) => {
  try {
    const { data: row } = await supabase
      .from('daily_rewards')
      .select('streak, last_claimed')
      .eq('user_id', req.userId)
      .maybeSingle();

    res.json(buildStatus(row));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/platform/daily-reward/claim — claim today's reward
router.post('/claim', auth, async (req, res) => {
  try {
    const today     = todayUTC();
    const yesterday = yesterdayUTC();

    const { data: row } = await supabase
      .from('daily_rewards')
      .select('streak, last_claimed')
      .eq('user_id', req.userId)
      .maybeSingle();

    if (row?.last_claimed === today) {
      return res.status(400).json({ message: 'Already claimed today. Come back tomorrow!' });
    }

    const isConsecutive = row?.last_claimed === yesterday;
    const newStreak     = isConsecutive ? (row.streak ?? 0) + 1 : 1;
    const coinsAwarded  = coinsForStreak(newStreak);

    // Upsert streak row
    await supabase.from('daily_rewards').upsert({
      user_id:      req.userId,
      streak:       newStreak,
      last_claimed: today,
    });

    // Add coins to profile
    const { data: profile } = await supabase
      .from('profiles')
      .select('coins')
      .eq('id', req.userId)
      .single();

    const newCoins = (profile?.coins ?? 0) + coinsAwarded;
    await supabase.from('profiles').update({ coins: newCoins }).eq('id', req.userId);

    // Push live balance update to game client
    const io             = req.app.locals.io;
    const socketsForUser = req.app.locals.socketsForUser;
    if (io && socketsForUser) {
      for (const sid of socketsForUser(req.userId)) {
        io.to(sid).emit('user:balance_update', { coins: newCoins });
      }
    }

    // Platform notification
    const { error: notifErr } = await supabase.from('notifications').insert({
      user_id: req.userId,
      type:    'daily_reward',
      title:   'Daily Reward Claimed!',
      body:    `You claimed your day-${newStreak} reward: +${coinsAwarded} coins. ${newStreak > 1 ? `🔥 ${newStreak}-day streak!` : 'Keep it up!'}`,
      link:    '/',
    });
    if (notifErr) console.error('Daily reward notification failed:', notifErr.message);

    res.json({ success: true, coinsAwarded, newStreak, newCoins });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;

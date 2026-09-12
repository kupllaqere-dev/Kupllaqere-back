/**
 * The level curve.
 *
 * XP_TO_REACH[n] is the XP a player has to earn *while at level n-1* before
 * they tip over into level n — so reaching level 2 costs 10,000, and level 1
 * costs nothing because everyone starts there. The design is deliberately not
 * monotonic (see 59, 79) so the table is stored verbatim rather than generated
 * from a formula.
 *
 * profiles.xp holds XP earned into the *current* level only, so a player's
 * progress bar is xp / xpForLevel(level). Nothing stores lifetime XP; if that
 * is ever needed, totalXpToReach() sums the table.
 */

/** Index is the level being reached; index 0 is a placeholder so levels line up. */
const XP_TO_REACH = [
  0,
  0, // 1
  10000, // 2
  10857, // 3
  11787, // 4
  12797, // 5
  13893, // 6
  15083, // 7
  16375, // 8
  17778, // 9
  19301, // 10
  20954, // 11
  22749, // 12
  24697, // 13
  26812, // 14
  29108, // 15
  31601, // 16
  34308, // 17
  37247, // 18
  40437, // 19
  43900, // 20
  71490, // 21  ← 1.5× jump
  77613, // 22
  84261, // 23
  91478, // 24
  99313, // 25
  107819, // 26
  117054, // 27
  127080, // 28
  137965, // 29
  149782, // 30
  162611, // 31
  176539, // 32
  191660, // 33
  208076, // 34
  225898, // 35
  245246, // 36
  266252, // 37
  289057, // 38
  313815, // 39
  340694, // 40
  554812, // 41  ← 1.5× jump
  602332, // 42
  653923, // 43
  709932, // 44
  770739, // 45
  836754, // 46
  908423, // 47
  986231, // 48
  1070703, // 49
  1162410, // 50
  1261972, // 51
  1370062, // 52
  1487410, // 53
  1614809, // 54
  1753120, // 55
  1903277, // 56
  2066295, // 57
  2243276, // 58
  2435416, // 59
  2644013, // 60
  4305714, // 61  ← 1.5× jump
  4674504, // 62
  5074882, // 63
  5509552, // 64
  5981453, // 65
  6493772, // 66
  7049972, // 67
  7653812, // 68
  8309371, // 69
  9021080, // 70
  9793748, // 71
  10632596, // 72
  11543292, // 73
  12531990, // 74
  13605372, // 75
  14770690, // 76
  16035819, // 77
  17409308, // 78
  18900439, // 79
  20519287, // 80
  33415187, // 81  ← 1.5× jump
  36277243, // 82
  39384438, // 83
  42757768, // 84
  46420028, // 85
  50395966, // 86
  54712448, // 87
  59398643, // 88
  64486217, // 89
  70009548, // 90
  114008940, // 91  ← 1.5× jump
  123773959, // 92
  134375365, // 93
  145884796, // 94
  158380025, // 95
  171945487, // 96
  186672849, // 97
  202661630, // 98
  220019871, // 99
  300000000, // 100
];

/** Nobody levels past this — XP stops accumulating once it's reached. */
const MAX_LEVEL = XP_TO_REACH.length - 1;

function clampLevel(level) {
  const n = Math.trunc(Number(level) || 1);
  if (n < 1) return 1;
  if (n > MAX_LEVEL) return MAX_LEVEL;
  return n;
}

/**
 * XP the player still has to bank at `level` to reach the next one.
 * Infinity at the cap, so the rollover loop below terminates.
 */
function xpForLevel(level) {
  const current = clampLevel(level);
  if (current >= MAX_LEVEL) return Infinity;
  return XP_TO_REACH[current + 1];
}

/** Lifetime XP a player would have earned by the time they reach `level`. */
function totalXpToReach(level) {
  const target = clampLevel(level);
  let total = 0;
  for (let n = 2; n <= target; n += 1) total += XP_TO_REACH[n];
  return total;
}

/**
 * Adds XP to a level/xp pair and rolls it over as many times as the curve
 * allows. At MAX_LEVEL the bar is pinned full and the overflow is dropped.
 */
function addXp(level, xp, amount) {
  let nextLevel = clampLevel(level);
  let nextXp = Math.max(0, Math.trunc(Number(xp) || 0)) + Math.max(0, Math.trunc(Number(amount) || 0));

  while (nextLevel < MAX_LEVEL && nextXp >= XP_TO_REACH[nextLevel + 1]) {
    nextXp -= XP_TO_REACH[nextLevel + 1];
    nextLevel += 1;
  }
  if (nextLevel >= MAX_LEVEL) nextXp = 0;

  return { level: nextLevel, xp: nextXp };
}

/** How full the HUD's vial should be, 0-100. */
function xpPercent(level, xp) {
  const needed = xpForLevel(level);
  if (!Number.isFinite(needed)) return 100;
  const earned = Math.max(0, Number(xp) || 0);
  return Math.min(100, (earned / needed) * 100);
}

module.exports = {
  XP_TO_REACH,
  MAX_LEVEL,
  xpForLevel,
  totalXpToReach,
  addXp,
  xpPercent,
};

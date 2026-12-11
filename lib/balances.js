const { xpForLevel, xpPercent, MAX_LEVEL } = require("./xp");

/** The balance shape the client's handleBalancesChanged reads. */
function balancesOf(profile) {
  const level = profile.level ?? 1;
  const xp = profile.xp ?? 0;
  const needed = xpForLevel(level);
  return {
    coins: profile.coins ?? 0,
    gems: profile.gems ?? 0,
    level,
    xp,
    xpForNextLevel: Number.isFinite(needed) ? needed : null,
    xpPercent: xpPercent(level, xp),
    maxLevel: MAX_LEVEL,
  };
}

module.exports = { balancesOf };

/**
 * A socket handle the plain library modules can reach.
 *
 * Routes get `req.app.locals.io`, but the libs under lib/ are called from
 * places that have no request — a reward paid deep inside a harvest, say — and
 * still need to push something to the player who is sitting in the game right
 * now. server.js registers the server's io here once at boot; until it does,
 * every emit is a no-op, so nothing has to care whether sockets are up yet.
 */

let io = null;
let socketsForUser = () => [];
let presenceOf = () => null;

function register(nextIo, nextSocketsForUser, nextPresenceOf) {
  io = nextIo;
  socketsForUser = nextSocketsForUser || (() => []);
  presenceOf = nextPresenceOf || (() => null);
}

/** Fires `event` at every socket the given player currently has open. */
function emitToUser(userId, event, payload) {
  if (!io || !userId) return;
  for (const sid of socketsForUser(String(userId))) {
    io.to(sid).emit(event, payload);
  }
}

/** Fires `event` at everyone in a socket.io room — a shared map, say. */
function emitToRoom(room, event, payload) {
  if (!io || !room) return;
  io.to(room).emit(event, payload);
}

/**
 * Where a signed-in player is standing right now, from their live socket:
 * { map, x, y } — or null if they aren't in the game. This is the server's own
 * record (set by player:join / player:map / player:move), so features like NPC
 * dialogue can check "is this player actually on that map?".
 */
function getPlayerPresence(userId) {
  if (!userId) return null;
  return presenceOf(String(userId)) || null;
}

module.exports = { register, emitToUser, emitToRoom, getPlayerPresence };

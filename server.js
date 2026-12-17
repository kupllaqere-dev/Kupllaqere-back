require("dotenv").config();
const express = require("express");
const http = require("http");
const path = require("path");
const cors = require("cors");
const { Server } = require("socket.io");
const authRoutes = require("./routes/auth");
const itemRoutes = require("./routes/items");
const friendRoutes = require("./routes/friends");
const soulMateRoutes = require("./routes/soulmate");
const userRoutes = require("./routes/users");
const mailRoutes = require("./routes/mail");
const systemMailRoutes = require("./routes/system-mail");
const adminRoutes = require("./routes/admin");
const creatorRoutes = require("./routes/creator");
const storeRoutes = require("./routes/store");
const giftRoutes = require("./routes/gifts");
const guestBookRoutes = require("./routes/guestbook");
const seedRoutes = require("./routes/seeds");
const consumableRoutes = require("./routes/consumables");
const farmRoutes = require("./routes/farm");
const npcRoutes = require("./routes/npcs");
const adminNpcRoutes = require("./routes/adminNpcs");
const mapRoutes = require("./routes/maps");
const adminMapRoutes = require("./routes/adminMaps");
const adminQuestRoutes = require("./routes/adminQuests");
const devRoutes = require("./routes/dev");
const { router: guestbookStickerRoutes, VALID_ASSET_IDS: STICKER_ASSET_IDS, MAX_STICKERS } = require("./routes/guestbook-stickers");
const platformForumRoutes = require("./platform/routes/forum");
const platformPlayersRoutes = require("./platform/routes/players");
const platformNewsRoutes = require("./platform/routes/news");
const platformCompetitionsRoutes = require("./platform/routes/competitions");
const platformSupportRoutes = require("./platform/routes/support");
const platformNotificationsRoutes = require("./platform/routes/notifications");
const platformCodesRoutes       = require("./platform/routes/codes");
const platformDailyRewardRoutes = require("./platform/routes/daily-reward");
const supabase = require("./lib/supabase");
const { CATEGORY_SUBCATEGORIES } = require("./lib/categories");
const online = require("./lib/online");
const { SeedSpawner } = require("./lib/seedSpawner");
const { grantSeed } = require("./lib/seedInventory");
const { register: registerRealtime } = require("./lib/realtime");
const { startAtlasWorker } = require("./workers/atlasWorker");
const mining = require("./lib/mining");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── Maps ───────────────────────────────────────────────────────────────────
// Each map is its own socket.io room: presence, movement, outfits and chat are
// only ever broadcast to the room the sender is standing in. Must stay in sync
// with the client's MAPS registry (fv-game/src/game/MapManager.js).
const { MAP_IDS } = require("./lib/maps");
const DEFAULT_MAP = "garden";
// The map seeds drop in. They are sown in the Farm's planter.
const SEED_MAP = "garden";

function normalizeMap(value) {
  return MAP_IDS.includes(value) ? value : DEFAULT_MAP;
}

// Maps nobody shares: a map listed here gets a room per player, keyed by owner.
// Empty for now — the Farm used to be private, but its beds are communal (see
// lib/farm.js), so everyone standing there shares one room.
const PRIVATE_MAPS = new Set();

function mapRoom(mapId, ownerKey) {
  return PRIVATE_MAPS.has(mapId) ? `map:${mapId}:${ownerKey}` : `map:${mapId}`;
}

/**
 * The room a player is in. Signed-out players in a private map get a room to
 * themselves — keyed by socket, since there's no account to key it to.
 */
function roomOf(player) {
  return mapRoom(player.map, player.userId || `anon:${player.id}`);
}

/** Every player currently standing in `mapId`, across all of its rooms. */
function playersInMap(mapId) {
  const list = [];
  for (const p of players.values()) if (p.map === mapId) list.push(p);
  return list;
}

/** Every player who can see what `player` sees. */
function playersWith(player) {
  const room = roomOf(player);
  const list = [];
  for (const p of players.values()) if (roomOf(p) === room) list.push(p);
  return list;
}

// Skin tint is a plain "#rrggbb"; anything else means "use the base's own tone".
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
function normalizeSkinColor(value) {
  if (typeof value !== "string") return null;
  const hex = value.trim().toLowerCase();
  return HEX_COLOR.test(hex) ? hex : null;
}

// Build full outfit object from equipped_items table
async function buildOutfit(userId) {
  const outfit = {};
  if (!userId) return outfit;
  const { data: equippedRows } = await supabase
    .from("equipped_items")
    .select("slot, item_id")
    .eq("user_id", userId);
  if (!equippedRows || equippedRows.length === 0) return outfit;
  const itemIds = equippedRows.map((r) => r.item_id);
  const { data: items } = await supabase
    .from("items")
    .select("id, image_url")
    .in("id", itemIds);
  const itemMap = new Map((items || []).map((i) => [i.id, i.image_url]));
  for (const row of equippedRows) {
    const imageUrl = itemMap.get(row.item_id);
    if (imageUrl) outfit[row.slot] = { itemId: row.item_id, imageUrl };
  }
  return outfit;
}

// Build outfit summaries for a batch of userIds from equipped_items
async function buildOutfitsBatch(userIds) {
  if (!userIds || userIds.length === 0) return {};
  const { data: equippedRows } = await supabase
    .from("equipped_items")
    .select("user_id, slot, item_id")
    .in("user_id", userIds);
  if (!equippedRows || equippedRows.length === 0) return {};
  const allItemIds = [...new Set(equippedRows.map((r) => r.item_id))];
  const { data: items } = await supabase
    .from("items")
    .select("id, image_url")
    .in("id", allItemIds);
  const itemMap = new Map((items || []).map((i) => [i.id, i.image_url]));
  const outfitMap = {};
  for (const row of equippedRows) {
    const imageUrl = itemMap.get(row.item_id);
    if (!imageUrl) continue;
    if (!outfitMap[row.user_id]) outfitMap[row.user_id] = {};
    outfitMap[row.user_id][row.slot] = { imageUrl };
  }
  return outfitMap;
}

const app = express();
app.set("trust proxy", 1);
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
  },
});

const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use("/assets", express.static(path.join(__dirname, "../fv-game/public/assets")));

// Track connected players: socketId -> { id, name, x, y, map, ... }
const players = new Map();

// userId -> Set<socketId>
const userIdToSocketIds = new Map();

// socketId → opponentSocketId for in-progress chess games
const activeChessGames = new Map();

function addUserSocket(userId, socketId) {
  if (!userId) return false;
  const key = String(userId);
  let set = userIdToSocketIds.get(key);
  const firstConnection = !set;
  if (!set) {
    set = new Set();
    userIdToSocketIds.set(key, set);
  }
  set.add(socketId);
  return firstConnection;
}

function removeUserSocket(userId, socketId) {
  if (!userId) return false;
  const key = String(userId);
  const set = userIdToSocketIds.get(key);
  if (!set) return false;
  set.delete(socketId);
  if (set.size === 0) {
    userIdToSocketIds.delete(key);
    return true;
  }
  return false;
}

/**
 * Resolves the account a socket really belongs to. Returns the verified user
 * id, or null when there's no token, it's invalid/expired, or it belongs to a
 * different account than the one the client claimed.
 */
async function verifySocketUser(token, claimedUserId) {
  if (!token || typeof token !== "string") {
    if (claimedUserId) console.warn(`Socket join claimed user ${claimedUserId} without a token; treating as signed out`);
    return null;
  }
  try {
    const { data, error } = await supabase.auth.getUser(token);
    const verifiedId = data?.user?.id;
    if (error || !verifiedId) {
      console.warn("Socket join with an invalid token; treating as signed out");
      return null;
    }
    if (claimedUserId && String(claimedUserId) !== String(verifiedId)) {
      console.warn(`Socket join claimed user ${claimedUserId} but token belongs to ${verifiedId}; rejecting claim`);
      return null;
    }
    return verifiedId;
  } catch (err) {
    console.error("Socket token verification failed:", err);
    return null;
  }
}

/** Where a signed-in player is standing, from the server's own record of their socket. */
function presenceOf(userId) {
  for (const sid of socketsForUser(userId)) {
    const p = players.get(sid);
    if (p) return { map: p.map, x: p.x, y: p.y };
  }
  return null;
}

function socketsForUser(userId) {
  if (!userId) return [];
  const set = userIdToSocketIds.get(String(userId));
  return set ? Array.from(set) : [];
}

// Settle a chess game: winner gets +30, loser gets -30 (floor 0). Records game history.
// loserUserIdOverride is used when the loser's socket is already gone (disconnect).
async function resolveChessGame(winnerSocketId, loserSocketId, endedBy, loserUserIdOverride = null) {
  // Node is single-threaded; this delete acts as an atomic lock against double-processing
  if (!activeChessGames.has(winnerSocketId) && !activeChessGames.has(loserSocketId)) return;
  activeChessGames.delete(winnerSocketId);
  activeChessGames.delete(loserSocketId);

  const winner   = players.get(winnerSocketId);
  const loser    = players.get(loserSocketId);
  const winnerId = winner?.userId ?? null;
  const loserId  = loser?.userId  ?? loserUserIdOverride ?? null;

  try {
    await supabase.rpc("update_chess_ratings", {
      p_winner_id: winnerId,
      p_loser_id:  loserId,
      p_is_draw:   false,
      p_ended_by:  endedBy,
    });
    for (const uid of [winnerId, loserId]) {
      if (!uid) continue;
      const { data } = await supabase.from("profiles").select("chess_rating").eq("id", uid).single();
      if (data) {
        for (const sid of socketsForUser(uid)) io.to(sid).emit("chess:rating", { rating: data.chess_rating });
      }
    }
  } catch (err) {
    console.error("Chess rating update failed:", err);
  }
}

// Draws just record the game; no rating changes.
async function resolveChessDraw(socketIdA, socketIdB) {
  if (!activeChessGames.has(socketIdA) && !activeChessGames.has(socketIdB)) return;
  activeChessGames.delete(socketIdA);
  activeChessGames.delete(socketIdB);

  try {
    await supabase.from("chess_games").insert({ winner_id: null, loser_id: null, is_draw: true, ended_by: "draw" });
  } catch (err) {
    console.error("Chess draw record failed:", err);
  }
}

// Seed drops for the Garden. Server-owned so every player standing there sees
// the same seeds, and only the first to click one gets it.
const seedSpawner = new SeedSpawner(io, {
  room: mapRoom(SEED_MAP),
  mapId: SEED_MAP,
  isOccupied: () => playersInMap(SEED_MAP).length > 0,
}).start();

/** Sends the current Garden drops to one socket, or clears them if it left. */
function sendSeedState(socket, mapId) {
  socket.emit("seeds:state", { seeds: mapId === SEED_MAP ? seedSpawner.list() : [] });
}

// Chat is scoped to the room you're in, so history is kept per room — a shared
// map has one, and each private map room has its own.
const chatHistory = new Map();
const MAX_CHAT_HISTORY = 50;

/**
 * Drops the chat backlog for a room once the last occupant leaves. Private
 * map rooms ("map:<id>:<owner>") are created per player, so without this their
 * histories would pile up for the life of the process.
 */
function forgetIfEmpty(room) {
  if (room.split(":").length < 3) return;
  for (const p of players.values()) if (roomOf(p) === room) return;
  chatHistory.delete(room);
}

function historyFor(room) {
  let list = chatHistory.get(room);
  if (!list) {
    list = [];
    chatHistory.set(room, list);
  }
  return list;
}

app.locals.io = io;
app.locals.socketsForUser = socketsForUser;
// Same handles for the libs under lib/, which are called without a request.
registerRealtime(io, socketsForUser, presenceOf);
app.locals.players = players;

// Routes
app.use("/api/auth", authRoutes);
app.use("/api/items", itemRoutes);
app.use("/api/friends", friendRoutes);
app.use("/api/soulmate", soulMateRoutes);
app.use("/api/users", userRoutes);
app.use("/api/mail", mailRoutes);
app.use("/api/system-mail", systemMailRoutes);
// Mounted before the generic /api/admin router so its paths aren't shadowed.
app.use("/api/admin/npcs", adminNpcRoutes);
app.use("/api/admin/maps", adminMapRoutes);
app.use("/api/admin/quests", adminQuestRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/creator", creatorRoutes);
app.use("/api/store", storeRoutes);
app.use("/api/gifts", giftRoutes);
app.use("/api/guestbook", guestBookRoutes);
app.use("/api/seeds", seedRoutes);
app.use("/api/consumables", consumableRoutes);
app.use("/api/farm", farmRoutes);
app.use("/api/npcs", npcRoutes);
app.use("/api/maps", mapRoutes);
app.use("/api/dev", devRoutes);
app.use("/api/guestbook-stickers", guestbookStickerRoutes);
app.use("/api/platform/forum", platformForumRoutes);
app.use("/api/platform/players", platformPlayersRoutes);
app.use("/api/platform/news", platformNewsRoutes);
app.use("/api/platform/competitions", platformCompetitionsRoutes);
app.use("/api/platform/support", platformSupportRoutes);
app.use("/api/platform/notifications", platformNotificationsRoutes);
app.use("/api/platform/codes",        platformCodesRoutes);
app.use("/api/platform/daily-reward", platformDailyRewardRoutes);

app.get("/", (req, res) => {
  res.json({ status: "ok", players: players.size });
});

io.on("connection", (socket) => {
  console.log(`Player connected: ${socket.id}`);

  socket.on("player:join", async (rawData) => {
    const data = { ...(rawData || {}) };
    // Never trust a client-supplied userId: it is only accepted when the
    // Supabase access token sent alongside it belongs to that same user.
    // Everything keyed on player.userId (mining, rewards) relies on it.
    data.userId = await verifySocketUser(data.token, data.userId);
    delete data.token;

    const player = {
      id:            socket.id,
      userId:        data.userId || null,
      name:          data.name || "Anonymous",
      outfit:        {},
      skinColor:     null,
      gender:        data.gender === "male" ? "male" : "female",
      bio:           "",
      selectedBadge: null,
      map:           normalizeMap(data.map),
      x:             typeof data.x === "number" ? data.x : null,
      y:             typeof data.y === "number" ? data.y : null,
    };

    if (data.userId) {
      try {
        const { data: profile } = await supabase
          .from("profiles")
          .select("id, gender, bio, selected_badge, presence_status, chess_rating, skin_color")
          .eq("id", data.userId)
          .single();

        if (profile) {
          player.outfit        = await buildOutfit(data.userId);
          player.skinColor     = profile.skin_color || null;
          player.gender        = profile.gender || player.gender;
          player.bio           = profile.bio || "";
          player.selectedBadge = profile.selected_badge || null;
          socket.emit("chess:rating", { rating: profile.chess_rating ?? 1000 });

          // Load manual status before computing effective status
          online.setManualStatus(data.userId, profile.presence_status || "online");
          online.add(data.userId);

          // Kick any existing sessions for this user before registering the new socket
          const existingSocketIds = socketsForUser(data.userId);
          const wasFirstSocket = addUserSocket(data.userId, socket.id);
          for (const oldSid of existingSocketIds) {
            io.to(oldSid).emit("session:kicked");
            io.sockets.sockets.get(oldSid)?.disconnect(true);
          }
          const effectiveStatus = online.getEffectiveStatus(data.userId);
          online.setLastEmitted(data.userId, effectiveStatus);

          // Tell this client which friends are currently online
          const { data: friendships } = await supabase
            .from("friendships")
            .select("user_id, friend_id")
            .or(`user_id.eq.${data.userId},friend_id.eq.${data.userId}`)
            .eq("status", "accepted");

          const friendIds = (friendships || []).map((f) =>
            f.user_id === data.userId ? f.friend_id : f.user_id
          );
          const onlineFriendIds = friendIds.filter((fid) => userIdToSocketIds.has(String(fid)));

          let onlineFriendSummaries = [];
          if (onlineFriendIds.length) {
            const { data: friendProfiles } = await supabase
              .from("profiles")
              .select("id, name, gender, skin_color")
              .in("id", onlineFriendIds);
            const friendOutfits = await buildOutfitsBatch(onlineFriendIds);
            onlineFriendSummaries = (friendProfiles || []).map((f) => ({
              id:     f.id,
              name:   f.name,
              gender: f.gender,
              skinColor: f.skin_color || null,
              outfit: friendOutfits[f.id] || {},
              status: online.getEffectiveStatus(f.id),
            }));
          }
          socket.emit("friends:online", onlineFriendSummaries);

          // Notify friends of status (only on first socket connection)
          if (wasFirstSocket && friendIds.length) {
            const mySummary = {
              id:     profile.id,
              name:   data.name || "",
              gender: profile.gender,
              skinColor: player.skinColor,
              outfit: player.outfit,
              status: effectiveStatus,
            };
            for (const fid of friendIds) {
              for (const sid of socketsForUser(fid)) {
                io.to(sid).emit("friend:online", mySummary);
                io.to(sid).emit("friend:status", { userId: String(profile.id), status: effectiveStatus });
              }
            }
          }
        }
      } catch (err) {
        console.error("Failed to load outfit:", err);
        online.add(data.userId);
      }
    }

    players.set(socket.id, player);
    socket.join(roomOf(player));

    socket.emit("game:state", { you: player, map: player.map, players: playersWith(player) });
    socket.to(roomOf(player)).emit("player:joined", player);
    sendSeedState(socket, player.map);
    if (player.map === mining.MINE_MAP) void mining.sendState(player.userId);

    console.log(`${player.name} joined ${player.map} (${players.size} players online)`);
  });

  // Teleport between maps: leave the old room, join the new one, and let both
  // sides' occupants update their rosters.
  socket.on("player:map", (data) => {
    const player = players.get(socket.id);
    if (!player) return;

    const nextMap = normalizeMap(data?.map);
    if (nextMap === player.map) return;

    const prevMap = player.map;
    const prevRoom = roomOf(player);
    // Mining only runs while you stand in the Mine.
    if (prevMap === mining.MINE_MAP && player.userId) void mining.stop(player.userId, socket.id);
    socket.leave(prevRoom);
    socket.to(prevRoom).emit("player:left", { id: socket.id });
    forgetIfEmpty(prevRoom);

    player.map = nextMap;
    if (typeof data?.x === "number") player.x = data.x;
    if (typeof data?.y === "number") player.y = data.y;

    socket.join(roomOf(player));
    socket.emit("map:changed", { map: nextMap, players: playersWith(player) });
    socket.to(roomOf(player)).emit("player:joined", player);
    sendSeedState(socket, nextMap);
    if (nextMap === mining.MINE_MAP) void mining.sendState(player.userId);

    console.log(`${player.name} moved ${prevMap} -> ${nextMap}`);
  });

  socket.on("player:move", (data) => {
    const player = players.get(socket.id);
    if (!player) return;
    player.x = data.x;
    player.y = data.y;
    socket.to(roomOf(player)).emit("player:move", { id: socket.id, x: data.x, y: data.y, anim: data.anim, frame: data.frame, t: data.t });
  });

  socket.on("player:outfit", (data) => {
    const player = players.get(socket.id);
    if (!player) return;
    player.outfit = data.outfit || {};
    if (data.skinColor !== undefined) player.skinColor = normalizeSkinColor(data.skinColor);
    socket.to(roomOf(player)).emit("player:outfit", {
      id: socket.id,
      outfit: player.outfit,
      skinColor: player.skinColor,
    });
  });

  socket.on("chat:history", () => {
    const player = players.get(socket.id);
    socket.emit("chat:history", player ? historyFor(roomOf(player)) : []);
  });

  socket.on("chat:message", (data) => {
    const player = players.get(socket.id);
    if (!player) return;
    const text = (data.text || "").trim();
    if (!text || text.length > 500) return;

    const message = {
      id:        Date.now().toString(36) + socket.id.slice(-4),
      from:      { id: player.id, name: player.name },
      text,
      timestamp: Date.now(),
    };

    const history = historyFor(roomOf(player));
    if (history) {
      history.push(message);
      if (history.length > MAX_CHAT_HISTORY) history.shift();
    }
    io.to(roomOf(player)).emit("chat:message", message);
  });

  socket.on("chat:whisper", (data) => {
    const sender = players.get(socket.id);
    if (!sender) return;
    const text = (data.text || "").trim();
    if (!text || text.length > 500) return;

    const targetSocket = io.sockets.sockets.get(data.to);
    if (!targetSocket) {
      socket.emit("chat:error", { message: "Player not found or offline." });
      return;
    }

    const whisper = {
      from:      { id: sender.id, name: sender.name },
      to:        data.to,
      text,
      timestamp: Date.now(),
    };
    targetSocket.emit("chat:whisper", whisper);
    socket.emit("chat:whisper", whisper);
  });

  // ── Chess ──────────────────────────────────────────────────────────────
  socket.on("chess:invite", ({ targetSocketId }) => {
    const sender = players.get(socket.id);
    if (!sender) return;
    const targetSocket = io.sockets.sockets.get(targetSocketId);
    if (!targetSocket) return;
    targetSocket.emit("chess:invite:received", {
      inviterSocketId: socket.id,
      inviter: { name: sender.name, gender: sender.gender, skinColor: sender.skinColor, outfit: sender.outfit },
    });
  });

  socket.on("chess:decline", ({ inviterSocketId }) => {
    const sender = players.get(socket.id);
    const inviterSocket = io.sockets.sockets.get(inviterSocketId);
    if (!inviterSocket) return;
    inviterSocket.emit("chess:decline:received", { declinerName: sender?.name || "Player" });
  });

  socket.on("chess:accept", ({ inviterSocketId }) => {
    const sender = players.get(socket.id);
    const inviterSocket = io.sockets.sockets.get(inviterSocketId);
    if (!inviterSocket) return;
    inviterSocket.emit("chess:accept:received", {
      accepterSocketId: socket.id,
      accepter: { name: sender?.name || "Player", gender: sender?.gender || "female", skinColor: sender?.skinColor || null, outfit: sender?.outfit || {} },
    });
    activeChessGames.set(socket.id, inviterSocketId);
    activeChessGames.set(inviterSocketId, socket.id);
  });

  socket.on("chess:move", ({ opponentSocketId, from, to, promotion }) => {
    const opponentSocket = io.sockets.sockets.get(opponentSocketId);
    if (!opponentSocket) return;
    opponentSocket.emit("chess:move:received", { from, to, promotion: promotion || null });
  });

  socket.on("chess:resign", ({ opponentSocketId }) => {
    const opponentSocket = io.sockets.sockets.get(opponentSocketId);
    if (!opponentSocket) return;
    opponentSocket.emit("chess:resign:received", {});
    void resolveChessGame(opponentSocketId, socket.id, "resignation");
  });

  socket.on("chess:game_over", ({ opponentSocketId, result }) => {
    if (result === "win") {
      void resolveChessGame(socket.id, opponentSocketId, "checkmate");
    } else if (result === "draw") {
      void resolveChessDraw(socket.id, opponentSocketId);
    }
  });

  // ── The Mine ──────────────────────────────────────────────────────────
  // AFK nectar mining. The client only starts and stops a session; payouts and
  // fatigue are run by lib/mining.js on the server's own clock.
  socket.on("mine:start", async () => {
    const player = players.get(socket.id);
    if (!player || player.map !== mining.MINE_MAP) return;
    if (!player.userId) {
      socket.emit("mine:error", { message: "Sign in to mine for nectar." });
      return;
    }
    try {
      await mining.start(player.userId, socket.id);
    } catch (err) {
      console.error("Failed to start mining:", err);
      socket.emit("mine:error", { message: "Couldn't start mining." });
    }
  });

  socket.on("mine:stop", () => {
    const player = players.get(socket.id);
    if (player?.userId) void mining.stop(player.userId);
  });

  socket.on("mine:sync", () => {
    const player = players.get(socket.id);
    if (player?.userId && player.map === mining.MINE_MAP) void mining.sendState(player.userId);
  });

  // ── Guestbook stickers ──────────────────────────────────────────────────

  // ── Garden seed drops ──────────────────────────────
  socket.on("seeds:sync", () => {
    const player = players.get(socket.id);
    if (!player) return;
    sendSeedState(socket, player.map);
  });

  socket.on("seeds:pickup", async ({ id } = {}) => {
    const player = players.get(socket.id);
    if (!player || player.map !== SEED_MAP) return;
    if (typeof id !== "string") return;

    // Nothing to store it in, so leave the seed for someone who can keep it.
    if (!player.userId) {
      socket.emit("seeds:error", { message: "Sign in to keep seeds." });
      return;
    }

    // First claim wins; everyone else's click finds nothing here.
    const seed = seedSpawner.claim(id, player.name);
    if (!seed) return;

    try {
      const count = await grantSeed(player.userId, seed.seedId);
      // grantSeed only returns null when there was nothing to take away, which
      // can't happen while adding — treat it as a failed write.
      if (count === null) throw new Error("seed_inventory refused the grant");
      socket.emit("seeds:granted", { seedId: seed.seedId, rarity: seed.rarity, count });
    } catch (err) {
      console.error("Failed to grant seed:", err);
      // The claim already took it off the ground — put it back rather than
      // charging the player a find for a failed write.
      seedSpawner.restore(seed);
      socket.emit("seeds:error", { message: "That seed slipped away." });
    }
  });

  socket.on("guestbook:join", ({ profileUserId }) => {
    if (!profileUserId || !UUID_RE.test(profileUserId)) return;
    socket.join(`guestbook:${profileUserId}`);
  });

  socket.on("guestbook:leave", ({ profileUserId }) => {
    if (!profileUserId || !UUID_RE.test(profileUserId)) return;
    socket.leave(`guestbook:${profileUserId}`);
  });

  socket.on("guestbook:addSticker", async (data) => {
    const player = players.get(socket.id);
    if (!player?.userId) return;

    const { profileUserId, sticker_asset_id, x, y, rotation, scale, z_index } = data || {};

    // ── Server-side validation (never trust client) ────────────────────
    if (!profileUserId || !UUID_RE.test(profileUserId)) return;
    if (!STICKER_ASSET_IDS.has(sticker_asset_id)) return;
    if (typeof x !== "number" || x < 0 || x > 1) return;
    if (typeof y !== "number" || y < 0 || y > 1) return;

    const safeRotation = typeof rotation === "number" ? rotation % 360 : 0;
    const safeScale    = Math.max(0.35, Math.min(2.8, typeof scale === "number" ? scale : 1));
    const safeZIndex   = Math.max(0, Math.min(100000, typeof z_index === "number" ? z_index : 0));

    try {
      // Get or create the guestbook row for this profile
      let { data: gb } = await supabase
        .from("guestbooks")
        .select("id")
        .eq("profile_user_id", profileUserId)
        .maybeSingle();

      if (!gb) {
        const { data: newGb, error: gbErr } = await supabase
          .from("guestbooks")
          .insert({ profile_user_id: profileUserId })
          .select("id")
          .single();
        if (gbErr) throw gbErr;
        gb = newGb;
      }

      // Enforce the 100-sticker cap
      const { count, error: cntErr } = await supabase
        .from("guestbook_stickers")
        .select("id", { count: "exact", head: true })
        .eq("guestbook_id", gb.id);
      if (cntErr) throw cntErr;
      if (count >= MAX_STICKERS) {
        socket.emit("guestbook:error", { message: "This guestbook is full (100 stickers max)." });
        return;
      }

      // Fetch placer name
      const { data: profile } = await supabase
        .from("profiles")
        .select("name")
        .eq("id", player.userId)
        .single();

      const { data: sticker, error: insErr } = await supabase
        .from("guestbook_stickers")
        .insert({
          guestbook_id:        gb.id,
          placed_by_user_id:   player.userId,
          placed_by_name:      profile?.name || "Player",
          sticker_asset_id,
          x,
          y,
          rotation:            safeRotation,
          scale:               safeScale,
          z_index:             safeZIndex,
          placement_finalized: true,
        })
        .select()
        .single();
      if (insErr) throw insErr;

      // Broadcast to every client viewing this guestbook
      io.to(`guestbook:${profileUserId}`).emit("guestbook:stickerAdded", sticker);
    } catch (err) {
      console.error("guestbook:addSticker error:", err);
      socket.emit("guestbook:error", { message: "Failed to place sticker." });
    }
  });

  socket.on("guestbook:deleteSticker", async ({ stickerId } = {}) => {
    const player = players.get(socket.id);
    if (!player?.userId) return;
    if (!stickerId || !UUID_RE.test(stickerId)) return;

    try {
      const { data: sticker, error: fetchErr } = await supabase
        .from("guestbook_stickers")
        .select("id, guestbook_id, placed_by_user_id, placement_finalized")
        .eq("id", stickerId)
        .maybeSingle();

      if (fetchErr || !sticker) return;

      // Server enforces: only placer or profile owner may delete
      const isPlacer = String(sticker.placed_by_user_id) === String(player.userId);

      const { data: gb } = await supabase
        .from("guestbooks")
        .select("profile_user_id")
        .eq("id", sticker.guestbook_id)
        .single();

      const isOwner = gb && String(gb.profile_user_id) === String(player.userId);

      if (!isPlacer && !isOwner) {
        socket.emit("guestbook:error", { message: "Not authorized to delete this sticker." });
        return;
      }

      const { error: delErr } = await supabase
        .from("guestbook_stickers")
        .delete()
        .eq("id", stickerId);

      if (delErr) throw delErr;

      io.to(`guestbook:${gb.profile_user_id}`).emit("guestbook:stickerDeleted", { stickerId });
    } catch (err) {
      console.error("guestbook:deleteSticker error:", err);
    }
  });

  socket.on("disconnect", () => {
    const player = players.get(socket.id);
    players.delete(socket.id);

    if (player) {
      if (player.userId) {
        void mining.stop(player.userId, socket.id);
        online.remove(player.userId);
        const wasLastSocket = removeUserSocket(player.userId, socket.id);
        if (wasLastSocket) {
          online.clearManualStatus(player.userId);
          online.setLastEmitted(player.userId, "offline");
          (async () => {
            try {
              const { data: friendships } = await supabase
                .from("friendships")
                .select("user_id, friend_id")
                .or(`user_id.eq.${player.userId},friend_id.eq.${player.userId}`)
                .eq("status", "accepted");

              const friendIds = (friendships || []).map((f) =>
                f.user_id === player.userId ? f.friend_id : f.user_id
              );
              const payload   = { id: String(player.userId) };
              const statusPayload = { userId: String(player.userId), status: "offline" };
              for (const fid of friendIds) {
                for (const sid of socketsForUser(fid)) {
                  io.to(sid).emit("friend:offline", payload);
                  io.to(sid).emit("friend:status", statusPayload);
                }
              }
            } catch (err) {
              console.error("Friend offline notify failed:", err);
            }
          })();
        }
      }
      const chessOpponentId = activeChessGames.get(socket.id);
      if (chessOpponentId) {
        void resolveChessGame(chessOpponentId, socket.id, "disconnect", player.userId);
      }

      const room = roomOf(player);
      socket.to(room).emit("player:left", { id: socket.id });
      forgetIfEmpty(room);
    }

    console.log(`${player?.name || "Unknown"} disconnected (${players.size} players online)`);
  });
});

// Periodic away-detection: every 30 s check for online→away transitions and emit friend:status
setInterval(async () => {
  const changes = online.checkStatusChanges();
  if (changes.length === 0) return;
  for (const { userId, status } of changes) {
    try {
      const { data: friendships } = await supabase
        .from("friendships")
        .select("user_id, friend_id")
        .or(`user_id.eq.${userId},friend_id.eq.${userId}`)
        .eq("status", "accepted");
      const friendIds = (friendships || []).map((f) =>
        f.user_id === userId ? f.friend_id : f.user_id
      );
      const payload = { userId: String(userId), status };
      for (const fid of friendIds) {
        for (const sid of socketsForUser(fid)) {
          io.to(sid).emit("friend:status", payload);
        }
      }
    } catch (err) {
      console.error("Periodic status notify failed:", err);
    }
  }
}, 30000);

// Start server (no longer needs to wait for DB connection)
server.listen(PORT, () => {
  console.log(`Game server running on http://localhost:${PORT}`);
  console.log("Using Supabase for data storage.");
  // Packs creator uploads into atlases. Set ATLAS_WORKER=off to run it as its
  // own process instead (`npm run worker`).
  if (process.env.ATLAS_WORKER !== "off") startAtlasWorker();
  mining.startTicker();
});

/**
 * The game's maps, as far as the server needs them: stable ids (used as
 * npcs.map_id), plus the artwork and world size the admin NPC editor uses to draw a map you can click on.
 *
 * Must stay in sync with the client's MAPS registry
 * (fv-game/src/game/MapManager.js). `image` is served by the backend's
 * /assets static route; null means the map is drawn in code (a room).
 * `spawn` (fractions of width/height) is where players arrive.
 * `colliders` is the map's built-in walkable polygon file (world pixels), the
 * starting point the admin Maps editor offers until zones are saved for it.
 */
const WORLD_HEIGHT = 1080;
const CAMERA_WIDTH = 1920;
const worldWidth = (imgW, imgH) => Math.max(CAMERA_WIDTH, Math.round(imgW * (WORLD_HEIGHT / imgH)));

const MAPS = [
  { id: "garden",    label: "Garden",    image: "/assets/maps/Garden/Garden.png",       width: worldWidth(10297, 1774), spawn: { x: 0.5, y: 0.65 }, colliders: "/assets/maps/mainmap/colliders.json" },
  { id: "plaza",     label: "Plaza",     image: "/assets/maps/Plaza/Plaza.png",         width: worldWidth(10297, 1357), spawn: { x: 0.5, y: 0.88 } },
  { id: "beach",     label: "Beach",     image: "/assets/maps/Beach/Beach.jpg",         width: worldWidth(3000, 1440),  spawn: { x: 0.5, y: 0.72 } },
  { id: "pool",      label: "Pool",      image: "/assets/maps/Pool/Pool.png",           width: worldWidth(10297, 1774), spawn: { x: 0.5, y: 0.93 } },
  { id: "ruins",     label: "Ruins",     image: "/assets/maps/Ruins/Ruins.jpg",         width: worldWidth(3000, 1440),  spawn: { x: 0.5, y: 0.78 } },
  { id: "castle",    label: "Castle",    image: "/assets/maps/Castle/Castle.png",       width: worldWidth(3000, 1440),  spawn: { x: 0.5, y: 0.88 } },
  { id: "graveyard", label: "Graveyard", image: "/assets/maps/Graveyard/Graveyard.png", width: worldWidth(10297, 1774), spawn: { x: 0.5, y: 0.85 } },
  // Rooms drawn in code. floorTop: the built-in walkable floor starts this many
  // world px down (Game.jsx: SHELF_BOTTOM + 8 for the Farm, MINE_FLOOR_Y + 60
  // for the Mine) and runs to the bottom of the map.
  { id: "farm",      label: "Farm",      image: null,                                   width: worldWidth(3000, 1440),  spawn: { x: 0.5, y: 0.93 }, floorTop: 888 },
  { id: "mine",      label: "Mine",      image: null,                                   width: worldWidth(3000, 1440),  spawn: { x: 0.5, y: 0.86 }, floorTop: 660 },
].map((m) => ({ colliders: null, floorTop: null, ...m, height: WORLD_HEIGHT }));

const MAP_IDS = MAPS.map((m) => m.id);

function isMapId(value) {
  return typeof value === "string" && MAP_IDS.includes(value);
}

module.exports = { MAPS, MAP_IDS, isMapId, WORLD_HEIGHT };

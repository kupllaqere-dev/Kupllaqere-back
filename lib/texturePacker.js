// A small TexturePacker: trims each sprite to its opaque pixels, packs the
// cutouts into one sheet with MaxRects, and writes the same JSON TexturePacker
// does for the rig's own /assets/skeleton/spritesheet.json (the multi-texture
// "textures" form, trimmed frames, no rotation), so the game and the previews
// read a clothing atlas exactly the way they read the body's.
//
// Trimming keeps `sourceSize` (the untrimmed canvas) and `spriteSourceSize`
// (where the cutout sat on it), which is all a renderer needs to put each
// piece back where it was painted.

const sharp = require("sharp");

const DEFAULTS = {
  padding: 2,     // between frames ("shape padding")
  border:  2,     // around the sheet edge ("border padding")
  maxSize: 4096,
};

/**
 * Decodes a PNG and finds its opaque bounds.
 * Returns { width, height, trim: { x, y, w, h } | null, rgba } — trim is null
 * for a fully transparent image.
 */
async function decode(buffer) {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * channels;
    for (let x = 0; x < width; x++) {
      if (data[row + x * channels + 3] === 0) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  const trim = maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  return { width, height, channels, trim, rgba: data };
}

function cropRaw({ rgba, width, channels }, { x, y, w, h }) {
  const out = Buffer.alloc(w * h * 4);
  for (let row = 0; row < h; row++) {
    const src = ((y + row) * width + x) * channels;
    if (channels === 4) {
      rgba.copy(out, row * w * 4, src, src + w * 4);
    } else {
      for (let col = 0; col < w; col++) {
        for (let c = 0; c < 4; c++) out[(row * w + col) * 4 + c] = rgba[src + col * channels + c];
      }
    }
  }
  return out;
}

// ── MaxRects (best short side fit), no rotation ──────────────────────────────

function maxRects(binW, binH, rects) {
  let free = [{ x: 0, y: 0, w: binW, h: binH }];
  const placed = [];

  for (const r of rects) {
    let best = null, bestShort = Infinity, bestLong = Infinity;
    for (const f of free) {
      if (r.w > f.w || r.h > f.h) continue;
      const short = Math.min(f.w - r.w, f.h - r.h);
      const long  = Math.max(f.w - r.w, f.h - r.h);
      if (short < bestShort || (short === bestShort && long < bestLong)) {
        best = { x: f.x, y: f.y }; bestShort = short; bestLong = long;
      }
    }
    if (!best) return null;
    const node = { x: best.x, y: best.y, w: r.w, h: r.h };
    placed.push({ ...r, x: node.x, y: node.y });

    const next = [];
    for (const f of free) {
      if (node.x >= f.x + f.w || node.x + node.w <= f.x || node.y >= f.y + f.h || node.y + node.h <= f.y) {
        next.push(f);
        continue;
      }
      if (node.x > f.x)               next.push({ x: f.x, y: f.y, w: node.x - f.x, h: f.h });
      if (node.x + node.w < f.x + f.w) next.push({ x: node.x + node.w, y: f.y, w: f.x + f.w - node.x - node.w, h: f.h });
      if (node.y > f.y)               next.push({ x: f.x, y: f.y, w: f.w, h: node.y - f.y });
      if (node.y + node.h < f.y + f.h) next.push({ x: f.x, y: node.y + node.h, w: f.w, h: f.y + f.h - node.y - node.h });
    }
    // Drop free rects wholly inside another.
    free = next.filter((a, i) => !next.some((b, j) =>
      i !== j && a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h &&
      (j < i || a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h)));
  }
  return placed;
}

/**
 * Smallest roughly-square sheet the rects fit in, cropped to what's used.
 * Each rect is padded on its right/bottom so neighbours keep `padding` apart.
 */
function layout(sizes, { padding, border, maxSize }) {
  const rects = sizes
    .map((s, index) => ({ index, w: s.w + padding, h: s.h + padding }))
    .sort((a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h) || b.w * b.h - a.w * a.h);

  const area  = rects.reduce((sum, r) => sum + r.w * r.h, 0);
  const inner = Math.max(...rects.map((r) => Math.max(r.w, r.h)), Math.ceil(Math.sqrt(area)));

  for (let side = inner; side <= maxSize - 2 * border + padding; side += 4) {
    const placed = maxRects(side, side, rects);
    if (!placed) continue;
    const positions = new Array(sizes.length);
    let usedW = 0, usedH = 0;
    for (const p of placed) {
      positions[p.index] = { x: p.x + border, y: p.y + border };
      usedW = Math.max(usedW, p.x + p.w - padding);
      usedH = Math.max(usedH, p.y + p.h - padding);
    }
    return { width: usedW + 2 * border, height: usedH + 2 * border, positions };
  }
  throw new Error(`Sprites don't fit in a ${maxSize}x${maxSize} atlas.`);
}

/**
 * Packs PNG sprites into one atlas.
 *   sprites: [{ name: "Torso.png", buffer }]
 * Returns { png, json, frames } — `frames` is the per-sprite placement, also
 * carrying each cutout's raw RGBA for callers that composite further (thumbnails).
 * Fully transparent sprites are rejected: there'd be nothing to place.
 */
async function packAtlas(sprites, { imageName = "atlas.png", meta = {}, ...opts } = {}) {
  const options = { ...DEFAULTS, ...opts };
  if (!sprites.length) throw new Error("Nothing to pack.");

  const decoded = await Promise.all(sprites.map(async (s) => {
    const d = await decode(s.buffer);
    if (!d.trim) throw new Error(`${s.name} is fully transparent.`);
    return { name: s.name, ...d, cut: cropRaw(d, d.trim) };
  }));

  const { width, height, positions } = layout(decoded.map((d) => d.trim), options);

  const frames = decoded.map((d, i) => ({
    filename: d.name,
    rotated:  false,
    trimmed:  d.trim.w !== d.width || d.trim.h !== d.height,
    sourceSize:       { w: d.width, h: d.height },
    spriteSourceSize: { x: d.trim.x, y: d.trim.y, w: d.trim.w, h: d.trim.h },
    frame:            { x: positions[i].x, y: positions[i].y, w: d.trim.w, h: d.trim.h },
    raw: d.cut,
  }));

  const png = await sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(frames.map((f) => ({
      input: f.raw,
      raw:   { width: f.frame.w, height: f.frame.h, channels: 4 },
      left:  f.frame.x,
      top:   f.frame.y,
    })))
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer();

  const json = {
    textures: [{
      image:  imageName,
      format: "RGBA8888",
      size:   { w: width, h: height },
      scale:  1,
      frames: frames.map(({ raw, ...f }) => f),
    }],
    meta: { app: "neclis-atlas-packer", version: "1.0", ...meta },
  };

  return { png, json, frames, width, height };
}

/**
 * Restacks packed frames on their original canvas (in the given order) and
 * fits the result into a square thumbnail.
 */
async function composeThumbnail(frames, { size = 256, canvasW, canvasH } = {}) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const f of frames) {
    const s = f.spriteSourceSize;
    minX = Math.min(minX, s.x); minY = Math.min(minY, s.y);
    maxX = Math.max(maxX, s.x + s.w); maxY = Math.max(maxY, s.y + s.h);
  }
  const w = canvasW ?? frames[0].sourceSize.w;
  const h = canvasH ?? frames[0].sourceSize.h;
  const full = await sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(frames.map((f) => ({
      input: f.raw,
      raw:   { width: f.frame.w, height: f.frame.h, channels: 4 },
      left:  f.spriteSourceSize.x,
      top:   f.spriteSourceSize.y,
    })))
    .png()
    .toBuffer();

  return sharp(full)
    .extract({ left: minX, top: minY, width: maxX - minX, height: maxY - minY })
    .resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .webp({ quality: 90 })
    .toBuffer();
}

module.exports = { packAtlas, composeThumbnail, decode };

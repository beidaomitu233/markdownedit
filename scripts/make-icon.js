'use strict';
/*
 * Generate build/icon.ico (and icon.png) from scratch.
 *
 * Why by hand instead of a design tool: the app shipped with Electron's default
 * icon, which makes an installed build look like a stray Electron sample in the
 * taskbar and the Start menu. An icon is a packaging asset, and the build should
 * be able to regenerate it — so it is produced from code with no dependency
 * beyond zlib (PNG) and Buffer (ICO container).
 *
 * A .ico may embed PNG images directly (Vista and later), which is what this
 * relies on: one PNG per size, wrapped in an ICONDIR.
 *
 *   node scripts/make-icon.js
 */

const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

const SIZES = [16, 24, 32, 48, 64, 128, 256];

// Dark rounded square with a light "M" mark — matches the app's own dark shell
const BG = [26, 33, 44]; // #1a212c, the sidebar colour
const FG = [121, 184, 255]; // #79b8ff, the accent

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** Signed distance from a point to a thick line segment, for anti-aliased strokes */
function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy || 1;
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

/**
 * RGBA pixels for one size. Everything is expressed in fractions of the canvas
 * so every size is the same drawing rather than a scaled bitmap.
 */
function render(size) {
  const px = Buffer.alloc(size * size * 4);
  const r = size * 0.22; // corner radius
  const pad = size * 0.055;
  const inner = size - pad * 2;
  // The M: four points of a single polyline
  const mTop = pad + inner * 0.28;
  const mBottom = pad + inner * 0.74;
  const mLeft = pad + inner * 0.22;
  const mRight = pad + inner * 0.78;
  const mMidX = size / 2;
  const mMidY = pad + inner * 0.56;
  const stroke = size * 0.085;
  const segments = [
    [mLeft, mBottom, mLeft, mTop],
    [mLeft, mTop, mMidX, mMidY],
    [mMidX, mMidY, mRight, mTop],
    [mRight, mTop, mRight, mBottom],
  ];
  // Supersample: the shapes are curves and diagonals, and at 16px an aliased
  // edge is the difference between a mark and a smudge.
  const SS = 3;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let bgCover = 0;
      let fgCover = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const fx = x + (sx + 0.5) / SS;
          const fy = y + (sy + 0.5) / SS;
          // rounded-square test
          const cx = Math.min(Math.max(fx, r), size - r);
          const cy = Math.min(Math.max(fy, r), size - r);
          const inSquare = Math.hypot(fx - cx, fy - cy) <= r;
          if (!inSquare) continue;
          bgCover++;
          let d = Infinity;
          for (const s of segments) d = Math.min(d, distToSegment(fx, fy, s[0], s[1], s[2], s[3]));
          if (d <= stroke / 2) fgCover++;
        }
      }
      const total = SS * SS;
      const alpha = bgCover / total;
      const mark = fgCover / total;
      const i = (y * size + x) * 4;
      if (alpha === 0) {
        px[i] = px[i + 1] = px[i + 2] = px[i + 3] = 0;
        continue;
      }
      // Blend the mark over the background, then apply the shape's own coverage
      const mix = Math.min(1, mark / Math.max(alpha, 0.0001));
      px[i] = Math.round(lerp(BG[0], FG[0], mix));
      px[i + 1] = Math.round(lerp(BG[1], FG[1], mix));
      px[i + 2] = Math.round(lerp(BG[2], FG[2], mix));
      px[i + 3] = Math.round(alpha * 255);
    }
  }
  return px;
}

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // truecolour + alpha
  // Each scanline is prefixed with its filter type (0 = none)
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let offset = header.length + dir.length;
  entries.forEach((entry, i) => {
    const at = i * 16;
    // 256 is stored as 0
    dir[at] = entry.size >= 256 ? 0 : entry.size;
    dir[at + 1] = entry.size >= 256 ? 0 : entry.size;
    dir[at + 2] = 0; // palette
    dir[at + 3] = 0; // reserved
    dir.writeUInt16LE(1, at + 4); // colour planes
    dir.writeUInt16LE(32, at + 6); // bits per pixel
    dir.writeUInt32BE(0, at + 8);
    dir.writeUInt32LE(entry.png.length, at + 8);
    dir.writeUInt32LE(offset, at + 12);
    offset += entry.png.length;
  });
  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

function main() {
  const out = path.join(__dirname, '..', 'build');
  fs.mkdirSync(out, { recursive: true });
  const entries = SIZES.map((size) => ({ size, png: encodePng(size, render(size)) }));
  fs.writeFileSync(path.join(out, 'icon.ico'), buildIco(entries));
  // electron-builder uses icon.png for Linux and as a fallback
  const png256 = entries.find((e) => e.size === 256);
  fs.writeFileSync(path.join(out, 'icon.png'), png256.png);
  console.log(`build/icon.ico (${SIZES.join(', ')}) and build/icon.png written`);
}

main();

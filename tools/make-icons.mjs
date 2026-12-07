import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ICONS_DIR = path.join(ROOT_DIR, "icons");

const BG_COLOR = [31, 95, 191];
const CREAM_COLOR = [255, 248, 238];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter none
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const sign = (x1, y1, x2, y2, x3, y3) => (x1 - x3) * (y2 - y3) - (x2 - x3) * (y1 - y3);
  const d1 = sign(px, py, ax, ay, bx, by);
  const d2 = sign(px, py, bx, by, cx, cy);
  const d3 = sign(px, py, cx, cy, ax, ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function inRoundedRect(u, v, cx, cy, hx, hy, r) {
  const qx = Math.abs(u - cx) - (hx - r);
  const qy = Math.abs(v - cy) - (hy - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  const dist = Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
  return dist <= 0;
}

function samplePixel(u, v) {
  const dots = [0.38, 0.5, 0.62];
  for (const dx of dots) {
    if (Math.hypot(u - dx, v - 0.46) <= 0.045) {
      return BG_COLOR;
    }
  }
  const inBubble = inRoundedRect(u, v, 0.5, 0.46, 0.3, 0.21, 0.09);
  const inTail = pointInTriangle(u, v, 0.36, 0.62, 0.5, 0.62, 0.33, 0.76);
  if (inBubble || inTail) {
    return CREAM_COLOR;
  }
  return BG_COLOR;
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const subs = 4;
  const invSubs2 = 1 / (subs * subs);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      for (let sy = 0; sy < subs; sy += 1) {
        for (let sx = 0; sx < subs; sx += 1) {
          const u = (x + (sx + 0.5) / subs) / size;
          const v = (y + (sy + 0.5) / subs) / size;
          const [r, g, b] = samplePixel(u, v);
          rSum += r;
          gSum += g;
          bSum += b;
        }
      }
      const idx = (y * size + x) * 4;
      rgba[idx] = Math.round(rSum * invSubs2);
      rgba[idx + 1] = Math.round(gSum * invSubs2);
      rgba[idx + 2] = Math.round(bSum * invSubs2);
      rgba[idx + 3] = 255;
    }
  }
  return encodePng(size, size, rgba);
}

function buildSvg() {
  const s = 512;
  const x = (0.5 - 0.3) * s;
  const y = (0.46 - 0.21) * s;
  const w = 0.6 * s;
  const h = 0.42 * s;
  const r = 0.09 * s;
  const dotR = (0.045 * s).toFixed(2);
  const dotY = (0.46 * s).toFixed(2);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect width="512" height="512" rx="96" fill="#1F5FBF" />
  <rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}" rx="${r.toFixed(2)}" fill="#FFF8EE" />
  <polygon points="${(0.36 * s).toFixed(2)},${(0.62 * s).toFixed(2)} ${(0.5 * s).toFixed(2)},${(0.62 * s).toFixed(2)} ${(0.33 * s).toFixed(2)},${(0.76 * s).toFixed(2)}" fill="#FFF8EE" />
  <circle cx="${(0.38 * s).toFixed(2)}" cy="${dotY}" r="${dotR}" fill="#1F5FBF" />
  <circle cx="${(0.5 * s).toFixed(2)}" cy="${dotY}" r="${dotR}" fill="#1F5FBF" />
  <circle cx="${(0.62 * s).toFixed(2)}" cy="${dotY}" r="${dotR}" fill="#1F5FBF" />
</svg>
`;
}

fs.mkdirSync(ICONS_DIR, { recursive: true });
fs.writeFileSync(path.join(ICONS_DIR, "icon-192.png"), renderIcon(192));
fs.writeFileSync(path.join(ICONS_DIR, "icon-512.png"), renderIcon(512));
fs.writeFileSync(path.join(ICONS_DIR, "icon-maskable-512.png"), renderIcon(512));
fs.writeFileSync(path.join(ICONS_DIR, "apple-touch-icon.png"), renderIcon(180));
fs.writeFileSync(path.join(ICONS_DIR, "icon.svg"), buildSvg(), "utf8");
console.log("Generated PWA icons in icons/");

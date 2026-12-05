#!/usr/bin/env node
/**
 * Generates LodyNest's canonical icon suite directly from upstream Lody's read-only
 * jellyfish icon artwork by compositing a subtle, delicate starry-sky accent layer
 * strictly behind the original jellyfish silhouette (100% pixel-faithful jellyfish).
 *
 * Outputs (strictly inside `lodynest/` — zero upstream edits):
 * - `lodynest/assets/icons/icon-mac.png`         (1024x1024 macOS squircle RGBA)
 * - `lodynest/assets/icons/icon-mac.padded.png`  (1024x1024 10%-padded macOS Dock RGBA)
 * - `lodynest/assets/icons/icon.icns`            (macOS multi-resolution .icns via iconutil)
 * - `lodynest/assets/icons/icon.ico`             (Windows 7-size 16..256 32-bit .ico)
 * - `lodynest/assets/icons/icon.png`             (512x512 full-bleed square RGBA for Linux/window/tray)
 * - `lodynest/apps/web/public/favicon.ico`       (Web browser ICO)
 * - `lodynest/apps/web/public/favicon.svg`       (Web idle tab icon matching upstream favicon.ts)
 * - `lodynest/apps/web/public/favicon-unread.svg`(Web unread tab icon with notification dot)
 * - `lodynest/apps/web/public/apple-touch-icon.png` (180x180 full-bleed iOS/macOS web clip)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { LODYNEST_ROOT, resolveUpstreamLodyRoot } from './lib/upstream.mjs';

const W = 1024;
const H = 1024;
const MAC_PAD = 0.1;

function loadCanvasModule(lodyRoot) {
  const req = createRequire(import.meta.url);
  const pnpmDir = path.join(lodyRoot, 'node_modules/.pnpm');
  if (fs.existsSync(pnpmDir)) {
    const match = fs
      .readdirSync(pnpmDir)
      .find((entry) => entry.startsWith('@napi-rs+canvas@'));
    if (match) {
      const candidate = path.join(pnpmDir, match, 'node_modules/@napi-rs/canvas/index.js');
      if (fs.existsSync(candidate)) {
        return req(candidate);
      }
    }
  }
  return req('@napi-rs/canvas');
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Gentle curved diagonal cosmic band (top-left -> behind bell -> lower-right)
function bandWeight(x, y) {
  const nx = x / W;
  const ny = y / H;
  const curveY = 0.14 + 0.7 * nx - 0.05 * Math.sin(nx * Math.PI);
  const d = Math.abs(ny - curveY);
  return Math.exp(-(d * d) / (2 * 0.24 * 0.24));
}

const STAR_COLORS = {
  white: [248, 252, 255],
  coolWhite: [232, 244, 255],
  iceBlue: [188, 224, 255],
  aqua: [158, 246, 238],
  periwinkle: [204, 214, 255],
  warmIvory: [255, 246, 228],
};

function pickStarColor(rng) {
  const p = rng();
  if (p < 0.34) return STAR_COLORS.white;
  if (p < 0.56) return STAR_COLORS.coolWhite;
  if (p < 0.74) return STAR_COLORS.iceBlue;
  if (p < 0.87) return STAR_COLORS.aqua;
  if (p < 0.94) return STAR_COLORS.periwinkle;
  return STAR_COLORS.warmIvory;
}

function drawStarDot(ctx, x, y, r, rgb, alpha, haloScale = 3.2) {
  const [cr, cg, cb] = rgb;
  if (r >= 1.5 && haloScale > 1.2) {
    const hr = r * haloScale;
    const halo = ctx.createRadialGradient(x, y, 0, x, y, hr);
    halo.addColorStop(0, `rgba(${cr},${cg},${cb},${(alpha * 0.36).toFixed(3)})`);
    halo.addColorStop(0.28, `rgba(${cr},${cg},${cb},${(alpha * 0.14).toFixed(3)})`);
    halo.addColorStop(0.65, `rgba(${cr},${cg},${cb},${(alpha * 0.035).toFixed(3)})`);
    halo.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(x, y, hr, 0, Math.PI * 2);
    ctx.fill();
  }
  const coreR = r * 1.15;
  const grad = ctx.createRadialGradient(x, y, 0, x, y, coreR);
  grad.addColorStop(0, `rgba(255,255,255,${Math.min(1, alpha * 1.05).toFixed(3)})`);
  grad.addColorStop(0.45, `rgba(${cr},${cg},${cb},${(alpha * 0.86).toFixed(3)})`);
  grad.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, coreR, 0, Math.PI * 2);
  ctx.fill();
}

function drawNeedleGlint(ctx, x, y, rayLen, coreR, rgb, alpha, haloR) {
  const [cr, cg, cb] = rgb;
  const halo = ctx.createRadialGradient(x, y, 0, x, y, haloR);
  halo.addColorStop(0, `rgba(${cr},${cg},${cb},${(alpha * 0.45).toFixed(3)})`);
  halo.addColorStop(0.3, `rgba(${cr},${cg},${cb},${(alpha * 0.16).toFixed(3)})`);
  halo.addColorStop(0.7, `rgba(${cr},${cg},${cb},${(alpha * 0.03).toFixed(3)})`);
  halo.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(x, y, haloR, 0, Math.PI * 2);
  ctx.fill();

  const rayHalfThick = Math.max(0.75, coreR * 0.34);

  const hGrad = ctx.createLinearGradient(x - rayLen, y, x + rayLen, y);
  hGrad.addColorStop(0, `rgba(${cr},${cg},${cb},0)`);
  hGrad.addColorStop(0.35, `rgba(${cr},${cg},${cb},${(alpha * 0.38).toFixed(3)})`);
  hGrad.addColorStop(0.5, `rgba(255,255,255,${(alpha * 0.95).toFixed(3)})`);
  hGrad.addColorStop(0.65, `rgba(${cr},${cg},${cb},${(alpha * 0.38).toFixed(3)})`);
  hGrad.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
  ctx.fillStyle = hGrad;
  ctx.beginPath();
  ctx.moveTo(x - rayLen, y);
  ctx.quadraticCurveTo(x, y - rayHalfThick, x + rayLen, y);
  ctx.quadraticCurveTo(x, y + rayHalfThick, x - rayLen, y);
  ctx.closePath();
  ctx.fill();

  const vGrad = ctx.createLinearGradient(x, y - rayLen, x, y + rayLen);
  vGrad.addColorStop(0, `rgba(${cr},${cg},${cb},0)`);
  vGrad.addColorStop(0.35, `rgba(${cr},${cg},${cb},${(alpha * 0.38).toFixed(3)})`);
  vGrad.addColorStop(0.5, `rgba(255,255,255,${(alpha * 0.95).toFixed(3)})`);
  vGrad.addColorStop(0.65, `rgba(${cr},${cg},${cb},${(alpha * 0.38).toFixed(3)})`);
  vGrad.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
  ctx.fillStyle = vGrad;
  ctx.beginPath();
  ctx.moveTo(x, y - rayLen);
  ctx.quadraticCurveTo(x + rayHalfThick, y, x, y + rayLen);
  ctx.quadraticCurveTo(x - rayHalfThick, y, x, y - rayLen);
  ctx.closePath();
  ctx.fill();

  drawStarDot(ctx, x, y, coreR, rgb, alpha, 2.2);
}

function resizeCanvas(createCanvas, srcCanvas, targetSize) {
  const dst = createCanvas(targetSize, targetSize);
  const ctx = dst.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(srcCanvas, 0, 0, targetSize, targetSize);
  return dst;
}

function encodeBmpDibEntry(rgba, size) {
  const headerSize = 40;
  const xorSize = size * size * 4;
  const andRowStride = Math.ceil(size / 32) * 4;
  const andSize = andRowStride * size;
  const buf = Buffer.alloc(headerSize + xorSize + andSize);

  buf.writeUInt32LE(headerSize, 0);
  buf.writeInt32LE(size, 4);
  buf.writeInt32LE(size * 2, 8);
  buf.writeUInt16LE(1, 12);
  buf.writeUInt16LE(32, 14);
  buf.writeUInt32LE(0, 16);
  buf.writeUInt32LE(xorSize + andSize, 20);

  let xorOff = headerSize;
  for (let y = size - 1; y >= 0; y--) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      buf[xorOff++] = rgba[idx + 2]; // B
      buf[xorOff++] = rgba[idx + 1]; // G
      buf[xorOff++] = rgba[idx]; // R
      buf[xorOff++] = rgba[idx + 3]; // A
    }
  }

  const andBase = headerSize + xorSize;
  for (let y = size - 1; y >= 0; y--) {
    const rowOff = andBase + (size - 1 - y) * andRowStride;
    for (let x = 0; x < size; x++) {
      const a = rgba[(y * size + x) * 4 + 3];
      if (a === 0) {
        buf[rowOff + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }

  return buf;
}

function buildWindowsIco(createCanvas, squircleMasterCanvas) {
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const entries = sizes.map((size) => {
    const scaled = resizeCanvas(createCanvas, squircleMasterCanvas, size);
    if (size === 256) {
      return { size, payload: scaled.toBuffer('image/png') };
    }
    const rgba = scaled.getContext('2d').getImageData(0, 0, size, size).data;
    return { size, payload: encodeBmpDibEntry(rgba, size) };
  });

  const headerLen = 6 + entries.length * 16;
  const totalLen = headerLen + entries.reduce((sum, e) => sum + e.payload.length, 0);
  const ico = Buffer.alloc(totalLen);

  ico.writeUInt16LE(0, 0); // reserved
  ico.writeUInt16LE(1, 2); // type: ICON
  ico.writeUInt16LE(entries.length, 4);

  let dataOffset = headerLen;
  entries.forEach((entry, i) => {
    const dirOff = 6 + i * 16;
    ico[dirOff] = entry.size >= 256 ? 0 : entry.size;
    ico[dirOff + 1] = entry.size >= 256 ? 0 : entry.size;
    ico[dirOff + 2] = 0; // palette count
    ico[dirOff + 3] = 0; // reserved
    ico.writeUInt16LE(1, dirOff + 4); // planes
    ico.writeUInt16LE(32, dirOff + 6); // bpp
    ico.writeUInt32LE(entry.payload.length, dirOff + 8);
    ico.writeUInt32LE(dataOffset, dirOff + 12);
    entry.payload.copy(ico, dataOffset);
    dataOffset += entry.payload.length;
  });

  return ico;
}

function buildMacIcns(createCanvas, paddedMasterCanvas, outputIcnsPath) {
  const variants = [
    ['icon_16x16.png', 16],
    ['icon_16x16@2x.png', 32],
    ['icon_32x32.png', 32],
    ['icon_32x32@2x.png', 64],
    ['icon_128x128.png', 128],
    ['icon_128x128@2x.png', 256],
    ['icon_256x256.png', 256],
    ['icon_256x256@2x.png', 512],
    ['icon_512x512.png', 512],
    ['icon_512x512@2x.png', 1024],
  ];

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-iconset-'));
  const iconsetDir = path.join(tmpDir, 'icon.iconset');
  fs.mkdirSync(iconsetDir, { recursive: true });
  try {
    for (const [filename, size] of variants) {
      const scaled =
        size === W ? paddedMasterCanvas : resizeCanvas(createCanvas, paddedMasterCanvas, size);
      fs.writeFileSync(path.join(iconsetDir, filename), scaled.toBuffer('image/png'));
    }
    execFileSync('iconutil', ['--convert', 'icns', iconsetDir, '-o', outputIcnsPath], {
      stdio: 'inherit',
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function buildFaviconSvgs(base64Png) {
  const idleSvg = `<svg width="64" height="64" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
  <image width="64" height="64" href="data:image/png;base64,${base64Png}" />
</svg>
`;

  const unreadSvg = `<svg width="64" height="64" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
  <style>
    .halo { fill: #f5f7fb; }
    @media (prefers-color-scheme: dark) {
      .halo { fill: #09090b; }
    }
  </style>
  <image width="64" height="64" href="data:image/png;base64,${base64Png}" />
  <circle cx="52" cy="12" r="11" class="halo" />
  <circle cx="52" cy="12" r="8.5" fill="#3b82f6" />
</svg>
`;
  return { idleSvg, unreadSvg };
}

async function main() {
  const lodyRoot = resolveUpstreamLodyRoot();
  const { createCanvas, loadImage } = loadCanvasModule(lodyRoot);

  const upstreamMacPng = path.join(lodyRoot, 'apps/electron/build/icon-mac.png');
  const upstreamSquarePng = path.join(lodyRoot, 'apps/electron/build/icon-source.png');
  const macImg = await loadImage(fs.readFileSync(upstreamMacPng));
  const squareImg = await loadImage(fs.readFileSync(upstreamSquarePng));

  // 1. Read native 1024x1024 macOS squircle master
  const origMacCanvas = createCanvas(W, H);
  const origMacCtx = origMacCanvas.getContext('2d');
  origMacCtx.drawImage(macImg, 0, 0, W, H);
  const origMac = origMacCtx.getImageData(0, 0, W, H).data;

  // 2. Build seamless 1024x1024 full-bleed square base:
  //    upscaled matte charcoal corners from icon-source.png + native 1024x1024 icon-mac.png on top
  const origSquareCanvas = createCanvas(W, H);
  const origSquareCtx = origSquareCanvas.getContext('2d');
  origSquareCtx.imageSmoothingEnabled = true;
  origSquareCtx.imageSmoothingQuality = 'high';
  origSquareCtx.drawImage(squareImg, 0, 0, W, H);
  origSquareCtx.drawImage(origMacCanvas, 0, 0, W, H);
  const origSquare = origSquareCtx.getImageData(0, 0, W, H).data;

  // 3. Extract smooth anti-aliased jellyfish foreground alpha mask directly from 1024x1024 artwork
  const jellyAlpha = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const idx = i * 4;
    if (origMac[idx + 3] === 0) {
      jellyAlpha[i] = 0;
      continue;
    }
    const dr = Math.max(0, origMac[idx] - 18);
    const dg = Math.max(0, origMac[idx + 1] - 20);
    const db = Math.max(0, origMac[idx + 2] - 20);
    const dist = Math.sqrt(dr * dr + dg * dg + db * db);
    const t = Math.max(0, Math.min(1, (dist - 8) / 82));
    jellyAlpha[i] = Math.min(1, Math.pow(t, 0.8));
  }

  function isClearOfJelly(x, y, marginPx = 12) {
    const ix = Math.round(x);
    const iy = Math.round(y);
    for (let dy = -marginPx; dy <= marginPx; dy += 2) {
      for (let dx = -marginPx; dx <= marginPx; dx += 2) {
        if (dx * dx + dy * dy > marginPx * marginPx) continue;
        const nx = ix + dx;
        const ny = iy + dy;
        if (nx < 0 || nx >= W || ny < 0 || ny >= H) return false;
        if (jellyAlpha[ny * W + nx] > 0.08) return false;
      }
    }
    return true;
  }

  function isInsideSafeSquircle(x, y, insetPx = 54) {
    const ix = Math.round(x);
    const iy = Math.round(y);
    for (let dy = -insetPx; dy <= insetPx; dy += 6) {
      for (let dx = -insetPx; dx <= insetPx; dx += 6) {
        if (dx * dx + dy * dy > insetPx * insetPx) continue;
        const nx = ix + dx;
        const ny = iy + dy;
        if (nx < 0 || nx >= W || ny < 0 || ny >= H) return false;
        if (origMac[(ny * W + nx) * 4 + 3] < 255) return false;
      }
    }
    return true;
  }

  // 4. Paint subtle, refined starry-sky layer on a transparent 1024x1024 canvas
  const starCanvas = createCanvas(W, H);
  const sctx = starCanvas.getContext('2d');
  const rng = mulberry32(42019);

  // Whisper-soft deep-night cosmic depth behind the jellyfish
  const mistAlpha = 0.072;
  const mistSpots = [
    { x: 250, y: 270, r: 290, col: [34, 72, 128], a: mistAlpha * 0.72 },
    { x: 520, y: 420, r: 370, col: [22, 82, 108], a: mistAlpha * 0.95 },
    { x: 760, y: 690, r: 310, col: [30, 62, 118], a: mistAlpha * 0.68 },
    { x: 740, y: 210, r: 230, col: [24, 96, 104], a: mistAlpha * 0.48 },
  ];
  for (const spot of mistSpots) {
    const g = sctx.createRadialGradient(spot.x, spot.y, 0, spot.x, spot.y, spot.r);
    g.addColorStop(0, `rgba(${spot.col[0]},${spot.col[1]},${spot.col[2]},${spot.a.toFixed(4)})`);
    g.addColorStop(
      0.5,
      `rgba(${spot.col[0]},${spot.col[1]},${spot.col[2]},${(spot.a * 0.35).toFixed(4)})`
    );
    g.addColorStop(1, `rgba(${spot.col[0]},${spot.col[1]},${spot.col[2]},0)`);
    sctx.fillStyle = g;
    sctx.fillRect(0, 0, W, H);
  }

  const placed = [];
  const tooClose = (x, y, d) => placed.some((p) => (p.x - x) ** 2 + (p.y - y) ** 2 < d * d);

  // Asymmetric triad of razor-fine astronomical diffraction glints
  const glints = [
    { x: 214, y: 196, ray: 16, core: 2.6, rgb: STAR_COLORS.white, alpha: 0.96, halo: 19 },
    { x: 794, y: 726, ray: 14, core: 2.4, rgb: STAR_COLORS.iceBlue, alpha: 0.93, halo: 17 },
    { x: 814, y: 164, ray: 12.5, core: 2.1, rgb: STAR_COLORS.aqua, alpha: 0.9, halo: 15 },
  ];
  for (const g of glints) {
    drawNeedleGlint(sctx, g.x, g.y, g.ray, g.core, g.rgb, g.alpha, g.halo);
    placed.push({ x: g.x, y: g.y });
  }

  // Hand-curated lead stars + delicate peeking depth stars behind the jellyfish
  const leadStars = [
    { x: 182, y: 248, r: 3.2, rgb: STAR_COLORS.white, alpha: 0.96, halo: 3.8 },
    { x: 268, y: 144, r: 2.6, rgb: STAR_COLORS.iceBlue, alpha: 0.86, halo: 3.2 },
    { x: 312, y: 274, r: 2.2, rgb: STAR_COLORS.coolWhite, alpha: 0.8, halo: 2.8 },
    { x: 124, y: 392, r: 2.4, rgb: STAR_COLORS.periwinkle, alpha: 0.82, halo: 3.0 },
    { x: 472, y: 128, r: 2.6, rgb: STAR_COLORS.warmIvory, alpha: 0.88, halo: 3.3 },
    { x: 642, y: 112, r: 2.2, rgb: STAR_COLORS.aqua, alpha: 0.78, halo: 2.8 },
    { x: 848, y: 222, r: 3.0, rgb: STAR_COLORS.aqua, alpha: 0.93, halo: 3.6 },
    { x: 896, y: 382, r: 2.3, rgb: STAR_COLORS.coolWhite, alpha: 0.82, halo: 3.0 },
    { x: 834, y: 558, r: 2.7, rgb: STAR_COLORS.iceBlue, alpha: 0.88, halo: 3.4 },
    { x: 752, y: 696, r: 3.3, rgb: STAR_COLORS.white, alpha: 0.96, halo: 3.8 },
    { x: 862, y: 786, r: 2.4, rgb: STAR_COLORS.periwinkle, alpha: 0.84, halo: 3.0 },
    { x: 678, y: 838, r: 2.5, rgb: STAR_COLORS.aqua, alpha: 0.86, halo: 3.2 },
    { x: 178, y: 748, r: 2.9, rgb: STAR_COLORS.iceBlue, alpha: 0.9, halo: 3.5 },
    { x: 256, y: 868, r: 2.2, rgb: STAR_COLORS.warmIvory, alpha: 0.78, halo: 2.8 },
    // Subtle peeking pinpoints in dark gaps right beside/between the tentacles
    { x: 374, y: 474, r: 1.9, rgb: STAR_COLORS.coolWhite, alpha: 0.8, halo: 2.6 },
    { x: 650, y: 562, r: 2.1, rgb: STAR_COLORS.aqua, alpha: 0.84, halo: 2.8 },
    { x: 546, y: 788, r: 2.0, rgb: STAR_COLORS.iceBlue, alpha: 0.78, halo: 2.6 },
    { x: 314, y: 716, r: 1.7, rgb: STAR_COLORS.coolWhite, alpha: 0.72, halo: 2.4 },
  ];
  for (const s of leadStars) {
    drawStarDot(sctx, s.x, s.y, s.r, s.rgb, s.alpha, s.halo);
    placed.push({ x: s.x, y: s.y });
  }

  // Tier 2: Crisp small stars with gentle diagonal constellation flow
  let attempts = 0;
  let t2 = 0;
  while (t2 < 38 && attempts < 6000) {
    attempts++;
    const x = 62 + rng() * (W - 124);
    const y = 62 + rng() * (H - 124);
    if (!isInsideSafeSquircle(x, y, 54)) continue;
    if (!isClearOfJelly(x, y, 13)) continue;
    if (rng() > 0.35 + 0.65 * bandWeight(x, y)) continue;
    if (tooClose(x, y, 54)) continue;
    const r = 1.6 + Math.pow(rng(), 1.4) * 1.2;
    const alpha = 0.58 + rng() * 0.32;
    drawStarDot(sctx, x, y, r, pickStarColor(rng), alpha, 2.8);
    placed.push({ x, y });
    t2++;
  }

  // Tier 1: Ultra-fine distant micro stardust specks
  attempts = 0;
  let t1 = 0;
  while (t1 < 110 && attempts < 10000) {
    attempts++;
    const x = 54 + rng() * (W - 108);
    const y = 54 + rng() * (H - 108);
    if (!isInsideSafeSquircle(x, y, 44)) continue;
    if (!isClearOfJelly(x, y, 6)) continue;
    if (rng() > 0.28 + 0.72 * bandWeight(x, y)) continue;
    if (tooClose(x, y, 26)) continue;
    const r = 0.8 + Math.pow(rng(), 1.6) * 0.8;
    const alpha = 0.24 + rng() * 0.32;
    drawStarDot(sctx, x, y, r, pickStarColor(rng), alpha, 1.5);
    placed.push({ x, y });
    t1++;
  }

  // 5. Composite star layer STRICTLY behind the jellyfish onto BOTH full-bleed square & macOS squircle
  const starData = sctx.getImageData(0, 0, W, H).data;

  const fullSquareCanvas = createCanvas(W, H);
  const fullSquareCtx = fullSquareCanvas.getContext('2d');
  const fullSquareImg = fullSquareCtx.createImageData(W, H);
  const sqOut = fullSquareImg.data;

  const macSquircleCanvas = createCanvas(W, H);
  const macSquircleCtx = macSquircleCanvas.getContext('2d');
  const macSquircleImg = macSquircleCtx.createImageData(W, H);
  const macOut = macSquircleImg.data;

  for (let i = 0; i < W * H; i++) {
    const idx = i * 4;
    const bgWeight = 1 - jellyAlpha[i];
    const sa = (starData[idx + 3] / 255) * bgWeight;
    const addR = sa > 0.0001 ? Math.max(0, starData[idx] - 15) * sa : 0;
    const addG = sa > 0.0001 ? Math.max(0, starData[idx + 1] - 16) * sa : 0;
    const addB = sa > 0.0001 ? Math.max(0, starData[idx + 2] - 16) * sa : 0;

    // Full-bleed square (100% opaque corners)
    sqOut[idx] = Math.min(255, Math.round(origSquare[idx] + addR));
    sqOut[idx + 1] = Math.min(255, Math.round(origSquare[idx + 1] + addG));
    sqOut[idx + 2] = Math.min(255, Math.round(origSquare[idx + 2] + addB));
    sqOut[idx + 3] = 255;

    // macOS squircle (exact original squircle alpha silhouette)
    const macA = origMac[idx + 3];
    if (macA === 0) {
      macOut[idx] = macOut[idx + 1] = macOut[idx + 2] = macOut[idx + 3] = 0;
    } else {
      macOut[idx] = Math.min(255, Math.round(origMac[idx] + addR));
      macOut[idx + 1] = Math.min(255, Math.round(origMac[idx + 1] + addG));
      macOut[idx + 2] = Math.min(255, Math.round(origMac[idx + 2] + addB));
      macOut[idx + 3] = macA;
    }
  }
  fullSquareCtx.putImageData(fullSquareImg, 0, 0);
  macSquircleCtx.putImageData(macSquircleImg, 0, 0);

  // 6. Generate 10%-padded macOS Dock master (identical geometry to upstream pad-mac-icon.py --pad 0.10)
  const paddedCanvas = createCanvas(W, H);
  const paddedCtx = paddedCanvas.getContext('2d');
  const targetSize = Math.round(W * (1 - 2 * MAC_PAD)); // 819
  const offset = Math.floor((W - targetSize) / 2); // 102
  paddedCtx.imageSmoothingEnabled = true;
  paddedCtx.imageSmoothingQuality = 'high';
  paddedCtx.drawImage(macSquircleCanvas, offset, offset, targetSize, targetSize);

  // 7. Write all canonical LodyNest icon artifacts
  const iconsDir = path.join(LODYNEST_ROOT, 'assets/icons');
  const webPublicDir = path.join(LODYNEST_ROOT, 'apps/web/public');
  fs.mkdirSync(iconsDir, { recursive: true });
  fs.mkdirSync(webPublicDir, { recursive: true });

  const iconMacPath = path.join(iconsDir, 'icon-mac.png');
  const iconMacPaddedPath = path.join(iconsDir, 'icon-mac.padded.png');
  const iconPngPath = path.join(iconsDir, 'icon.png');
  const iconIcoPath = path.join(iconsDir, 'icon.ico');
  const iconIcnsPath = path.join(iconsDir, 'icon.icns');

  fs.writeFileSync(iconMacPath, macSquircleCanvas.toBuffer('image/png'));
  fs.writeFileSync(iconMacPaddedPath, paddedCanvas.toBuffer('image/png'));
  fs.writeFileSync(iconPngPath, resizeCanvas(createCanvas, fullSquareCanvas, 512).toBuffer('image/png'));

  const icoBuffer = buildWindowsIco(createCanvas, macSquircleCanvas);
  fs.writeFileSync(iconIcoPath, icoBuffer);

  if (process.platform === 'darwin') {
    buildMacIcns(createCanvas, paddedCanvas, iconIcnsPath);
  } else {
    console.warn('[generate-icons] Skipping icon.icns generation on non-macOS host.');
  }

  // Web SPA public icons (favicon.ico, favicon.svg, favicon-unread.svg, apple-touch-icon.png)
  fs.writeFileSync(path.join(webPublicDir, 'favicon.ico'), icoBuffer);
  fs.writeFileSync(
    path.join(webPublicDir, 'apple-touch-icon.png'),
    resizeCanvas(createCanvas, fullSquareCanvas, 180).toBuffer('image/png')
  );
  const favicon64B64 = resizeCanvas(createCanvas, macSquircleCanvas, 64)
    .toBuffer('image/png')
    .toString('base64');
  const { idleSvg, unreadSvg } = buildFaviconSvgs(favicon64B64);
  fs.writeFileSync(path.join(webPublicDir, 'favicon.svg'), idleSvg);
  fs.writeFileSync(path.join(webPublicDir, 'favicon-unread.svg'), unreadSvg);

  console.log(
    `[generate-icons] Generated LodyNest starry icons (glints=${glints.length}, lead=${leadStars.length}, t2=${t2}, t1=${t1}):`
  );
  for (const out of [
    iconMacPath,
    iconMacPaddedPath,
    iconPngPath,
    iconIcoPath,
    iconIcnsPath,
    path.join(webPublicDir, 'favicon.ico'),
    path.join(webPublicDir, 'favicon.svg'),
    path.join(webPublicDir, 'favicon-unread.svg'),
    path.join(webPublicDir, 'apple-touch-icon.png'),
  ]) {
    if (fs.existsSync(out)) {
      const kb = (fs.statSync(out).size / 1024).toFixed(1);
      console.log(`  - ${path.relative(LODYNEST_ROOT, out)} (${kb} KiB)`);
    }
  }
}

await main();

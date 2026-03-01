#!/usr/bin/env node
// scripts/generate-favicons.cjs
// ─────────────────────────────────────────────────────────────────────────────
// Generates favicon assets from the Noise2Quite logo PNG.
//
// Source: ../backend/src/Noise2Quite.Api/Resources/Image/Noise2Quite-logo.png
// Outputs (all written to ../public/):
//   favicon.ico              – multi-size ICO (16, 32, 48)
//   favicon-16x16.png
//   favicon-32x32.png
//   favicon-48x48.png
//   apple-touch-icon.png     – 180×180
//   android-chrome-192x192.png
//   android-chrome-512x512.png
//
// The transparent source is also saved to the backend Resources/Image folder:
//   Noise2Quite-logo.transparent.png
//
// Usage:
//   node scripts/generate-favicons.cjs
//   npm run favicons
//
// Dependencies (devDependencies):
//   sharp       – image resize + raw pixel manipulation
//   png-to-ico  – multi-size ICO assembly (default export accepts file paths)
// ─────────────────────────────────────────────────────────────────────────────
'use strict';

const path     = require('path');
const fs       = require('fs');
const os       = require('os');
const sharp    = require('sharp');

// png-to-ico is an ES module; we load it via dynamic import()
async function pngPathsToIco(filePaths) {
  const { default: pngToIco } = await import('png-to-ico');
  return pngToIco(filePaths);
}

// ── Paths ─────────────────────────────────────────────────────────────────────
const ROOT     = path.resolve(__dirname, '..');
const SRC_LOGO = path.resolve(ROOT, '..', 'backend', 'src',
  'Noise2Quite.Api', 'Resources', 'Image', 'Noise2Quite-logo.png');
const OUT_DIR  = path.join(ROOT, 'public');

// Transparent logo written back to backend so it can also be served via API
const BACKEND_TRANSPARENT = path.resolve(ROOT, '..', 'backend', 'src',
  'Noise2Quite.Api', 'Resources', 'Image', 'Noise2Quite-logo.transparent.png');

// ── White-to-transparent threshold ───────────────────────────────────────────
// Pixels where R, G, B are ALL ≥ this value are treated as white background
// and made fully transparent. 230/255 catches near-white anti-aliasing halos.
const WHITE_THRESHOLD = 230;

// ── Output sizes ─────────────────────────────────────────────────────────────
const PNG_SIZES = [
  { name: 'favicon-16x16.png',           size: 16  },
  { name: 'favicon-32x32.png',           size: 32  },
  { name: 'favicon-48x48.png',           size: 48  },
  { name: 'apple-touch-icon.png',        size: 180 },
  { name: 'android-chrome-192x192.png',  size: 192 },
  { name: 'android-chrome-512x512.png',  size: 512 },
];

// Sizes fed into the ICO (must have corresponding PNG_SIZES entries)
const ICO_SIZES = [16, 32, 48];

// ── Helper: raw white → transparent conversion ────────────────────────────────
async function makeTransparent(sourcePath) {
  console.log(`[favicons] Reading source: ${path.basename(sourcePath)}`);

  const { data: rawRGBA, info } = await sharp(sourcePath)
    .ensureAlpha()   // adds alpha=255 if source has no alpha channel
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { width, height, channels } = info; // channels === 4
  console.log(`[favicons] Source dimensions: ${width}×${height}, ${channels} ch`);

  const pixels   = new Uint8Array(rawRGBA.buffer);
  let replaced   = 0;

  console.log(`[favicons] Removing white background (threshold ≥ ${WHITE_THRESHOLD}) …`);

  for (let i = 0; i < pixels.length; i += 4) {
    if (
      pixels[i]     >= WHITE_THRESHOLD &&   // R
      pixels[i + 1] >= WHITE_THRESHOLD &&   // G
      pixels[i + 2] >= WHITE_THRESHOLD      // B
    ) {
      pixels[i]     = 0;
      pixels[i + 1] = 0;
      pixels[i + 2] = 0;
      pixels[i + 3] = 0;  // fully transparent
      replaced++;
    }
  }

  const total = width * height;
  console.log(`[favicons] Replaced ${replaced.toLocaleString()} / ${total.toLocaleString()} px ` +
    `(${(replaced / total * 100).toFixed(1)}%)`);

  // Re-encode as RGBA PNG
  const transparentPng = await sharp(Buffer.from(pixels.buffer), {
    raw: { width, height, channels: 4 },
  }).png().toBuffer();

  console.log(`[favicons] Transparent PNG: ${(transparentPng.length / 1024).toFixed(0)} KB`);
  return transparentPng;
}

// ── Helper: resize + square-pad to target size ────────────────────────────────
async function resizeToSquare(srcBuffer, size) {
  return sharp(srcBuffer)
    .resize(size, size, {
      fit:        'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },  // transparent letterbox
    })
    .png()
    .toBuffer();
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  // Validate source
  if (!fs.existsSync(SRC_LOGO)) {
    console.error(`[favicons] ERROR: Source logo not found:\n  ${SRC_LOGO}`);
    process.exit(1);
  }

  // Ensure output directory exists (should already, but be safe)
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // ── Step 1: make background transparent ───────────────────────────────────
  const transparentPng = await makeTransparent(SRC_LOGO);

  // Save transparent version to backend Resources/Image (for /resources/images/ endpoint)
  fs.writeFileSync(BACKEND_TRANSPARENT, transparentPng);
  console.log(`[favicons] Saved backend transparent logo: ${path.basename(BACKEND_TRANSPARENT)}`);

  // ── Step 2: generate every PNG size ───────────────────────────────────────
  // We also hold on to the ICO-bound sizes to pass as temp files to png-to-ico
  const tempDir   = fs.mkdtempSync(path.join(os.tmpdir(), 'n2q-favicons-'));
  const icoInputs = [];  // { size, tempPath }

  for (const { name, size } of PNG_SIZES) {
    const buf  = await resizeToSquare(transparentPng, size);
    const dest = path.join(OUT_DIR, name);
    fs.writeFileSync(dest, buf);
    console.log(`[favicons] Written: ${name.padEnd(33)} ${(buf.length / 1024).toFixed(0).padStart(4)} KB`);

    if (ICO_SIZES.includes(size)) {
      const tmp = path.join(tempDir, `ico-${size}.png`);
      fs.writeFileSync(tmp, buf);
      icoInputs.push({ size, tempPath: tmp });
    }
  }

  // ── Step 3: build ICO from temp PNG files ─────────────────────────────────
  console.log(`[favicons] Building favicon.ico (${ICO_SIZES.join(', ')} px) …`);
  // Sort smallest→largest — conventional ICO ordering
  icoInputs.sort((a, b) => a.size - b.size);
  const tempPaths = icoInputs.map(x => x.tempPath);

  const icoBuffer = await pngPathsToIco(tempPaths);
  const icoPath   = path.join(OUT_DIR, 'favicon.ico');
  fs.writeFileSync(icoPath, icoBuffer);
  console.log(`[favicons] Written: favicon.ico${''.padEnd(26)} ${(icoBuffer.length / 1024).toFixed(0).padStart(4)} KB`);

  // Clean up temp dir
  try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}

  // ── Summary ───────────────────────────────────────────────────────────────
  console.log('\n[favicons] ✓ Done. Files in public/:');
  fs.readdirSync(OUT_DIR)
    .filter(f => f.endsWith('.png') || f.endsWith('.ico'))
    .sort()
    .forEach(f => {
      const kb = (fs.statSync(path.join(OUT_DIR, f)).size / 1024).toFixed(0);
      console.log(`  ${f.padEnd(38)} ${kb.padStart(5)} KB`);
    });
}

main().catch(err => {
  console.error('[favicons] FATAL:', err.message);
  console.error(err.stack);
  process.exit(1);
});

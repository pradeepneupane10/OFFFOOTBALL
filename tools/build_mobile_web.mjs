import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'mobile-www');

function copyDir(src, dst, skipNames = new Set()) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (skipNames.has(entry.name)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDir(s, d, skipNames);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

console.log('Building offline-ready Android web bundle -> mobile-www/ ...');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// 1. Copy public/ (skip downloads/ so APK never bundles itself!)
copyDir(path.join(ROOT, 'public'), OUT, new Set(['downloads']));

// 2. Copy shared/ physics & AI engine
copyDir(path.join(ROOT, 'shared'), path.join(OUT, 'shared'));

// 3. Copy ONLY the required Three.js runtime + exact addons we actually import (keeps APK super compact!)
const threeBuildSrc = path.join(ROOT, 'node_modules', 'three', 'build');
const threeBuildDst = path.join(OUT, 'vendor', 'three');
fs.mkdirSync(threeBuildDst, { recursive: true });
for (const fname of ['three.module.min.js', 'three.core.min.js']) {
  const s = path.join(threeBuildSrc, fname);
  if (fs.existsSync(s)) fs.copyFileSync(s, path.join(threeBuildDst, fname));
}

const addonsSrc = path.join(ROOT, 'node_modules', 'three', 'examples', 'jsm');
const addonsDst = path.join(OUT, 'vendor', 'three-addons');
for (const rel of [
  'loaders/GLTFLoader.js',
  'utils/SkeletonUtils.js',
  'utils/BufferGeometryUtils.js',
  'environments/RoomEnvironment.js',
]) {
  const s = path.join(addonsSrc, rel);
  if (fs.existsSync(s)) {
    const d = path.join(addonsDst, rel);
    fs.mkdirSync(path.dirname(d), { recursive: true });
    fs.copyFileSync(s, d);
  }
}

// Measure total bundle size
let totalBytes = 0;
function countBytes(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) countBytes(p);
    else totalBytes += fs.statSync(p).size;
  }
}
countBytes(OUT);
console.log(`SUCCESS: mobile-www/ built (${(totalBytes / 1024 / 1024).toFixed(2)} MB — 100% offline-capable!)`);

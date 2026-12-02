#!/usr/bin/env node
/**
 * Veil - release manifest.
 *
 * Writes release/MANIFEST.json: every file of every bundle with its
 * SHA-256, plus the checksum of the bundle itself. It is the artefact an
 * administrator can verify a downloaded copy against, and it makes a
 * tampered file in the bundle visible at a glance.
 *
 *   node scripts/release-manifest.mjs           -> write the manifest
 *   node scripts/release-manifest.mjs --check   -> verify the bundles
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const dist = join(root, 'dist');
const out = join(root, 'release', 'MANIFEST.json');

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function walk(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walk(full, base));
    else out.push({ path: relative(base, full).split(sep).join('/'), size: st.size, sha256: sha256(readFileSync(full)) });
  }
  return out;
}

const VERSION = JSON.parse(readFileSync(join(root, 'manifest.chrome.json'), 'utf8')).version;

function bundles() {
  const list = [];
  for (const browser of ['chrome', 'firefox']) {
    const dir = join(dist, browser);
    if (!existsSync(dir)) continue;
    const files = walk(dir);
    const zip = join(dist, 'veil-' + browser + '-' + VERSION + '.zip');
    list.push({
      bundle: 'veil-' + browser + '-' + VERSION + '.zip',
      unpacked: 'dist/' + browser,
      zip: existsSync(zip) ? { path: 'dist/veil-' + browser + '-' + VERSION + '.zip', sha256: sha256(readFileSync(zip)), size: statSync(zip).size } : null,
      fileCount: files.length,
      files
    });
  }
  return list;
}

const check = process.argv.includes('--check');
const manifest = {
  generated: new Date().toISOString(),
  algorithm: 'sha256',
  bundles: bundles()
};

if (!check) {
  writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
  console.log('wrote ' + relative(root, out) + ' (' + manifest.bundles.length + ' bundles)');
} else {
  let bad = 0;
  for (const b of manifest.bundles) {
    const dir = join(root, b.unpacked);
    const now = walk(dir);
    const before = new Map(b.files.map((f) => [f.path, f.sha256]));
    for (const f of now) {
      if (before.get(f.path) !== f.sha256) { console.log('CHANGED  ' + b.bundle + ' :: ' + f.path); bad++; }
    }
    for (const p of before.keys()) {
      if (!now.find((f) => f.path === p)) { console.log('MISSING  ' + b.bundle + ' :: ' + p); bad++; }
    }
    console.log((bad ? 'FAIL' : 'PASS') + '  ' + b.bundle + ' (' + now.length + ' files)');
  }
  console.log(bad ? bad + ' file(s) differ' : 'every file matches the manifest');
  if (bad) process.exit(1);
}

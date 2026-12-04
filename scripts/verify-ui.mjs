#!/usr/bin/env node
/**
 * Veil - UI verification.
 *
 * Loads the built extension into a real Chromium and checks the two pages
 * a user actually touches: the options page (every toggle is rendered and
 * the device-identity flags are there) and the fingerprint report page (the
 * engine really applies to it, so the camera list is neutralised and the
 * page reports the spoofed values).
 *
 *   node scripts/verify-ui.mjs
 */
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const extPath = join(root, 'dist', 'chrome');

const dir = mkdtempSync(join(tmpdir(), 'veil-ui-'));
const ctx = await chromium.launchPersistentContext(dir, {
  channel: 'chromium',
  headless: true,
  args: [
    '--disable-extensions-except=' + extPath,
    '--load-extension=' + extPath
  ]
});

const errors = [];
ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(p.url() + ': ' + e.message)));

let worker = ctx.serviceWorkers()[0];
if (!worker) {
  for (let i = 0; i < 30 && !worker; i++) {
    worker = await ctx.waitForEvent('serviceworker', { timeout: 3000 }).catch(() => null);
  }
}
if (!worker) {
  console.error('the extension did not load');
  await ctx.close();
  process.exit(1);
}
const id = new URL(worker.url()).host;

const NEW_FLAGS = [
  'spoofPairedDevices', 'spoofAppearance', 'spoofPosture',
  'spoofMotion', 'spoofPermissionState', 'hideAuthenticator'
];

/* --- the options page --- */
const opts = await ctx.newPage();
opts.on('pageerror', (e) => errors.push('options: ' + e.message));
await opts.goto('chrome-extension://' + id + '/src/options/options.html');
await opts.waitForTimeout(2000);
const ui = await opts.evaluate(() => {
  const boxes = Array.from(document.querySelectorAll('input[data-flag]'));
  const items = Array.from(document.querySelectorAll('#postureList li')).map((x) => x.textContent);
  const summary = document.getElementById('postureSummary');
  const auditRows = Array.from(document.querySelectorAll('#auditList .auditrow')).map((x) => x.textContent);
  const banner = document.getElementById('managedBanner');
  return {
    total: boxes.length,
    names: boxes.map((b) => b.dataset.flag),
    posture: { count: items.length, first: items[0] || '', all: items.join(' | '), summary: summary ? summary.textContent : '' },
    audit: { count: auditRows.length, first: auditRows[0] || '' },
    managedBanner: banner ? banner.style.display : 'missing',
    rotation: (() => {
      const mode = document.getElementById('rotMode');
      return {
        hasMode: !!mode,
        mode: mode ? mode.value : '',
        hasIdentList: !!document.getElementById('identList'),
        identRows: document.querySelectorAll('#identList .auditrow').length,
        hasPin: !!document.getElementById('pinHost')
      };
    })()
  };
});

/* --- the fingerprint report page --- */
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push('report page: ' + e.message));
await page.goto('chrome-extension://' + id + '/test/fingerprint.html');
await page.waitForTimeout(3000);
const report = await page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('#out tbody tr'));
  const cell = (label, col) => {
    const r = rows.find((x) => (x.children[0] || {}).textContent === label);
    return r ? r.children[col].textContent : '(missing)';
  };
  const summary = rows[rows.length - 1];
  return {
    rows: rows.length,
    summary: summary ? summary.textContent : '',
    mediaDevicesReal: cell('mediaDevices', 1),
    mediaDevicesSpoofed: cell('mediaDevices', 2),
    posture: cell('posture', 2),
    appearance: cell('appearance', 2),
    permissions: cell('permissionStates', 2),
    paired: cell('pairedDevices', 2)
  };
});

await ctx.close();

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail: String(detail ?? '') });

check('options page renders every toggle', ui.total >= 28, ui.total + ' toggles');
check('device-identity toggles present', NEW_FLAGS.every((f) => ui.names.includes(f)),
  NEW_FLAGS.filter((f) => ui.names.includes(f)).join(', ') || 'none');
check('no page errors', errors.length === 0, errors.join(' | '));
check('report page renders', report.rows > 20, report.rows + ' rows');
check('engine applies to the report page', /signals differ/.test(report.summary), report.summary);
check('camera list neutralised',
  /audioinput/.test(report.mediaDevicesSpoofed) && !/audioinput/.test(report.mediaDevicesReal),
  report.mediaDevicesReal + ' -> ' + report.mediaDevicesSpoofed);
check('posture reported', report.posture !== '(missing)', report.posture);
check('permission states reported', /prompt/.test(report.permissions), report.permissions);
check('security posture rendered', ui.posture.count >= 2, JSON.stringify(ui.posture));
check('posture names the IP exposure', /real IP/i.test(ui.posture.all), ui.posture.all);
check('audit log rendered', ui.audit.count >= 1, JSON.stringify(ui.audit));
check('no policy banner when unmanaged', ui.managedBanner === 'none' || ui.managedBanner === '', ui.managedBanner);
check('identity rotation panel rendered', ui.rotation.hasMode && ui.rotation.hasIdentList && ui.rotation.hasPin, JSON.stringify(ui.rotation));
check('rotation defaults to off', ui.rotation.mode === 'off', ui.rotation.mode);

let failed = 0;
for (const c of checks) {
  if (!c.ok) failed++;
  console.log((c.ok ? 'PASS' : 'FAIL') + '  ' + c.name + (c.ok ? '' : '  -> ' + c.detail));
}
console.log('\n' + (checks.length - failed) + '/' + checks.length + ' checks passed');
if (failed) process.exit(1);

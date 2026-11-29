#!/usr/bin/env node
/**
 * Veil — end-to-end verification.
 *
 * Loads the built extension into a real Chromium, lets the service worker
 * boot, opens a local page and checks BOTH layers:
 *   - the JavaScript view  (navigator.userAgent, screen, timezone ...)
 *   - the wire view        (User-Agent / Sec-CH-UA request headers the
 *                          server actually received)
 *
 *   node scripts/verify-extension.mjs
 */
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const extPath = join(root, 'dist', 'chrome');

/* --- local server: / shows a page, /headers echoes what it received --- */
const server = createServer((req, res) => {
  if (req.url.startsWith('/headers')) {
    const body = Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\n');
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(body);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end('<!doctype html><title>veil test</title><body>hello</body>');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

/* --- launch chromium with the extension --- */
const userDataDir = mkdtempSync(join(tmpdir(), 'veil-'));
const context = await chromium.launchPersistentContext(userDataDir, {
  channel: 'chromium',
  headless: true,
  args: [
    `--disable-extensions-except=${extPath}`,
    `--load-extension=${extPath}`
  ]
});

const errors = [];
let worker = context.serviceWorkers()[0];
if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 20000 });
const extensionId = new URL(worker.url()).host;

worker.on('console', (m) => { if (m.type() === 'error') errors.push('sw: ' + m.text()); });

const page = await context.newPage();
page.on('pageerror', (e) => errors.push('page: ' + e.message));
await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
await page.waitForTimeout(900);

/* --- the JavaScript view --- */
const jsView = await page.evaluate(() => ({
  ua: navigator.userAgent,
  platform: navigator.platform,
  vendor: navigator.vendor,
  screen: `${screen.width}x${screen.height}`,
  dpr: window.devicePixelRatio,
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  offset: new Date().getTimezoneOffset(),
  cores: navigator.hardwareConcurrency,
  engine: window[Symbol.for('veil.engine')] ? window[Symbol.for('veil.engine')].getState() : null
}));

/* --- the wire view: fetch from inside the page so DNR rewrites the request --- */
const seen = await page.evaluate(async () => {
  const r = await fetch('/headers');
  return await r.text();
});

/* --- reactive path: change the profile while the tab is open --- */
const macProfile = {
  id: 'mac-chrome', name: 'macOS · Chrome', browser: 'chrome', os: 'macos', mobile: false, model: '',
  ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  appVersion: '5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  platform: 'MacIntel', vendor: 'Google Inc.', vendorSub: '', product: 'Gecko', productSub: '20030107',
  arch: 'x86', bitness: '64', fullVersion: '131.0.6778.86',
  uaData: {
    brands: [{ brand: 'Chromium', version: '131' }, { brand: 'Google Chrome', version: '131' }, { brand: 'Not_A Brand', version: '24' }],
    fullVersionList: [{ brand: 'Chromium', version: '131.0.6778.86' }, { brand: 'Google Chrome', version: '131.0.6778.86' }, { brand: 'Not_A Brand', version: '24' }],
    mobile: false, platform: 'macOS', platformVersion: '15.0.0', architecture: 'x86', bitness: '64', model: '', wow64: false
  },
  hardwareConcurrency: 10, deviceMemory: 8, maxTouchPoints: 0,
  screen: { width: 1512, height: 982, availWidth: 1512, availHeight: 982, availTop: 0, availLeft: 0, colorDepth: 24, pixelDepth: 24, devicePixelRatio: 2 },
  window: { outerWidth: 1512, outerHeight: 982, screenX: 0, screenY: 0 },
  languages: ['en-US', 'en'], language: 'en-US', timezone: 'America/Los_Angeles',
  geolocation: { enabled: false, latitude: 0, longitude: 0, accuracy: 50 },
  webRTC: { enabled: true, publicIp: '203.0.113.45', blockLocal: true },
  canvas: { enabled: true, strength: 1 },
  webgl: { enabled: true, vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)', version: 'WebGL 1.0 (OpenGL ES 2.0 Chromium)', shadingLanguage: 'WebGL GLSL ES 1.0 (OpenGL ES GLSL ES 1.0 Chromium)', maxTextureSize: 16384, extensions: [] },
  audio: { enabled: true, strength: 0.0001 },
  fonts: { enabled: true, allowed: ['Arial', 'Times New Roman'] },
  battery: { enabled: false, level: 0.9, charging: false },
  connection: { enabled: false, rtt: 75, downlink: 10, effectiveType: '4g', type: 'wifi', saveData: false },
  devices: { enabled: false, list: [] }, speech: { enabled: false, voices: [] },
  storage: { enabled: false, quota: 29991273664, usage: 131047424 },
  seed: 4242,
  flags: {
    spoofUA: true, spoofUAData: true, spoofScreen: true, spoofCanvas: true, spoofWebGL: true,
    spoofAudio: true, spoofTimezone: true, spoofGeo: true, spoofWebRTC: true, spoofFonts: true,
    spoofHardware: true, spoofConnection: false, spoofBattery: false, spoofDevices: false,
    spoofSpeech: false, spoofStorage: false, spoofTiming: false, hideChrome: true,
    hidePlugins: false, hideAutomation: true
  },
  proxy: { enabled: false, scheme: 'socks5', host: '127.0.0.1', port: 9050, bypassList: '<local>' }
};

await worker.evaluate(async (p) => {
  await chrome.storage.local.set({ veilProfile: p });
}, macProfile);
await page.waitForTimeout(1200);

const afterSwitch = await page.evaluate(() => ({
  ua: navigator.userAgent,
  platform: navigator.platform,
  screen: `${screen.width}x${screen.height}`,
  dpr: window.devicePixelRatio,
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  cores: navigator.hardwareConcurrency
}));
const seenAfter = await page.evaluate(async () => (await fetch('/headers')).text());

/* --- reactive path: disable -> page must fall back to the real device --- */
await worker.evaluate(async () => { await chrome.storage.local.set({ veilEnabled: false }); });
await page.waitForTimeout(1200);
const afterDisable = await page.evaluate(() => ({
  ua: navigator.userAgent,
  platform: navigator.platform,
  screen: `${screen.width}x${screen.height}`,
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone
}));

await context.close();
server.close();

/* --- assertions --- */
const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail: String(detail ?? '') });
const line = (name) => {
  const found = seen.split('\n').find((x) => x.split(':')[0].trim().toLowerCase() === name.toLowerCase());
  return found ? found.slice(found.indexOf(':') + 1).trim() : '(absent)';
};

const presetUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

check('extension loaded (service worker)', !!extensionId, extensionId);
check('no runtime errors', errors.length === 0, errors.join(' | '));
check('engine applied in page', !!(jsView.engine && jsView.engine.enabled), JSON.stringify(jsView.engine));
check('navigator.userAgent spoofed', jsView.ua === presetUA, jsView.ua);
check('navigator.platform spoofed', jsView.platform === 'Win32', jsView.platform);
check('navigator.vendor spoofed', jsView.vendor === 'Google Inc.', jsView.vendor);
check('screen spoofed', jsView.screen === '1920x1080', jsView.screen);
check('timezone spoofed', jsView.tz === 'America/New_York', jsView.tz);
check('getTimezoneOffset spoofed', jsView.offset === 300, jsView.offset);
check('cores spoofed', jsView.cores === 8, jsView.cores);
check('HTTP User-Agent rewritten', line('user-agent').includes('Chrome/131.0.0.0'), line('user-agent'));
check('HTTP Sec-CH-UA rewritten', /Google Chrome/.test(line('sec-ch-ua')), line('sec-ch-ua'));
check('HTTP Sec-CH-UA-Mobile present', line('sec-ch-ua-mobile') !== '(absent)', line('sec-ch-ua-mobile'));
check('HTTP Sec-CH-UA-Platform rewritten', /Windows/.test(line('sec-ch-ua-platform')), line('sec-ch-ua-platform'));
check('Accept-Language untouched (browser restriction)', line('accept-language') !== '(absent)', line('accept-language'));

/* --- reactive path --- */
check('profile switch reaches the open tab (UA)', afterSwitch.ua === macProfile.ua, afterSwitch.ua);
check('profile switch reaches the open tab (platform)', afterSwitch.platform === 'MacIntel', afterSwitch.platform);
check('profile switch reaches the open tab (screen)', afterSwitch.screen === '1512x982', afterSwitch.screen);
check('profile switch reaches the open tab (dpr)', afterSwitch.dpr === 2, String(afterSwitch.dpr));
check('profile switch reaches the open tab (timezone)', afterSwitch.tz === 'America/Los_Angeles', afterSwitch.tz);
check('profile switch reaches the wire (UA header)',
  seenAfter.split('\n').some((l) => l.toLowerCase().startsWith('user-agent') && l.includes('Macintosh')),
  seenAfter.split('\n').find((l) => l.toLowerCase().startsWith('user-agent')) || 'not seen');
check('profile switch reaches the wire (Sec-CH-UA-Platform)',
  seenAfter.split('\n').some((l) => l.toLowerCase().startsWith('sec-ch-ua-platform') && l.includes('macOS')),
  seenAfter.split('\n').find((l) => l.toLowerCase().startsWith('sec-ch-ua-platform')) || 'not seen');

check('disable reverts to the real UA', afterDisable.ua.includes('HeadlessChrome'), afterDisable.ua);
check('disable reverts to the real platform', afterDisable.platform === 'Linux x86_64', afterDisable.platform);
check('disable reverts to the real timezone', afterDisable.tz === 'UTC', afterDisable.tz);

let failed = 0;
for (const c of checks) {
  if (!c.ok) failed++;
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  -> ' + c.detail}`);
}
console.log(`\n--- headers the server actually received ---`);
console.log(seen);
console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
if (failed) process.exit(1);

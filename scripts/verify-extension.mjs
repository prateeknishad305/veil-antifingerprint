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
  res.writeHead(200, {
    'Content-Type': 'text/html',
    // a site advertising HTTP/3: the extension has to strip this
    'Alt-Svc': 'h3=":443"; ma=3600',
    // and asking for more client hints, plus error reporting to a third party
    'Accept-CH': 'Sec-CH-UA-Arch, Sec-CH-UA-Model',
    'NEL': '{"report_to":"example.com"}',
    'Report-To': '{"group":"example.com"}'
  });
  res.end('<!doctype html><title>veil test</title><body>hello</body>');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

/* --- a real HTTP proxy: proves traffic actually leaves through it --- */
let proxyHits = 0;
const proxy = createServer((req, res) => {
  proxyHits++;
  let target;
  try { target = new URL(req.url); } catch (e) { res.writeHead(400); res.end('bad proxy request'); return; }
  const upstream = createServer; // placeholder to keep lint quiet
  const { request } = require('node:http');
  const forwarded = request({
    host: target.hostname,
    port: target.port || 80,
    path: target.pathname + target.search,
    method: req.method,
    headers: Object.assign({}, req.headers, { host: target.host })
  }, (r) => {
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
  });
  forwarded.on('error', () => { res.writeHead(502); res.end('proxy upstream error'); });
  req.pipe(forwarded);
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
const proxyPort = proxy.address().port;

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

worker.on('console', (m) => {
  const text = m.text();
  if (m.type() === 'error') errors.push('sw: ' + text);
  if (/\[Veil\]/.test(text)) console.log('[sw]', text.slice(0, 200));
});

const page = await context.newPage();
page.on('pageerror', (e) => errors.push('page: ' + e.message));
await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
await page.waitForTimeout(900);

/* --- the profile the extension started with (the default preset) --- */
const defaultProfile = await worker.evaluate(async () => (await chrome.storage.local.get(['veilProfile'])).veilProfile);

/* --- the JavaScript view --- */
const jsView = await page.evaluate(async () => ({
  ua: navigator.userAgent,
  platform: navigator.platform,
  vendor: navigator.vendor,
  screen: `${screen.width}x${screen.height}`,
  dpr: window.devicePixelRatio,
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  offset: new Date().getTimezoneOffset(),
  cores: navigator.hardwareConcurrency,
  appearance: {
    light: window.matchMedia('(prefers-color-scheme: light)').matches,
    dark: window.matchMedia('(prefers-color-scheme: dark)').matches
  },
  cameraPermission: await navigator.permissions.query({ name: 'camera' }).then((p) => p.state).catch(() => 'ERR'),
  mediaDevices: await navigator.mediaDevices.enumerateDevices().then((l) => l.length).catch(() => -1),
  posture: 'devicePosture' in navigator ? navigator.devicePosture.type : 'absent',
  usbDevices: await (navigator.usb ? navigator.usb.getDevices() : Promise.resolve([])).then((l) => l.length).catch(() => -1)
}));

/* --- what the worker knows: engine ack, audit trail, exposure report --- */
const workerState = await worker.evaluate(async () => {
  const items = await chrome.storage.local.get(['veilStatus', 'veilAudit']);
  const dnsPrefetch = await new Promise((resolve) => {
    try {
      chrome.privacy.network.networkPredictionEnabled.get({}, (v) => resolve(v));
    } catch (e) { resolve('unsupported'); }
  });
  return { status: items.veilStatus || null, audit: items.veilAudit || [], dnsPrefetch };
});

// The Alt-Svc header must not reach the page.
const altSvc = await page.evaluate(async () => {
  const r = await fetch('/');
  return r.headers.get('alt-svc');
});

// ... and neither must the hint requests or the error reporting headers.
const stripped = await page.evaluate(async () => {
  const r = await fetch('/');
  return {
    acceptCh: r.headers.get('accept-ch'),
    nel: r.headers.get('nel'),
    reportTo: r.headers.get('report-to')
  };
});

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

/* --- proxy phase: the request must leave through the proxy --- */
proxyHits = 0;
await worker.evaluate(async (port) => {
  const items = await chrome.storage.local.get(['veilProfile']);
  const p = items.veilProfile;
  // empty bypass list: '<local>' would bypass test.localhost by design
  p.proxy = { enabled: true, scheme: 'http', host: '127.0.0.1', port, bypassList: '' };
  await chrome.storage.local.set({ veilProfile: p });
}, proxyPort);
await page.waitForTimeout(1500);
const proxyState = await worker.evaluate(async () => {
  const items = await chrome.storage.local.get(['veilProfile']);
  const raw = await new Promise((r) => chrome.proxy.settings.get({ incognito: false }, r));
  const cfg = (raw && raw.value) ? raw.value : (raw || {});
  const rules = (cfg && cfg.rules) || {};
  const sp = rules.singleProxy || {};
  return {
    profile: items.veilProfile.proxy,
    mode: cfg && cfg.mode,
    scheme: sp.scheme, host: sp.host, port: sp.port,
    bypass: rules.bypassList,
    lastError: (await chrome.storage.local.get('x')) && null
  };
});
// Chromium never proxies loopback destinations, so the proof has to use a
// real off-box host: the request must arrive at our proxy, not directly.
await page.goto('http://example.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});
await page.waitForTimeout(800);
const proxiedSeen = await page.evaluate(async () => {
  try { return await (await fetch('/headers')).text(); } catch (e) { return 'no-local-fetch'; }
});
const hitsAfterProxy = proxyHits;

/* --- hard WebRTC block --- */
await worker.evaluate(async () => {
  const items = await chrome.storage.local.get(['veilProfile']);
  const p = items.veilProfile;
  p.proxy = { enabled: false, scheme: 'http', host: '', port: 0, bypassList: '<local>' };
  p.flags = Object.assign({}, p.flags, { blockWebRTC: true, normalizeTiming: true });
  await chrome.storage.local.set({ veilProfile: p });
});
await page.waitForTimeout(1200);
const rtcState = await page.evaluate(() => ({
  hasPeerConnection: typeof window.RTCPeerConnection !== 'undefined',
  now1: performance.now(),
  now2: performance.now()
}));

/* --- reactive path: disable -> page must fall back to the real device --- */
await worker.evaluate(async () => {
  const items = await chrome.storage.local.get(['veilProfile']);
  const p = items.veilProfile;
  p.proxy = { enabled: false, scheme: 'http', host: '', port: 0, bypassList: '<local>' };
  p.flags = Object.assign({}, p.flags, { blockWebRTC: false, normalizeTiming: false });
  await chrome.storage.local.set({ veilProfile: p, veilEnabled: false });
});
await page.waitForTimeout(1200);
const afterDisable = await page.evaluate(() => ({
  ua: navigator.userAgent,
  platform: navigator.platform,
  screen: `${screen.width}x${screen.height}`,
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone
}));

/* --- identity rotation: a tab can wear another identity --- */
await worker.evaluate(async (payload) => {
  await chrome.storage.local.set({
    veilEnabled: true,
    veilProfile: payload.main,
    veilIdentities: [payload.identity],
    veilRotation: { mode: 'perTab', intervalMinutes: 30, pinned: [] }
  });
}, { identity: macProfile, main: defaultProfile });
await page.waitForTimeout(700);

const tab2 = await context.newPage();
await tab2.goto(`http://127.0.0.1:${port}/`);
await tab2.waitForTimeout(1500);
const rotatedUa = await tab2.evaluate(() => navigator.userAgent);
const rotatedWire = await tab2.evaluate(async () => (await fetch('/headers')).text());

/* --- a pinned site always keeps the main identity --- */
await worker.evaluate(async () => {
  await chrome.storage.local.set({
    veilRotation: { mode: 'perTab', intervalMinutes: 30, pinned: ['127.0.0.1'] }
  });
});
await page.waitForTimeout(700);
const tab3 = await context.newPage();
await tab3.goto(`http://127.0.0.1:${port}/`);
await tab3.waitForTimeout(1500);
const pinnedUa = await tab3.evaluate(() => navigator.userAgent);

await worker.evaluate(async () => {
  await chrome.storage.local.set({
    veilIdentities: [],
    veilRotation: { mode: 'off', intervalMinutes: 30, pinned: [] }
  });
});
await tab2.close();
await tab3.close();

await context.close();
server.close();
proxy.close();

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
check('engine reported in from the page', !!(workerState.status && workerState.status.appliedTabs > 0), JSON.stringify(workerState.status && workerState.status.appliedTabs));
check('Alt-Svc stripped (no HTTP/3 upgrade)', altSvc === null, String(altSvc));
check('client-hint requests stripped', stripped.acceptCh === null && stripped.nel === null && stripped.reportTo === null, JSON.stringify(stripped));
check('audit trail records activity', workerState.audit.length > 0, JSON.stringify(workerState.audit.slice(-2)));
check('exposure report: engine matches the real one', !!(workerState.status && workerState.status.exposure && workerState.status.exposure.engineMismatch === false), JSON.stringify(workerState.status && workerState.status.exposure));
check('exposure report names the IP leak', !!(workerState.status && workerState.status.exposure.notes.some((n) => /real IP/i.test(n))), JSON.stringify(workerState.status && workerState.status.exposure.notes));
check('DNS prefetch disabled', workerState.dnsPrefetch === false || (workerState.dnsPrefetch && workerState.dnsPrefetch.value === false), JSON.stringify(workerState.dnsPrefetch));
check('rotated tab wears another identity', rotatedUa === macProfile.ua, rotatedUa);
check('rotated identity reaches the wire', rotatedWire.includes('Macintosh'), rotatedWire.split('\n').find((l) => l.toLowerCase().startsWith('user-agent')) || 'not seen');
check('pinned site keeps the main identity', pinnedUa === presetUA, pinnedUa);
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
check('HTTP Sec-CH-UA-Form-Factors rewritten', /Desktop/i.test(line('sec-ch-ua-form-factors')), line('sec-ch-ua-form-factors'));
check('HTTP Sec-CH-Prefers-Color-Scheme rewritten', /light/i.test(line('sec-ch-prefers-color-scheme')), line('sec-ch-prefers-color-scheme'));
check('HTTP Sec-CH-Prefers-Reduced-Motion rewritten', /no-preference/i.test(line('sec-ch-prefers-reduced-motion')), line('sec-ch-prefers-reduced-motion'));
check('Ads Topic header stripped', line('topic') === '(absent)', line('topic'));
check('privacy toggles not leaked', line('dnt') === '(absent)' && line('sec-gpc') === '(absent)', line('dnt') + ' / ' + line('sec-gpc'));
check('appearance consistent in the page', jsView.appearance.light === true && jsView.appearance.dark === false, JSON.stringify(jsView.appearance));
check('camera permission reported as prompt', jsView.cameraPermission === 'prompt', jsView.cameraPermission);
check('media device list neutralised', jsView.mediaDevices === 2, String(jsView.mediaDevices));
check('paired device list empty', jsView.usbDevices === 0, String(jsView.usbDevices));
check('posture flat on a desktop profile', jsView.posture === 'continuous', jsView.posture);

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

check('proxy mode is fixed_servers', proxyState.mode === 'fixed_servers', JSON.stringify(proxyState));
check('proxy scheme/host/port applied', proxyState.scheme === 'http' && proxyState.host === '127.0.0.1' && proxyState.port === proxyPort,
  `${proxyState.scheme}://${proxyState.host}:${proxyState.port}`);
check('bypassList is an array (Chrome requirement)',
  proxyState.bypass === undefined || Array.isArray(proxyState.bypass), JSON.stringify(proxyState.bypass));
check('proxy actually applied (not system mode)', proxyState.mode !== 'system', proxyState.mode);
check('traffic actually went through the proxy', hitsAfterProxy > 0, `${hitsAfterProxy} proxy hits`);
check('proxied page still works', proxiedSeen !== 'no-local-fetch', proxiedSeen.slice(0, 60));
check('WebRTC hard-blocked', rtcState.hasPeerConnection === false, 'RTCPeerConnection still present');
check('performance.now quantised', Math.abs((rtcState.now1 * 10) % 1) < 1e-9 || String(rtcState.now1).split('.')[1].length <= 1,
  `${rtcState.now1} / ${rtcState.now2}`);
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

#!/usr/bin/env node
/**
 * Veil — engine verification harness.
 *
 * Loads the MAIN-world engine in a real Chromium, applies a profile and
 * asserts that the spoofed signals actually change (and stay consistent).
 *
 *   node scripts/verify-engine.mjs
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// playwright may live in a global node_modules dir (NODE_PATH), which ESM
// resolution ignores — createRequire honours it.
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const engineSrc = readFileSync(join(root, 'src/content/spoof.js'), 'utf8');
const { PRESETS, syncProfile, emptyProfile } = await import(join(root, 'src/lib/profiles.js'));

const profile = syncProfile(emptyProfile({
  id: 'verify', name: 'Verify',
  browser: 'chrome', os: 'windows',
  screen: { width: 1280, height: 800, availWidth: 1280, availHeight: 760, devicePixelRatio: 1.5 },
  window: { outerWidth: 1280, outerHeight: 760 },
  hardwareConcurrency: 4, deviceMemory: 2,
  language: 'de-DE', languages: ['de-DE', 'de', 'en'],
  timezone: 'Europe/Berlin',
  geolocation: { enabled: true, latitude: 52.52, longitude: 13.405, accuracy: 25 },
  webRTC: { enabled: true, publicIp: '198.51.100.7', blockLocal: true }
}));

const browser = await chromium.launch();
const page = await browser.newPage();

await page.goto('about:blank');

const before = await page.evaluate(() => ({
  ua: navigator.userAgent,
  platform: navigator.platform,
  vendor: navigator.vendor,
  cores: navigator.hardwareConcurrency,
  memory: navigator.deviceMemory,
  screen: `${screen.width}x${screen.height}`,
  dpr: window.devicePixelRatio,
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  offset: new Date().getTimezoneOffset(),
  locale: Intl.NumberFormat().resolvedOptions().locale,
  canvas: (() => {
    const c = document.createElement('canvas'); c.width = 200; c.height = 50;
    const x = c.getContext('2d'); x.fillStyle = '#f60'; x.fillRect(10, 10, 60, 30);
    x.fillStyle = '#069'; x.font = '14px Arial'; x.fillText('abc', 20, 40);
    return c.toDataURL();
  })(),
  webgl: (() => {
    try {
      const gl = document.createElement('canvas').getContext('webgl');
      const d = gl.getExtension('WEBGL_debug_renderer_info');
      return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    } catch (e) { return 'n/a'; }
  })(),
  fontProbe: document.fonts.check('12px "Arial"')
}));

await page.addScriptTag({ content: engineSrc });
await page.evaluate((cfg) => {
  window[Symbol.for('veil.engine')].setConfig(JSON.stringify(cfg));
}, { enabled: true, profile, generation: 1 });

const after = await page.evaluate(async () => {
  const c = document.createElement('canvas'); c.width = 200; c.height = 50;
  const x = c.getContext('2d'); x.fillStyle = '#f60'; x.fillRect(10, 10, 60, 30);
  x.fillStyle = '#069'; x.font = '14px Arial'; x.fillText('abc', 20, 40);

  const geo = await new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }),
      (e) => resolve({ error: e.message })
    );
  });

  let rtc = [];
  try {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    pc.createDataChannel('x');
    pc.onicecandidate = (e) => { if (e.candidate) rtc.push(e.candidate.candidate); };
    pc.createOffer().then(o => pc.setLocalDescription(o));
    await new Promise(r => setTimeout(r, 2500));
  } catch (e) { rtc.push('ERR ' + e.message); }

  return {
    ua: navigator.userAgent,
    appVersion: navigator.appVersion,
    platform: navigator.platform,
    vendor: navigator.vendor,
    cores: navigator.hardwareConcurrency,
    memory: navigator.deviceMemory,
    touch: navigator.maxTouchPoints,
    screen: `${screen.width}x${screen.height}`,
    dpr: window.devicePixelRatio,
    outer: `${outerWidth}x${outerHeight}`,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    offset: new Date().getTimezoneOffset(),
    locale: Intl.NumberFormat().resolvedOptions().locale,
    languages: Array.from(navigator.languages),
    userAgentData: navigator.userAgentData
      ? navigator.userAgentData.brands.map(b => `${b.brand}/${b.version}`).join(' ')
      : 'n/a',
    canvas: c.toDataURL(),
    webgl: (() => {
      try {
        const gl = document.createElement('canvas').getContext('webgl');
        const d = gl.getExtension('WEBGL_debug_renderer_info');
        return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      } catch (e) { return 'n/a'; }
    })(),
    geo,
    rtc,
    fontProbe: document.fonts.check('12px "Arial"'),
    fontProbeFake: document.fonts.check('12px "TotallyFakeFont"')
  };
});

await browser.close();

// Independent expectation for the Berlin offset (DST aware), computed here
// rather than hard-coded, so the check stays correct in any month.
function expectedOffset(timeZone, date = new Date()) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  const parts = dtf.formatToParts(date);
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const asUTC = Date.UTC(+map.year, +map.month - 1, +map.day, (+map.hour) % 24, +map.minute, +map.second);
  return Math.round((date.getTime() - asUTC) / 60000);
}

const berlinOffset = expectedOffset('Europe/Berlin');

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

check('userAgent spoofed', after.ua !== before.ua && after.ua === profile.ua, after.ua);
check('appVersion matches UA', after.appVersion === profile.appVersion, after.appVersion);
check('platform spoofed', after.platform === 'Win32' && before.platform !== 'Win32', after.platform);
check('vendor spoofed', after.vendor === 'Google Inc.', after.vendor);
check('cores spoofed', after.cores === 4, String(after.cores));
check('deviceMemory spoofed', after.memory === 2, String(after.memory));
check('screen spoofed', after.screen === '1280x800' && before.screen !== '1280x800', after.screen);
check('devicePixelRatio spoofed', after.dpr === 1.5, String(after.dpr));
check('window geometry spoofed', after.outer === '1280x760', after.outer);
check('timezone spoofed', after.tz === 'Europe/Berlin' && before.tz !== 'Europe/Berlin', after.tz);
check('getTimezoneOffset consistent', after.offset === berlinOffset, `${after.offset} (expected ${berlinOffset})`);
check('locale spoofed', after.locale === 'de-DE', after.locale);
check('languages spoofed', after.languages.join(',') === 'de-DE,de,en', after.languages.join(','));
check('UA-CH brands consistent', after.userAgentData.includes('Google Chrome/131'), after.userAgentData);
check('canvas noisy', after.canvas !== before.canvas, 'hash differs');
check('webgl renderer spoofed', after.webgl !== before.webgl && after.webgl.includes('ANGLE'), String(after.webgl).slice(0, 70));
check('geolocation spoofed', after.geo.lat === 52.52 && after.geo.lon === 13.405, JSON.stringify(after.geo));
check('fonts allow-list', after.fontProbe === true && after.fontProbeFake === false, `arial=${after.fontProbe} fake=${after.fontProbeFake}`);
check('webrtc candidates rewritten', after.rtc.length === 0 || after.rtc.every(c => !/192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\./.test(c)), after.rtc.slice(0, 2).join(' | ') || 'no candidates');

let failed = 0;
for (const c of checks) {
  if (!c.ok) failed++;
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  -> ' + c.detail}`);
}
console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
if (failed) process.exit(1);

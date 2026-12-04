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

const androidProfile = syncProfile(emptyProfile({
  id: 'verify-android', name: 'Verify Android',
  browser: 'chrome', os: 'android', model: 'Pixel 9', mobile: true,
  screen: { width: 412, height: 915, availWidth: 412, availHeight: 915, devicePixelRatio: 2.625 },
  window: { outerWidth: 412, outerHeight: 915 },
  hardwareConcurrency: 8, deviceMemory: 8,
  language: 'en-US', languages: ['en-US', 'en'],
  timezone: 'America/Los_Angeles'
}));

const browser = await chromium.launch();
const page = await browser.newPage();

// A secure origin, so the hardware APIs (USB / HID / Bluetooth /
// Serial) are actually exposed and can be checked.
await page.route('https://veil.test/**', (route) => route.fulfill({
  status: 200,
  contentType: 'text/html',
  body: '<!doctype html><html><head><title>veil</title></head><body></body></html>'
}));
await page.goto('https://veil.test/');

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
  fontProbe: document.fonts.check('12px "Arial"'),
  usbNativeRef: (() => {
    // keep the original function so the test can prove it was replaced
    if (navigator.usb) window.__nativeRefUsb = navigator.usb.getDevices;
    return !!navigator.usb;
  })()
}));

// The engine negotiates a random channel with the bridge; the harness
// plays the bridge's part.
const CHANNEL = 'veiltestchannel0123456789ab';
await page.evaluate((ch) => {
  document.documentElement.setAttribute('data-vc', ch);
}, CHANNEL);

await page.addScriptTag({ content: engineSrc });
await page.evaluate((cfg) => {
  window['v' + cfg.channel].setConfig(JSON.stringify(cfg.config));
}, { channel: CHANNEL, config: { enabled: true, profile, generation: 1 } });

const after = await page.evaluate(async (ch) => {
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
    fontProbeFake: document.fonts.check('12px "TotallyFakeFont"'),
    appearance: {
      dark: window.matchMedia('(prefers-color-scheme: dark)').matches,
      light: window.matchMedia('(prefers-color-scheme: light)').matches,
      noPref: window.matchMedia('(prefers-color-scheme: no-preference)').matches,
      reduceMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      featureOnly: window.matchMedia('(prefers-reduced-motion)').matches,
      width: window.matchMedia('(min-width: 100px)').matches,
      compound: window.matchMedia('(prefers-color-scheme: dark) and (min-width: 100px)').matches,
      media: window.matchMedia('(prefers-color-scheme: dark)').media
    },
    permissions: await (async () => {
      const out = {};
      for (const n of ['camera', 'microphone', 'notifications', 'geolocation', 'midi']) {
        try { out[n] = (await navigator.permissions.query({ name: n })).state; }
        catch (e) { out[n] = 'ERR'; }
      }
      return out;
    })(),
    posture: {
      present: 'devicePosture' in navigator,
      type: navigator.devicePosture ? navigator.devicePosture.type : null
    },
    orientation: {
      type: screen.orientation ? screen.orientation.type : null,
      angle: screen.orientation ? screen.orientation.angle : null
    },
    mediaDevices: await (async () => {
      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        return list.map(d => ({
          kind: d.kind, label: d.label,
          idLen: (d.deviceId || '').length, groupLen: (d.groupId || '').length
        }));
      } catch (e) { return [{ kind: 'ERR' }]; }
    })(),
    paired: await (async () => {
      const out = {};
      const probe = async (name, fn) => {
        try {
          const r = await fn();
          if (r === undefined || r === null) { out[name] = 'absent'; return; }
          out[name] = Array.isArray(r) ? r.length : 'n/a';
        } catch (e) { out[name] = 'rejected'; }
      };
      await probe('usb', () => (navigator.usb ? navigator.usb.getDevices() : undefined));
      await probe('hid', () => (navigator.hid ? navigator.hid.getDevices() : undefined));
      await probe('bluetooth', () => (navigator.bluetooth ? navigator.bluetooth.getDevices() : undefined));
      await probe('serial', () => (navigator.serial ? navigator.serial.getPorts() : undefined));
      out.usbWrapped = !!(navigator.usb && String(navigator.usb.getDevices).includes('[native code]'));
      out.usbRequestRejected = await (async () => {
        if (!navigator.usb || !navigator.usb.requestDevice) return 'absent';
        try { await navigator.usb.requestDevice({ filters: [] }); return 'resolved'; }
        catch (e) { return 'rejected'; }
      })();
      return out;
    })(),
    authenticator: await (async () => {
      try {
        if (!window.PublicKeyCredential) return 'absent';
        return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
      } catch (e) { return 'ERR ' + e.message; }
    })(),
    pointer: {
      coarse: window.matchMedia('(pointer: coarse)').matches,
      fine: window.matchMedia('(pointer: fine)').matches,
      anyCoarse: window.matchMedia('(any-pointer: coarse)').matches,
      hover: window.matchMedia('(hover: hover)').matches,
      none: window.matchMedia('(hover: none)').matches,
      unrelated: window.matchMedia('(pointer-events: none)').matches
    },
    intl: {
      calendar: Intl.DateTimeFormat().resolvedOptions().calendar,
      numbering: Intl.NumberFormat().resolvedOptions().numberingSystem,
      locale: Intl.DateTimeFormat().resolvedOptions().locale
    },
    viewport: window.visualViewport
      ? { scale: window.visualViewport.scale, offsetLeft: window.visualViewport.offsetLeft }
      : null,
    notification: window.Notification ? Notification.permission : 'absent',
    gamepads: navigator.getGamepads ? navigator.getGamepads().length : 'absent',
    mediaCapabilities: await (async () => {
      try {
        if (!navigator.mediaCapabilities) return 'absent';
        const d = await navigator.mediaCapabilities.decodingInfo({ type: 'file', video: { width: 640, height: 480, bitrate: 1000, framerate: 30 } });
        return d;
      } catch (e) { return 'ERR ' + e.message; }
    })(),
    extended: screen.isExtended,
    stealth: {
      uaGetter: Object.getOwnPropertyDescriptor(Navigator.prototype, 'userAgent').get.toString(),
      uaGetterName: Object.getOwnPropertyDescriptor(Navigator.prototype, 'userAgent').get.name,
      fnToString: Function.prototype.toString.call(Function.prototype.toString),
      handleInNames: Object.getOwnPropertyNames(window).includes('v' + ch),
      handleInOwnKeys: Reflect.ownKeys(window).includes('v' + ch),
      veilGlobals: Object.getOwnPropertyNames(window).filter((n) => /veil/i.test(n)),
      channel: window['v' + ch] ? window['v' + ch].channel() : null,
      usbPatched: navigator.usb && window.__nativeRefUsb
        ? window.__nativeRefUsb !== navigator.usb.getDevices
        : null
    }
  };
}, CHANNEL);

// The same engine, now claiming a phone: the posture API has to appear
// and the orientation has to follow the device class.
await page.evaluate((cfg) => {
  window['v' + cfg.channel].setConfig(JSON.stringify(cfg.config));
}, { channel: CHANNEL, config: { enabled: true, profile: androidProfile, generation: 2 } });

const mobile = await page.evaluate(() => ({
  coarse: window.matchMedia('(pointer: coarse)').matches,
  noHover: window.matchMedia('(hover: none)').matches,
  posturePresent: 'devicePosture' in navigator,
  postureType: navigator.devicePosture ? navigator.devicePosture.type : null,
  orientationType: screen.orientation ? screen.orientation.type : null,
  orientationAngle: screen.orientation ? screen.orientation.angle : null,
  ua: navigator.userAgent
}));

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

check('appearance spoofed (light scheme)', after.appearance.light === true && after.appearance.dark === false && after.appearance.noPref === false, JSON.stringify(after.appearance));
check('appearance leaves other queries alone', after.appearance.width === true && after.appearance.compound === false, JSON.stringify(after.appearance));
check('reduced-motion constant', after.appearance.reduceMotion === false && after.appearance.featureOnly === false, JSON.stringify(after.appearance));
check('permission state clean', after.permissions.camera === 'prompt' && after.permissions.microphone === 'prompt' && after.permissions.notifications === 'prompt', JSON.stringify(after.permissions));
check('geolocation permission consistent', after.permissions.geolocation === 'granted', String(after.permissions.geolocation));
check('desktop profile stays flat', after.posture.type === 'continuous', 'present=' + after.posture.present + ' type=' + after.posture.type);
check('orientation follows profile', after.orientation.type === 'landscape-primary' && after.orientation.angle === 0, JSON.stringify(after.orientation));
check('media devices neutralised', after.mediaDevices.length === 2 && after.mediaDevices.every(d => d.label === '' && d.idLen === 32 && d.groupLen === 32), JSON.stringify(after.mediaDevices));
check('paired device lists empty', Object.entries(after.paired).filter(([k]) => ['usb', 'hid', 'bluetooth', 'serial'].includes(k)).every(([, v]) => v === 0 || v === 'absent'), JSON.stringify(after.paired));
check('paired device methods patched', after.stealth.usbPatched === true && after.paired.usbRequestRejected === 'rejected', JSON.stringify(after.stealth));
check('platform authenticator hidden', after.authenticator === false, String(after.authenticator));
check('phone profile exposes devicePosture', mobile.posturePresent === true && mobile.postureType === 'continuous', JSON.stringify(mobile));
check('phone profile is portrait', mobile.orientationType === 'portrait-primary' && mobile.orientationAngle === 0, JSON.stringify(mobile));
check('phone profile reports a coarse pointer', mobile.coarse === true && mobile.noHover === true, JSON.stringify(mobile));
check('patched getter looks native', after.stealth.uaGetter === 'function get userAgent() { [native code] }', after.stealth.uaGetter);
check('getter is named like a native one', after.stealth.uaGetterName === 'get userAgent', after.stealth.uaGetterName);
check('Function.prototype.toString looks native', after.stealth.fnToString === 'function toString() { [native code] }', after.stealth.fnToString);
check('engine handle hidden from enumeration', after.stealth.handleInNames === false && after.stealth.handleInOwnKeys === false, JSON.stringify(after.stealth));
check('no "veil" globals on the page', after.stealth.veilGlobals.length === 0, after.stealth.veilGlobals.join(', '));
check('configuration channel is the random one', after.stealth.channel === CHANNEL, String(after.stealth.channel));
check('pointer reports a mouse on a desktop profile', after.pointer.coarse === false && after.pointer.fine === true && after.pointer.anyCoarse === false, JSON.stringify(after.pointer));
check('hover reports a mouse on a desktop profile', after.pointer.hover === true && after.pointer.none === false, JSON.stringify(after.pointer));
check('unrelated media queries still pass through', after.pointer.unrelated === false, JSON.stringify(after.pointer));
check('calendar and numbering system constant', after.intl.calendar === 'gregory' && after.intl.numbering === 'latn', JSON.stringify(after.intl));
check('viewport zoom normalised', !after.viewport || after.viewport.scale === 1, JSON.stringify(after.viewport));
check('notification permission not granted', after.notification === 'default' || after.notification === 'absent', String(after.notification));
check('no gamepad', after.gamepads === 0 || after.gamepads === 'absent', String(after.gamepads));
check('media capabilities flattened', after.mediaCapabilities === 'absent' || after.mediaCapabilities.supported === true, JSON.stringify(after.mediaCapabilities));
check('single display', after.extended === false, String(after.extended));

let failed = 0;
for (const c of checks) {
  if (!c.ok) failed++;
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  -> ' + c.detail}`);
}
console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
if (failed) process.exit(1);

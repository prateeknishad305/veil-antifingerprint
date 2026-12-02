/**
 * Veil — device catalogue helpers.
 *
 * Parses the generated device data (55k+ real devices with real model
 * identifiers) and turns a chosen device into a complete, internally
 * consistent profile: user agent, client hints, screen metrics, GPU
 * family, fonts and hardware hints all follow from that one device.
 */
import { DEVICE_DATA, DEVICE_COUNT, DEVICE_KIND_COUNTS, GPU_FAMILIES } from './devices/index.js';
import { emptyProfile, syncProfile, hashString } from './profiles.js';

let index = null;

function parseDevices() {
  if (index) return index;
  const rows = DEVICE_DATA.split('\n');
  const devices = [];
  for (const row of rows) {
    if (!row) continue;
    const p = row.split('|');
    if (p.length < 8) continue;
    devices.push({
      brand: p[0],
      id: p[1],
      name: p[2],
      kind: p[3],
      os: p[4],
      width: Number(p[5]) || 1080,
      height: Number(p[6]) || 1920,
      dpr: Number(p[7]) || 2,
      gpu: p[8] || 'adreno',
      osVersion: p[9] || ''
    });
  }
  for (const d of devices) d.haystack = (d.brand + ' ' + d.name + ' ' + d.id).toLowerCase();
  index = devices;
  return index;
}

export function allDevices() {
  return parseDevices();
}

export function deviceCount() {
  return DEVICE_COUNT;
}

export function kindCounts() {
  return DEVICE_KIND_COUNTS;
}

export function brands() {
  const set = new Set();
  for (const d of parseDevices()) if (d.brand) set.add(d.brand);
  return Array.from(set).sort();
}

/**
 * Search the catalogue. Matches brand, marketing name and model id.
 * Results are ranked: exact id / prefix matches first, then brand, then name.
 */
export function searchDevices(query, opts = {}) {
  const devices = parseDevices();
  const q = String(query || '').trim().toLowerCase();
  const kind = opts.kind && opts.kind !== 'all' ? opts.kind : null;
  const brand = opts.brand && opts.brand !== 'all' ? opts.brand.toLowerCase() : null;
  const limit = opts.limit || 60;

  const pool = devices.filter((d) => {
    if (kind && d.kind !== kind) return false;
    if (brand && d.brand.toLowerCase() !== brand) return false;
    return true;
  });

  if (!q) return pool.slice(0, limit);

  const scored = [];
  for (const d of pool) {
    const id = d.id.toLowerCase();
    const name = d.name.toLowerCase();
    const br = d.brand.toLowerCase();
    let score = -1;
    if (id === q) score = 0;
    else if (id.startsWith(q)) score = 1;
    else if (name.startsWith(q)) score = 2;
    else if (br.startsWith(q)) score = 3;
    else if (name.includes(q)) score = 4;
    else if (id.includes(q)) score = 5;
    else if (d.haystack.includes(q)) score = 6;
    if (score >= 0) scored.push({ d, score });
  }
  scored.sort((a, b) => (a.score - b.score) || a.d.name.localeCompare(b.d.name));
  return scored.slice(0, limit).map((x) => x.d);
}

export function gpuFamily(key) {
  return GPU_FAMILIES[key] || GPU_FAMILIES.swiftshader;
}

/**
 * Turn a catalogue entry into a complete profile.
 * `base` keeps the user's locale / timezone / proxy settings.
 */
export function deviceToProfile(device, base) {
  const current = base || emptyProfile();
  const gpu = gpuFamily(device.gpu);
  const isAndroid = device.os === 'android';
  const isIOS = device.os === 'ios';
  const isPhone = device.kind === 'phone';
  const isTablet = device.kind === 'tablet';

  let os = 'windows';
  let browser = 'chrome';
  if (isAndroid) { os = 'android'; browser = 'chrome'; }
  else if (isIOS) { os = 'ios'; browser = 'safari'; }
  else if (device.kind === 'desktop') {
    os = device.brand === 'Apple' ? 'macos' : 'windows';
    browser = 'chrome';
  }

  const cores = isPhone ? 8 : isTablet ? 8 : (8 + (hashString(device.id) % 12));
  const memory = isPhone ? 8 : isTablet ? 8 : (8 + (hashString(device.id + 'm') % 8));

  const profile = emptyProfile({
    id: current.id,
    name: device.brand ? `${device.brand} ${device.name}` : device.name,
    browser,
    os,
    mobile: isPhone || isTablet,
    model: isAndroid ? device.id : (isIOS ? device.name : device.name),
    hardwareConcurrency: cores,
    deviceMemory: memory,
    maxTouchPoints: isPhone || isTablet ? 5 : 0,
    screen: {
      width: device.width,
      height: device.height,
      availWidth: device.width,
      availHeight: device.height,
      availTop: 0,
      availLeft: 0,
      colorDepth: 24,
      pixelDepth: 24,
      devicePixelRatio: device.dpr
    },
    window: {
      outerWidth: device.width,
      outerHeight: device.height,
      screenX: 0,
      screenY: 0
    },
    languages: current.languages,
    language: current.language,
    timezone: current.timezone,
    geolocation: current.geolocation,
    webRTC: current.webRTC,
    audio: current.audio,
    battery: current.battery,
    connection: current.connection,
    devices: current.devices,
    speech: current.speech,
    storage: current.storage,
    proxy: current.proxy,
    flags: { ...current.flags },
    seed: current.seed,
    webgl: {
      enabled: true,
      vendor: gpu.vendor,
      renderer: gpu.renderer,
      version: 'WebGL 1.0 (OpenGL ES 2.0 Chromium)',
      shadingLanguage: 'WebGL GLSL ES 1.0 (OpenGL ES GLSL ES 1.0 Chromium)',
      maxTextureSize: gpu.maxTextureSize || 16384,
      extensions: (current.webgl && current.webgl.extensions) || []
    },
    androidVersion: device.osVersion || '14'
  });

  const synced = syncProfile(profile);
  synced.name = device.brand ? `${device.brand} ${device.name}` : device.name;
  synced.deviceId = device.id;
  synced.deviceKind = device.kind;
  // The form factor and the posture have to match the device class.
  synced.uaData.formFactors = isTablet ? ['Tablet'] : (isPhone ? ['Mobile'] : ['Desktop']);
  synced.posture = {
    ...synced.posture,
    type: 'continuous',
    orientation: isPhone ? 'portrait-primary' : 'landscape-primary',
    angle: 0
  };
  return synced;
}

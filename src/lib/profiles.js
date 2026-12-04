/**
 * Veil — device profile model.
 *
 * A profile is a single, internally-consistent description of a device:
 * user agent + UA client hints + platform + screen + hardware + locale +
 * timezone + geolocation + WebRTC + graphics/audio characteristics.
 *
 * Everything the extension spoofs derives from this object, so a profile
 * never contradicts itself (e.g. a Windows UA never reports a Mac GPU
 * vendor together with a Linux user agent).
 *
 * Shared by the service worker, the options page and the popup.
 */

export const CHROME_MAJOR = '131';
export const CHROME_FULL = '131.0.6778.86';

export const STORAGE = {
  enabled: 'veilEnabled',
  profile: 'veilProfile',
  custom: 'veilCustomProfiles',
  siteMap: 'veilSiteMap',
  stats: 'veilStats',
  identities: 'veilIdentities',
  rotation: 'veilRotation'
};

export const DEFAULT_FLAGS = {
  spoofUA: true,          // navigator.userAgent / appVersion / platform / vendor
  spoofUAData: true,      // navigator.userAgentData + high entropy hints
  spoofScreen: true,      // screen.*, devicePixelRatio, window geometry
  spoofCanvas: true,      // 2D canvas read-back noise
  spoofWebGL: true,       // WebGL vendor / renderer / limits
  spoofAudio: true,       // WebAudio buffer noise
  spoofTimezone: true,    // Date + Intl timezone
  spoofGeo: true,         // geolocation + permissions.query
  spoofWebRTC: true,      // ICE candidate addresses
  spoofFonts: true,       // document.fonts.check
  spoofHardware: true,    // cores / memory / touch points
  spoofConnection: false, // NetworkInformation (rtt, downlink)
  spoofBattery: false,    // navigator.getBattery
  spoofDevices: true,     // mediaDevices.enumerateDevices
  spoofSpeech: false,     // speechSynthesis voices
  spoofStorage: false,    // StorageManager.estimate quota
  spoofTiming: false,     // performance.now() jitter (may break timing-sensitive sites)
  hideChrome: true,       // remove window.chrome for non-Chromium profiles
  hidePlugins: false,     // replace navigator.plugins with a synthetic list
  hideAutomation: true,   // report navigator.webdriver as false
  blockWebRTC: false,     // remove RTCPeerConnection entirely (hardest leak fix)
  normalizeTiming: true,  // quantise performance.now()/Date.now() precision
  spoofPairedDevices: true,  // USB / HID / Bluetooth / Serial paired-device lists
  spoofAppearance: true,     // matchMedia prefers-* (colour scheme, motion, contrast)
  spoofPosture: true,        // navigator.devicePosture + screen.orientation
  spoofMotion: true,         // deviceorientation / devicemotion sensor readings
  spoofPermissionState: true,// permissions.query -> clean 'prompt' state
  hideAuthenticator: true    // hide the platform authenticator and its AAGUID
};

/**
 * Appearance preferences are constant on purpose: a varying colour scheme or
 * reduced-motion setting is free entropy for a fingerprinting script, and the
 * values have to agree with the Sec-CH-Prefers-* request headers.
 */
export const DEFAULT_APPEARANCE = {
  'prefers-color-scheme': 'light',
  'prefers-reduced-motion': 'no-preference',
  'prefers-contrast': 'no-preference',
  'prefers-reduced-data': 'no-preference',
  'forced-colors': 'none',
  'inverted-colors': 'none'
};

export const DEFAULT_POSTURE = { type: 'continuous', orientation: '', angle: 0 };

/**
 * Input capabilities. A phone reports a coarse pointer and no hover, a
 * desktop the other way round - a mismatch is one media query away from
 * giving the device class away.
 */
export const DEFAULT_INPUT = {
  pointer: 'fine',
  anyPointer: 'fine',
  hover: 'hover',
  anyHover: 'hover',
  gamepad: false,
  xr: false,
  extendedDisplay: false
};

export const DEFAULT_INTL = {
  calendar: 'gregory',
  numberingSystem: 'latn'
};

export const DEFAULT_MOTION = {
  orientation: { alpha: 0, beta: 0, gamma: 0, absolute: true },
  acceleration: { x: 0, y: 0, z: 9.81 }
};

const PLATFORM = {
  windows: {
    platform: 'Win32', vendor: 'Google Inc.', uaPlatform: 'Windows',
    osUa: 'Windows NT 10.0; Win64; x64', platformVersion: '15.0.0',
    arch: 'x86', bitness: '64', defaultScreen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, dpr: 1 }
  },
  macos: {
    platform: 'MacIntel', vendor: 'Google Inc.', uaPlatform: 'macOS',
    osUa: 'Macintosh; Intel Mac OS X 10_15_7', platformVersion: '15.0.0',
    arch: 'x86', bitness: '64', defaultScreen: { width: 1440, height: 900, availWidth: 1440, availHeight: 860, dpr: 2 }
  },
  linux: {
    platform: 'Linux x86_64', vendor: 'Google Inc.', uaPlatform: 'Linux',
    osUa: 'X11; Linux x86_64', platformVersion: '',
    arch: 'x86', bitness: '64', defaultScreen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, dpr: 1 }
  },
  android: {
    platform: 'Linux armv8l', vendor: 'Google Inc.', uaPlatform: 'Android',
    osUa: 'Linux; Android 15', platformVersion: '15.0.0',
    arch: 'arm', bitness: '', defaultScreen: { width: 412, height: 915, availWidth: 412, availHeight: 915, dpr: 2.625 }
  },
  ios: {
    platform: 'iPhone', vendor: 'Apple Computer, Inc.', uaPlatform: 'iOS',
    osUa: 'iPhone; CPU iPhone OS 18_0 like Mac OS X', platformVersion: '18.0.0',
    arch: '', bitness: '', defaultScreen: { width: 393, height: 852, availWidth: 393, availHeight: 852, dpr: 3 }
  }
};

/**
 * Real font availability per OS. A profile that claims macOS but reports
 * Calibri (a Windows font) is exactly the inconsistency that gets a
 * spoofed browser flagged, so the allowed list follows the claimed OS.
 */
const FONTS_BY_OS = {
  windows: [
  'Arial', 'Arial Black', 'Arial Narrow', 'Arial Rounded MT Bold', 'Calibri', 'Cambria',
  'Cambria Math', 'Candara', 'Comic Sans MS', 'Consolas', 'Constantia', 'Corbel',
  'Courier', 'Courier New', 'Ebrima', 'Franklin Gothic Medium', 'Gabriola', 'Gadugi',
  'Georgia', 'Impact', 'Ink Free', 'Javanese Text', 'Leelawadee UI', 'Lucida Bright',
  'Lucida Console', 'Lucida Sans Unicode', 'Malgun Gothic', 'Marlett', 'Microsoft Himalaya',
  'Microsoft JhengHei', 'Microsoft New Tai Lue', 'Microsoft PhagsPa', 'Microsoft Sans Serif',
  'Microsoft Tai Le', 'Microsoft YaHei', 'Microsoft Yi Baiti', 'MingLiU-ExtB', 'Mongolian Baiti',
  'MS Gothic', 'MV Boli', 'Myanmar Text', 'Nirmala UI', 'Palatino Linotype', 'Segoe MDL2 Assets',
  'Segoe Print', 'Segoe Script', 'Segoe UI', 'Segoe UI Emoji', 'Segoe UI Historic', 'Segoe UI Symbol',
  'SimSun', 'Sitka', 'Sylfaen', 'Symbol', 'Tahoma', 'Times New Roman', 'Trebuchet MS',
  'Verdana', 'Webdings', 'Wingdings', 'Yu Gothic'
],
  macos: [
    'Arial', 'Arial Black', 'Arial Narrow', 'Arial Rounded MT Bold', 'Avenir', 'Avenir Next',
    'Baskerville', 'Big Caslon', 'Bodoni 72', 'Bradley Hand', 'Brush Script MT', 'Chalkboard SE',
    'Charter', 'Cochin', 'Copperplate', 'Courier', 'Courier New', 'Didot', 'Futura',
    'Geneva', 'Georgia', 'Gill Sans', 'Helvetica', 'Helvetica Neue', 'Herculanum', 'Hoefler Text',
    'Iowan Old Style', 'Kailasa', 'Kefa', 'Marker Felt', 'Menlo', 'Monaco', 'Noteworthy',
    'Optima', 'Palatino', 'Papyrus', 'Party LET', 'Phosphate', 'Rockwell', 'Savoye LET',
    'Seravek', 'SignPainter', 'Skia', 'Snell Roundhand', 'Superclarendon', 'Symbol',
    'Thonburi', 'Times', 'Times New Roman', 'Trattatello', 'Trebuchet MS', 'Verdana',
    'Zapfino'
  ],
  android: [
    'Roboto', 'Roboto Condensed', 'Noto Sans', 'Noto Serif', 'Noto Color Emoji',
    'Noto Sans Display', 'Noto Sans Mono', 'Droid Sans', 'Droid Serif', 'Droid Sans Mono',
    'Cutive Mono', 'Coming Soon', 'Dancing Script', 'Carrois Gothic SC', 'Roboto Slab',
    'Lobster', 'Pacifico', 'Playfair Display', 'Raleway', 'Ubuntu', 'Lato', 'Open Sans'
  ],
  ios: [
    'SF Pro Text', 'SF Pro Display', 'Helvetica', 'Helvetica Neue', 'Avenir', 'Avenir Next',
    'Baskerville', 'Bodoni 72', 'Chalkboard SE', 'Charter', 'Cochin', 'Copperplate',
    'Courier', 'Courier New', 'Didot', 'Futura', 'Georgia', 'Gill Sans', 'Hoefler Text',
    'Iowan Old Style', 'Kailasa', 'Kefa', 'Marker Felt', 'Menlo', 'Optima', 'Palatino',
    'Papyrus', 'Party LET', 'Savoye LET', 'Seravek', 'Snell Roundhand', 'Superclarendon',
    'Symbol', 'Thonburi', 'Times New Roman', 'Trebuchet MS', 'Verdana', 'Zapfino',
    'Apple Color Emoji', 'Apple SD Gothic Neo'
  ],
  linux: [
    'DejaVu Sans', 'DejaVu Serif', 'DejaVu Sans Mono', 'Liberation Sans', 'Liberation Serif',
    'Liberation Mono', 'Noto Sans', 'Noto Serif', 'Ubuntu', 'Ubuntu Condensed', 'Cantarell',
    'FreeSans', 'FreeSerif', 'Nimbus Sans', 'Nimbus Roman', 'P052', 'Z003', 'URW Bookman',
    'URW Gothic', 'Standard Symbols PS', 'Webdings', 'Droid Sans', 'Droid Serif',
    'Droid Sans Mono', 'Noto Color Emoji'
  ]
};

const DEFAULT_FONT_LIST = FONTS_BY_OS.windows;

const DEFAULT_WEBGL_EXTENSIONS = [
  'ANGLE_instanced_arrays', 'EXT_blend_minmax', 'EXT_color_buffer_half_float', 'EXT_float_blend',
  'EXT_frag_depth', 'EXT_shader_texture_lod', 'EXT_texture_compression_bptc', 'EXT_texture_filter_anisotropic',
  'EXT_texture_mirror_clamp_to_edge', 'EXT_sRGB', 'OES_element_index_uint', 'OES_fbo_render_mipmap',
  'OES_standard_derivatives', 'OES_texture_float', 'OES_texture_float_linear', 'OES_texture_half_float',
  'OES_texture_half_float_linear', 'OES_vertex_array_object', 'WEBGL_color_buffer_float',
  'WEBGL_debug_renderer_info', 'WEBGL_debug_shaders', 'WEBGL_depth_texture', 'WEBGL_draw_buffers',
  'WEBGL_lose_context', 'WEBGL_multi_draw', 'WEBGL_polygon_mode'
];

const WINDOWS_GPU = {
  vendor: 'Google Inc. (Intel)',
  renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 630 (0x00003E9B) Direct3D11 vs_5_0 ps_5_0, D3D11)',
  version: 'WebGL 1.0 (OpenGL ES 2.0 Chromium)',
  shadingLanguage: 'WebGL GLSL ES 1.0 (OpenGL ES GLSL ES 1.0 Chromium)'
};
const APPLE_GPU = {
  vendor: 'Google Inc. (Apple)',
  renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)',
  version: 'WebGL 1.0 (OpenGL ES 2.0 Chromium)',
  shadingLanguage: 'WebGL GLSL ES 1.0 (OpenGL ES GLSL ES 1.0 Chromium)'
};
const NVIDIA_GPU = {
  vendor: 'Google Inc. (NVIDIA)',
  renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)',
  version: 'WebGL 1.0 (OpenGL ES 2.0 Chromium)',
  shadingLanguage: 'WebGL GLSL ES 1.0 (OpenGL ES GLSL ES 1.0 Chromium)'
};
const ANDROID_GPU = {
  vendor: 'Google Inc. (Qualcomm)',
  renderer: 'ANGLE (Qualcomm, Adreno (TM) 740, OpenGL ES 3.2)',
  version: 'WebGL 1.0 (OpenGL ES 2.0 Chromium)',
  shadingLanguage: 'WebGL GLSL ES 1.0 (OpenGL ES GLSL ES 1.0 Chromium)'
};

const MAC_VOICES = [
  { name: 'Alex', lang: 'en-US', voiceURI: 'com.apple.speech.synthesis.voice.Alex', localService: true, default: true },
  { name: 'Ava', lang: 'en-US', voiceURI: 'com.apple.speech.synthesis.voice.Ava', localService: true, default: false },
  { name: 'Samantha', lang: 'en-US', voiceURI: 'com.apple.speech.synthesis.voice.Samantha', localService: true, default: false },
  { name: 'Daniel', lang: 'en-GB', voiceURI: 'com.apple.speech.synthesis.voice.Daniel', localService: true, default: false }
];
const WINDOWS_VOICES = [
  { name: 'Microsoft David Desktop - English (United States)', lang: 'en-US', voiceURI: 'urn:ms-tts:en-US:DavidNeural', localService: true, default: true },
  { name: 'Microsoft Zira Desktop - English (United States)', lang: 'en-US', voiceURI: 'urn:ms-tts:en-US:ZiraNeural', localService: true, default: false },
  { name: 'Google US English', lang: 'en-US', voiceURI: 'com.google.voices.en-US-x86-local', localService: true, default: false }
];

function deepMerge(base, extra) {
  if (!extra || typeof extra !== 'object') return base;
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const [key, value] of Object.entries(extra)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])) {
      out[key] = deepMerge(out[key], value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** Chrome / Chromium user-agent string for a platform. */
export function chromiumUA(os, model, browser = 'chrome', mobile = false, androidVersion = '14') {
  const p = PLATFORM[os] || PLATFORM.windows;
  const v = CHROME_MAJOR;
  let ua;
  switch (os) {
    case 'macos':
      ua = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Safari/537.36`;
      break;
    case 'linux':
      ua = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Safari/537.36`;
      break;
    case 'android':
      ua = `Mozilla/5.0 (Linux; Android ${androidVersion || '14'}; ${model || 'Pixel 9'}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Mobile Safari/537.36`;
      break;
    case 'ios':
      ua = `Mozilla/5.0 (${model || 'iPhone'}; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1`;
      break;
    default:
      ua = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Safari/537.36`;
  }
  if (browser === 'edge' && os !== 'ios') ua += ` Edg/${v}.0.0.0`;
  if (browser === 'brave' && os !== 'ios') ua += ` Brave/${v}`;
  return ua;
}

/** Safari user-agent string for a platform. */
export function safariUA(os, model) {
  if (os === 'ios') {
    return `Mozilla/5.0 (${model || 'iPhone'}; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1`;
  }
  return 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
}

/** Firefox user-agent string for a platform. */
export function firefoxUA(os) {
  const v = '133.0';
  switch (os) {
    case 'macos': return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:${v}) Gecko/20100101 Firefox/${v}`;
    case 'linux': return `Mozilla/5.0 (X11; Linux x86_64; rv:${v}) Gecko/20100101 Firefox/${v}`;
    case 'android': return `Mozilla/5.0 (Android 15; Mobile; rv:${v}) Gecko/${v} Firefox/${v}`;
    case 'ios': return `Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/${v} Mobile/15E148 Safari/605.1.15`;
    default: return `Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:${v}) Gecko/20100101 Firefox/${v}`;
  }
}

/** The Sec-CH-UA brand list + serialized header value for a browser. */
export function brandsFor(browser) {
  const v = CHROME_MAJOR;
  switch (browser) {
    case 'edge':
      return [
        { brand: 'Chromium', version: v },
        { brand: 'Microsoft Edge', version: v },
        { brand: 'Not_A Brand', version: '24' }
      ];
    case 'brave':
      return [
        { brand: 'Chromium', version: v },
        { brand: 'Brave', version: v },
        { brand: 'Not_A Brand', version: '24' }
      ];
    default:
      return [
        { brand: 'Chromium', version: v },
        { brand: 'Google Chrome', version: v },
        { brand: 'Not_A Brand', version: '24' }
      ];
  }
}

/**
 * The rendering engine a browser family uses.
 *
 * The TLS/ALPN handshake belongs to the engine that is really running and
 * no extension can rewrite it, so a profile may only claim a browser whose
 * engine matches the one in use. This is what the network-level check
 * compares against.
 */
export function engineFor(browser) {
  switch (browser) {
    case 'firefox': return 'gecko';
    case 'safari': return 'webkit';
    case 'chrome': case 'edge': case 'brave': case 'opera': return 'blink';
    default: return 'blink';
  }
}

export function serializeBrands(brands) {
  return brands.map((b) => `"${b.brand}";v="${b.version}"`).join(', ');
}

/** A fresh, fully-populated profile skeleton. */
export function emptyProfile(overrides = {}) {
  const base = {
    id: 'custom-' + Math.random().toString(36).slice(2, 8),
    name: 'Custom profile',
    browser: 'chrome',
    os: 'windows',
    mobile: false,
    model: '',
    androidVersion: '14',
    ua: '',
    appVersion: '',
    platform: 'Win32',
    vendor: 'Google Inc.',
    vendorSub: '',
    product: 'Gecko',
    productSub: '20030107',
    arch: 'x86',
    bitness: '64',
    fullVersion: CHROME_FULL,
    uaData: {
      brands: brandsFor('chrome'),
      fullVersionList: [],
      mobile: false,
      platform: 'Windows',
      platformVersion: '15.0.0',
      architecture: 'x86',
      bitness: '64',
      model: '',
      wow64: false
    },
    hardwareConcurrency: 8,
    deviceMemory: 8,
    maxTouchPoints: 0,
    screen: {
      width: 1920, height: 1080, availWidth: 1920, availHeight: 1040,
      availTop: 0, availLeft: 0, colorDepth: 24, pixelDepth: 24, devicePixelRatio: 1
    },
    window: { outerWidth: 1920, outerHeight: 1040, screenX: 0, screenY: 0 },
    languages: ['en-US', 'en'],
    language: 'en-US',
    timezone: 'America/New_York',
    geolocation: { enabled: false, latitude: 40.7128, longitude: -74.006, accuracy: 50 },
    webRTC: { enabled: true, publicIp: '203.0.113.45', blockLocal: true },
    canvas: { enabled: true, strength: 1 },
    webgl: { enabled: true, ...WINDOWS_GPU, maxTextureSize: 16384, extensions: DEFAULT_WEBGL_EXTENSIONS.slice() },
    audio: { enabled: true, strength: 0.0001 },
    fonts: { enabled: true, allowed: DEFAULT_FONT_LIST.slice() },
    battery: { enabled: false, level: 0.92, charging: false },
    connection: { enabled: false, rtt: 75, downlink: 10, effectiveType: '4g', type: 'wifi', saveData: false },
    devices: { enabled: false, list: [] },
    appearance: { ...DEFAULT_APPEARANCE },
    posture: { ...DEFAULT_POSTURE },
    motion: { ...DEFAULT_MOTION },
    intl: { ...DEFAULT_INTL },
    speech: { enabled: false, voices: WINDOWS_VOICES.slice() },
    storage: { enabled: false, quota: 29991273664, usage: 131047424 },
    seed: 20240617,
    flags: { ...DEFAULT_FLAGS },
    proxy: { enabled: false, scheme: 'socks5', host: '127.0.0.1', port: 9050, bypassList: '<local>' }
  };
  return deepMerge(base, overrides);
}

/**
 * Re-derive every derived field (UA, appVersion, client hints, platform)
 * from the profile's primary fields. Call after the user changes browser/os.
 */
export function syncProfile(profile) {
  const p = { ...profile };
  const plat = PLATFORM[p.os] || PLATFORM.windows;
  const isChromium = p.browser === 'chrome' || p.browser === 'edge' || p.browser === 'brave';

  if (p.browser === 'safari') p.ua = safariUA(p.os, p.model);
  else if (p.browser === 'firefox') p.ua = firefoxUA(p.os);
  else p.ua = chromiumUA(p.os, p.model, p.browser, p.mobile, p.androidVersion);

  // appVersion is the UA without the leading "Mozilla/"
  p.appVersion = p.ua.replace(/^Mozilla\//, '');

  p.platform = plat.platform;
  p.vendor = p.browser === 'safari' ? 'Apple Computer, Inc.' : p.browser === 'firefox' ? '' : 'Google Inc.';
  p.vendorSub = '';
  p.product = p.browser === 'safari' || p.browser === 'firefox' ? 'Gecko' : 'Gecko';
  p.productSub = p.browser === 'firefox' ? '20100101' : '20030107';
  p.arch = plat.arch;
  p.bitness = plat.bitness;
  p.mobile = p.os === 'android' || p.os === 'ios';

  // The client-hint platform version must agree with the user agent.
  let platformVersion = plat.platformVersion;
  if (p.os === 'android') platformVersion = `${p.androidVersion || '14'}.0.0`;
  if (p.os === 'linux') platformVersion = '';

  const brands = brandsFor(p.browser);
  p.uaData = {
    brands,
    fullVersionList: brands.map((b) => ({ brand: b.brand, version: b.version === CHROME_MAJOR ? CHROME_FULL : b.version })),
    mobile: p.mobile,
    platform: plat.uaPlatform,
    platformVersion,
    architecture: plat.arch,
    bitness: plat.bitness,
    model: p.os === 'android' ? (p.model || 'Pixel 9') : '',
    wow64: false
  };

  // Hardware hints that Chromium exposes are constrained to a fixed set.
  p.hardwareConcurrency = Math.min(64, Math.max(1, Number(p.hardwareConcurrency) || 8));
  const allowedMem = [0.25, 0.5, 1, 2, 4, 8];
  if (!allowedMem.includes(Number(p.deviceMemory))) p.deviceMemory = 8;

  if (p.os === 'android' || p.os === 'ios') p.maxTouchPoints = 5;
  else p.maxTouchPoints = 0;

  // The font list must match the claimed OS, otherwise a "macOS" device
  // reports Calibri and gets flagged.
  p.fonts = { enabled: true, allowed: fontsForOS(p.os) };

  if (p.browser === 'safari' && p.os === 'macos') {
    p.webgl = { ...p.webgl, ...APPLE_GPU };
    p.speech = { enabled: p.speech?.enabled ?? false, voices: MAC_VOICES.slice() };
  }
  if (p.os === 'android') p.webgl = { ...p.webgl, ...ANDROID_GPU };
  if (p.os === 'windows') p.webgl = { ...p.webgl, ...WINDOWS_GPU };

  p.flags = { ...DEFAULT_FLAGS, ...(p.flags || {}) };

  // Appearance and posture have to follow the claimed device class.
  p.appearance = { ...DEFAULT_APPEARANCE, ...(p.appearance || {}) };
  p.posture = { ...DEFAULT_POSTURE, ...(p.posture || {}) };
  if (!p.posture.orientation) p.posture.orientation = p.mobile ? 'portrait-primary' : 'landscape-primary';
  if (typeof p.posture.angle !== 'number') p.posture.angle = 0;
  p.motion = { ...DEFAULT_MOTION, ...(p.motion || {}) };

  // The pointer and the hover capability follow the device class.
  const inputDefaults = p.mobile
    ? { pointer: 'coarse', anyPointer: 'coarse', hover: 'none', anyHover: 'none' }
    : { pointer: 'fine', anyPointer: 'fine', hover: 'hover', anyHover: 'hover' };
  p.input = { ...inputDefaults, ...(p.input || {}) };
  p.intl = { ...DEFAULT_INTL, ...(p.intl || {}) };

  // The form-factor hint has to agree with the user agent.
  p.uaData.formFactors = p.deviceKind === 'tablet' ? ['Tablet'] : (p.mobile ? ['Mobile'] : ['Desktop']);

  // Camera and microphone: empty labels, stable ids, no real hardware.
  if (!p.devices || !p.devices.list || !p.devices.list.length) {
    p.devices = { enabled: true, list: mediaDeviceList(p) };
  }

  // Canvas and audio hashes correlate with the claimed hardware on real
  // devices (each GPU family renders slightly differently). Deriving the
  // seeds from the profile keeps that correlation after spoofing.
  p.hardwareSeed = (hashString(`${p.seed}|${p.webgl.renderer}|${p.os}`) >>> 0) || 1;
  p.audioSeed = (p.hardwareSeed ^ 0x51ed270b) >>> 0;

  return p;
}

export function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * A stable, profile-scoped list of media devices.
 *
 * Chrome hands out the camera and the microphone with empty labels until the
 * page is granted access, but with an opaque id that identifies the browser
 * profile. We return the same shape with ids derived from the profile, so the
 * real camera never shows up and the ids stay the same across visits.
 */
export function mediaDeviceList(p) {
  const seed = (p && p.seed) || 1;
  return [
    { deviceId: hexId(seed, 'audioinput'), kind: 'audioinput', label: '', groupId: hexId(seed, 'audio-group') },
    { deviceId: hexId(seed, 'videoinput'), kind: 'videoinput', label: '', groupId: hexId(seed, 'video-group') }
  ];
}

/** 32 hex characters, like the salted ids Chrome hands out. */
export function hexId(seed, salt) {
  let h = hashString(String(seed) + '|' + String(salt));
  let out = '';
  for (let i = 0; i < 4; i++) {
    h = (Math.imul(h ^ (h >>> 15), 0x2545f491) + 0x9e3779b9) >>> 0;
    out += ('00000000' + h.toString(16)).slice(-8);
  }
  return out;
}

function preset(spec) {
  return syncProfile(emptyProfile(spec));
}

export const PRESETS = [
  preset({
    id: 'win11-chrome', name: 'Windows 11 · Chrome', browser: 'chrome', os: 'windows',
    uaData: undefined, screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, devicePixelRatio: 1 },
    window: { outerWidth: 1920, outerHeight: 1040 }, hardwareConcurrency: 8, deviceMemory: 8,
    languages: ['en-US', 'en'], language: 'en-US', timezone: 'America/New_York',
    webgl: { ...WINDOWS_GPU }, speech: { enabled: false, voices: WINDOWS_VOICES.slice() }
  }),
  preset({
    id: 'win10-edge', name: 'Windows 10 · Edge', browser: 'edge', os: 'windows',
    screen: { width: 1536, height: 864, availWidth: 1536, availHeight: 824, devicePixelRatio: 1.25 },
    window: { outerWidth: 1536, outerHeight: 824 }, hardwareConcurrency: 6, deviceMemory: 8,
    languages: ['en-US', 'en'], language: 'en-US', timezone: 'America/Chicago',
    webgl: { ...NVIDIA_GPU }, speech: { enabled: false, voices: WINDOWS_VOICES.slice() }
  }),
  preset({
    id: 'mac-chrome', name: 'macOS · Chrome', browser: 'chrome', os: 'macos',
    screen: { width: 1512, height: 982, availWidth: 1512, availHeight: 982, devicePixelRatio: 2 },
    window: { outerWidth: 1512, outerHeight: 982 }, hardwareConcurrency: 10, deviceMemory: 8,
    languages: ['en-US', 'en'], language: 'en-US', timezone: 'America/Los_Angeles',
    webgl: { ...APPLE_GPU }, speech: { enabled: false, voices: MAC_VOICES.slice() }
  }),
  preset({
    id: 'mac-safari', name: 'macOS · Safari', browser: 'safari', os: 'macos',
    screen: { width: 1440, height: 900, availWidth: 1440, availHeight: 860, devicePixelRatio: 2 },
    window: { outerWidth: 1440, outerHeight: 900 }, hardwareConcurrency: 8, deviceMemory: 8,
    languages: ['en-US', 'en'], language: 'en-US', timezone: 'America/New_York',
    webgl: { ...APPLE_GPU }, speech: { enabled: true, voices: MAC_VOICES.slice() }
  }),
  preset({
    id: 'linux-chrome', name: 'Linux · Chrome', browser: 'chrome', os: 'linux',
    screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, devicePixelRatio: 1 },
    window: { outerWidth: 1920, outerHeight: 1040 }, hardwareConcurrency: 12, deviceMemory: 16,
    languages: ['en-US', 'en'], language: 'en-US', timezone: 'Europe/Berlin',
    webgl: { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)', version: 'WebGL 1.0 (OpenGL ES 2.0 Chromium)', shadingLanguage: 'WebGL GLSL ES 1.0 (OpenGL ES GLSL ES 1.0 Chromium)' },
    speech: { enabled: false, voices: WINDOWS_VOICES.slice() }
  }),
  preset({
    id: 'android-pixel', name: 'Android 15 · Pixel 9', browser: 'chrome', os: 'android',
    model: 'Pixel 9', mobile: true,
    screen: { width: 412, height: 915, availWidth: 412, availHeight: 915, devicePixelRatio: 2.625 },
    window: { outerWidth: 412, outerHeight: 915 }, hardwareConcurrency: 8, deviceMemory: 8,
    languages: ['en-US', 'en'], language: 'en-US', timezone: 'America/Los_Angeles',
    webgl: { ...ANDROID_GPU }, speech: { enabled: false, voices: WINDOWS_VOICES.slice() }
  }),
  preset({
    id: 'android-samsung', name: 'Android 15 · Galaxy S24', browser: 'chrome', os: 'android',
    model: 'SM-S921B', mobile: true,
    screen: { width: 384, height: 832, availWidth: 384, availHeight: 832, devicePixelRatio: 3 },
    window: { outerWidth: 384, outerHeight: 832 }, hardwareConcurrency: 8, deviceMemory: 8,
    languages: ['en-US', 'en'], language: 'en-US', timezone: 'Asia/Seoul',
    webgl: { ...ANDROID_GPU }, speech: { enabled: false, voices: WINDOWS_VOICES.slice() }
  }),
  preset({
    id: 'ios-iphone', name: 'iOS 18 · iPhone 16 Pro', browser: 'safari', os: 'ios',
    model: 'iPhone', mobile: true,
    screen: { width: 402, height: 874, availWidth: 402, availHeight: 874, devicePixelRatio: 3 },
    window: { outerWidth: 402, outerHeight: 874 }, hardwareConcurrency: 6, deviceMemory: 8,
    languages: ['en-US', 'en'], language: 'en-US', timezone: 'America/New_York',
    webgl: { ...APPLE_GPU }, speech: { enabled: true, voices: MAC_VOICES.slice() }
  })
];

export function fontsForOS(os) {
  return (FONTS_BY_OS[os] || FONTS_BY_OS.windows).slice();
}

export function getPreset(id) {
  return PRESETS.find((p) => p.id === id) || null;
}

/**
 * Build a profile that mirrors the machine the browser is actually running on.
 * Best practice for anti-fingerprinting: keep your real screen size and CPU
 * count, otherwise the spoofed device contradicts itself.
 */
export function matchCurrentDevice() {
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const scr = typeof screen !== 'undefined' ? screen : {};
  const ua = nav.userAgent || '';
  const isWindows = /Windows NT/.test(ua);
  const isMac = /Macintosh|Mac OS X/.test(ua) && !/iPhone|iPad/.test(ua);
  const isLinux = /Linux/.test(ua) && !/Android/.test(ua);
  const isAndroid = /Android/.test(ua);
  const isIOS = /iPhone|iPad|iPod/.test(ua);
  const isEdge = /Edg\//.test(ua);
  const isFirefox = /Firefox\//.test(ua);
  const isSafari = /Safari\//.test(ua) && !/Chrome|Chromium|Edg/.test(ua);

  let os = 'windows';
  if (isAndroid) os = 'android';
  else if (isIOS) os = 'ios';
  else if (isMac) os = 'macos';
  else if (isLinux) os = 'linux';

  let browser = 'chrome';
  if (isEdge) browser = 'edge';
  else if (isFirefox) browser = 'firefox';
  else if (isSafari) browser = 'safari';

  let model = '';
  const androidModel = /Android [^;)]+; ([^)]+)\)/.exec(ua);
  if (androidModel) model = androidModel[1].trim();

  const cores = nav.hardwareConcurrency || 8;
  const mem = nav.deviceMemory || 8;
  const touch = nav.maxTouchPoints || 0;
  const width = scr.width || 1920;
  const height = scr.height || 1080;
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;

  let timezone = 'America/New_York';
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || timezone;
  } catch { /* ignore */ }
  const languages = nav.languages && nav.languages.length ? Array.from(nav.languages) : ['en-US', 'en'];

  const base = emptyProfile({
    id: 'device-' + Date.now().toString(36),
    name: 'This device',
    browser,
    os,
    model,
    hardwareConcurrency: cores,
    deviceMemory: mem,
    maxTouchPoints: touch,
    screen: {
      width, height,
      availWidth: scr.availWidth || width,
      availHeight: scr.availHeight || height - 40,
      availTop: scr.availTop || 0,
      availLeft: scr.availLeft || 0,
      colorDepth: scr.colorDepth || 24,
      pixelDepth: scr.pixelDepth || 24,
      devicePixelRatio: dpr
    },
    window: {
      outerWidth: window.outerWidth || width,
      outerHeight: window.outerHeight || height,
      screenX: window.screenX || 0,
      screenY: window.screenY || 0
    },
    languages,
    language: nav.language || languages[0],
    timezone,
    flags: { ...DEFAULT_FLAGS, spoofConnection: false, spoofBattery: false }
  });

  // Keep the real user agent so the HTTP layer and JS layer agree exactly.
  const p = syncProfile(base);
  p.ua = ua;
  p.appVersion = nav.appVersion || ua.replace(/^Mozilla\//, '');
  p.name = 'This device';
  return p;
}

/** Random but internally consistent profile. */
export function randomProfile(seed = Date.now()) {
  const rnd = mulberry32(seed >>> 0);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const os = pick(['windows', 'windows', 'macos', 'linux', 'android']);
  const browser = pick(['chrome', 'chrome', 'chrome', 'edge', 'safari', 'firefox']);
  const cores = pick([4, 6, 8, 8, 12, 16]);
  const mem = pick([4, 8, 8, 16]);
  const tz = pick([
    'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
    'Europe/London', 'Europe/Berlin', 'Europe/Paris', 'Asia/Tokyo', 'Asia/Singapore',
    'Australia/Sydney', 'Asia/Kolkata', 'America/Sao_Paulo'
  ]);
  const lang = pick(['en-US', 'en-GB', 'de-DE', 'fr-FR', 'es-ES', 'ja-JP', 'pt-BR']);
  const screens = os === 'android'
    ? [
        { width: 412, height: 915, availWidth: 412, availHeight: 915, devicePixelRatio: 2.625 },
        { width: 384, height: 832, availWidth: 384, availHeight: 832, devicePixelRatio: 3 },
        { width: 360, height: 800, availWidth: 360, availHeight: 800, devicePixelRatio: 3 }
      ]
    : [
        { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, devicePixelRatio: 1 },
        { width: 1536, height: 864, availWidth: 1536, availHeight: 824, devicePixelRatio: 1.25 },
        { width: 1440, height: 900, availWidth: 1440, availHeight: 860, devicePixelRatio: 2 },
        { width: 2560, height: 1440, availWidth: 2560, availHeight: 1400, devicePixelRatio: 1 }
      ];
  const screen = pick(screens);
  const model = os === 'android' ? pick(['Pixel 9', 'SM-S921B', 'Pixel 8 Pro', 'SM-S928B']) : '';
  const geolocation = {
    enabled: rnd() > 0.4,
    latitude: +(rnd() * 160 - 80).toFixed(4),
    longitude: +(rnd() * 360 - 180).toFixed(4),
    accuracy: Math.round(20 + rnd() * 200)
  };
  const publicIp = `${1 + Math.floor(rnd() * 223)}.${Math.floor(rnd() * 255)}.${Math.floor(rnd() * 255)}.${1 + Math.floor(rnd() * 254)}`;

  const p = emptyProfile({
    id: 'random-' + seed.toString(36),
    name: 'Random ' + new Date().toISOString().slice(0, 10),
    browser,
    os,
    model,
    hardwareConcurrency: cores,
    deviceMemory: mem,
    screen: { ...screen, availTop: 0, availLeft: 0, colorDepth: 24, pixelDepth: 24 },
    window: { outerWidth: screen.width, outerHeight: screen.availHeight, screenX: 0, screenY: 0 },
    languages: [lang, lang.split('-')[0]],
    language: lang,
    timezone: tz,
    geolocation,
    webRTC: { enabled: true, publicIp, blockLocal: true },
    seed: seed >>> 0
  });
  return syncProfile(p);
}

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const TIMEZONES = [
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
  'America/Sao_Paulo', 'Europe/London', 'Europe/Berlin', 'Europe/Paris', 'Europe/Madrid',
  'Europe/Moscow', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Singapore', 'Asia/Tokyo',
  'Asia/Seoul', 'Australia/Sydney', 'Pacific/Auckland'
];

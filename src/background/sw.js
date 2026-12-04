/**
 * Veil — service worker.
 *
 * Owns three things:
 *   1. The active profile (source of truth) and its per-site overrides.
 *   2. The network layer: UA / client-hint headers (declarativeNetRequest)
 *      and the outbound proxy that hides the real IP.
 *   3. Delivery of the profile to the page as early as possible.
 *
 * Nothing is ever sent off the machine: the profile lives in local storage.
 */
import {
  STORAGE,
  PRESETS,
  emptyProfile,
  syncProfile,
  randomProfile,
  matchCurrentDevice,
  serializeBrands,
  engineFor
} from '../lib/profiles.js';

const api = typeof browser !== 'undefined' && browser.runtime ? browser : chrome;

/* ------------------------------------------------------------------ *
 * State
 * ------------------------------------------------------------------ */
let cache = {
  enabled: true,
  profile: PRESETS[0],
  siteMap: {},
  generation: Date.now(),
  managed: null,
  locked: false,
  identities: [],
  rotation: { mode: 'off', intervalMinutes: 30, pinned: [] }
};

/** Which identity each tab is currently wearing. */
const tabIdentities = new Map();
const tabIdentityProfiles = new Map();
let lastRotationAt = Date.now();

const stats = { appliedTabs: 0, lastApplied: 0 };

const AUDIT_KEY = 'veilAudit';
const AUDIT_LIMIT = 500;

/**
 * Local audit trail. Nothing is ever sent off the machine: the log lives
 * in extension storage and is exported by the user.
 */
async function audit(type, detail) {
  try {
    const items = await storageGet([AUDIT_KEY]);
    const log = Array.isArray(items[AUDIT_KEY]) ? items[AUDIT_KEY].slice() : [];
    log.push({ t: Date.now(), type: String(type), detail: detail === undefined ? null : detail });
    while (log.length > AUDIT_LIMIT) log.shift();
    await storageSet({ [AUDIT_KEY]: log });
  } catch (e) { /* ignore */ }
}

/**
 * An administrator can lock the extension down through the managed
 * storage area (Chrome enterprise policy, Firefox policies.json).
 */
async function loadManaged() {
  try {
    if (!api.storage || !api.storage.managed) return null;
    const items = await new Promise((resolve) => {
      try {
        const r = api.storage.managed.get(null, (res) => resolve(res || {}));
        if (r && typeof r.then === 'function') r.then(resolve).catch(() => resolve({}));
      } catch (e) { resolve({}); }
    });
    return items && items.veilManaged ? items.veilManaged : null;
  } catch (e) { return null; }
}

/** The engine family of the browser that is actually running. */
function detectRealEngine() {
  const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
  if (/Firefox\/|Gecko\/20100101/.test(ua)) return 'gecko';
  if (/Edg\/|OPR\/|Chrome\/|Chromium\//.test(ua)) return 'blink';
  if (/Safari\//.test(ua)) return 'webkit';
  return 'unknown';
}

/**
 * What a network scanner can still see, stated honestly.
 */
function exposureReport() {
  const p = cache.profile || {};
  const claimed = engineFor(p.browser);
  const real = detectRealEngine();
  const mismatch = real !== 'unknown' && claimed !== real;
  const proxy = p.proxy || {};
  const proxyOn = !!(proxy.enabled && proxy.host);
  const notes = [];

  if (mismatch) {
    notes.push('The profile claims a ' + claimed + ' browser while this browser is ' + real +
      '. The TLS/ALPN handshake belongs to the real engine and no extension can rewrite it, ' +
      'so a network scanner sees the contradiction. Claim the browser you actually run.');
  }
  if (!proxyOn) {
    notes.push('No proxy is configured: the real IP address reaches every site.');
  } else if (proxy.scheme === 'socks5') {
    notes.push('SOCKS5: the proxy resolves the host names, so there is no DNS leak.');
  } else {
    notes.push('HTTP proxy: the proxy sees every host name; HTTPS itself stays end-to-end encrypted.');
  }
  notes.push('The Alt-Svc header is stripped, so the browser never upgrades an origin to HTTP/3: one transport, one TLS story.');
  notes.push('The TLS certificate and the TCP/IP stack (TTL, window size) still belong to the real machine.');

  return {
    claimedEngine: claimed,
    realEngine: real,
    engineMismatch: mismatch,
    quicDisabled: true,
    proxy: {
      enabled: proxyOn,
      scheme: proxy.scheme || null,
      host: proxy.host || null,
      port: proxy.port || null,
      dnsViaProxy: proxyOn && proxy.scheme === 'socks5'
    },
    managed: !!cache.managed,
    locked: !!cache.locked,
    notes
  };
}

/* ------------------------------------------------------------------ *
 * Storage helpers
 * ------------------------------------------------------------------ */
function storageGet(keys) {
  return new Promise((resolve) => {
    try {
      const result = api.storage.local.get(keys, (items) => resolve(items || {}));
      if (result && typeof result.then === 'function') result.then(resolve).catch(() => resolve({}));
    } catch (e) {
      resolve({});
    }
  });
}

function storageSet(items) {
  return new Promise((resolve) => {
    try {
      const result = api.storage.local.set(items, () => resolve(true));
      if (result && typeof result.then === 'function') result.then(() => resolve(true)).catch(() => resolve(false));
    } catch (e) {
      resolve(false);
    }
  });
}

async function loadCache() {
  const items = await storageGet([
    STORAGE.enabled, STORAGE.profile, STORAGE.siteMap, STORAGE.identities, STORAGE.rotation
  ]);
  cache.identities = Array.isArray(items[STORAGE.identities]) ? items[STORAGE.identities] : [];
  cache.rotation = Object.assign(
    { mode: 'off', intervalMinutes: 30, pinned: [] },
    items[STORAGE.rotation] || {}
  );
  const managed = await loadManaged();
  cache.managed = managed || null;
  cache.locked = !!(managed && managed.lockdown);
  if (managed && managed.profile && managed.profile.ua) {
    cache.profile = managed.profile;
    cache.enabled = managed.enabled !== false;
    cache.siteMap = items[STORAGE.siteMap] || {};
    return cache;
  }
  cache.enabled = items[STORAGE.enabled] !== false;
  cache.profile = items[STORAGE.profile] || PRESETS[0];
  cache.siteMap = items[STORAGE.siteMap] || {};
  if (!cache.profile || !cache.profile.ua) cache.profile = PRESETS[0];
  return cache;
}

async function saveProfile(profile, extra = {}) {
  if (cache.locked) {
    await audit('blocked', 'profile change refused: the extension is managed by policy');
    return cache.generation;
  }
  cache.profile = profile;
  cache.generation = Date.now();
  await storageSet({ [STORAGE.profile]: profile, [STORAGE.enabled]: cache.enabled, ...extra });
  await applyEverything();
  await audit('profile', {
    id: profile.id, name: profile.name, browser: profile.browser, os: profile.os
  });
  return cache.generation;
}

/* ------------------------------------------------------------------ *
 * Profile resolution (per-site overrides)
 * ------------------------------------------------------------------ */
function profileForHost(hostname) {
  if (!hostname) return cache.profile;
  const host = String(hostname).toLowerCase();
  const entries = Object.entries(cache.siteMap || {});
  for (const [domain, profileId] of entries) {
    if (!domain) continue;
    if (host === domain || host.endsWith('.' + domain)) {
      if (cache.profile && cache.profile.id === profileId) return cache.profile;
      const preset = PRESETS.find((p) => p.id === profileId);
      if (preset) return preset;
    }
  }
  return cache.profile;
}

/**
 * Pick the identity a tab wears.
 *
 * Guarded by design: a pinned site always keeps the main profile, the
 * mode can be switched off completely, and every switch is written to
 * the audit trail.
 */
function pickIdentity(baseProfile, hostname, tabId) {
  const rot = cache.rotation || { mode: 'off' };
  const pool = Array.isArray(cache.identities) ? cache.identities : [];
  if (!rot.mode || rot.mode === 'off' || !pool.length) return baseProfile;

  const host = String(hostname || '').toLowerCase();
  const pinned = Array.isArray(rot.pinned) ? rot.pinned : [];
  for (const domain of pinned) {
    if (!domain) continue;
    if (host === domain || host.endsWith('.' + domain)) return baseProfile;
  }

  function randomIdentity() {
    const p = pool[Math.floor(Math.random() * pool.length)];
    return p && p.ua ? p : baseProfile;
  }

  if (rot.mode === 'perTab') {
    if (!tabIdentityProfiles.has(tabId)) {
      const chosen = randomIdentity();
      tabIdentityProfiles.set(tabId, chosen);
      tabIdentities.set(tabId, 'tab:' + tabId);
      audit('identity', { mode: 'perTab', tabId, identity: chosen.name });
    }
    return tabIdentityProfiles.get(tabId) || baseProfile;
  }

  if (rot.mode === 'perSite') {
    const key = 'site:' + host;
    if (tabIdentities.get(tabId) !== key) {
      const chosen = randomIdentity();
      tabIdentities.set(tabId, key);
      tabIdentityProfiles.set(tabId, chosen);
      audit('identity', { mode: 'perSite', host, identity: chosen.name });
    }
    return tabIdentityProfiles.get(tabId) || baseProfile;
  }

  if (rot.mode === 'interval') {
    const minutes = Math.max(1, Number(rot.intervalMinutes) || 30);
    if (Date.now() - lastRotationAt > minutes * 60000) {
      lastRotationAt = Date.now();
      tabIdentities.clear();
      tabIdentityProfiles.clear();
      const chosen = randomIdentity();
      tabIdentityProfiles.set(tabId, chosen);
      audit('identity', { mode: 'interval', identity: chosen.name });
    }
    return tabIdentityProfiles.get(tabId) || baseProfile;
  }

  return baseProfile;
}

function buildConfig(hostname, tabId) {
  const profile = profileForHost(hostname);
  const identity = pickIdentity(profile, hostname, tabId);
  return {
    enabled: cache.enabled !== false,
    profile: identity,
    generation: cache.generation
  };
}

/* ------------------------------------------------------------------ *
 * Network layer: request headers via declarativeNetRequest
 * ------------------------------------------------------------------ */
const DNR_RULE_ID = 1;
const DNR_TAB_RULE_BASE = 500000;

const DNR_RESOURCE_TYPES = [
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'other',
  'webtransport', 'webbundle'
];

function headerRules(profile) {
  const p = profile;
  const chromium = p.browser === 'chrome' || p.browser === 'edge' || p.browser === 'brave' || p.browser === 'opera';
  const requestHeaders = [];

  if (p.flags && p.flags.spoofUA) {
    requestHeaders.push({ header: 'user-agent', operation: 'set', value: p.ua });
  }

  if (chromium) {
    const brands = p.uaData && p.uaData.brands ? p.uaData.brands : [];
    requestHeaders.push({ header: 'sec-ch-ua', operation: 'set', value: serializeBrands(brands) });
    requestHeaders.push({
      header: 'sec-ch-ua-full-version-list',
      operation: 'set',
      value: serializeBrands((p.uaData && p.uaData.fullVersionList) || brands)
    });
    requestHeaders.push({
      header: 'sec-ch-ua-full-version',
      operation: 'set',
      value: p.fullVersion || ''
    });
    requestHeaders.push({
      header: 'sec-ch-ua-platform',
      operation: 'set',
      value: `"${(p.uaData && p.uaData.platform) || ''}"`
    });
    if (p.uaData && p.uaData.platformVersion) {
      requestHeaders.push({
        header: 'sec-ch-ua-platform-version',
        operation: 'set',
        value: `"${p.uaData.platformVersion}"`
      });
    } else {
      requestHeaders.push({ header: 'sec-ch-ua-platform-version', operation: 'remove' });
    }
    requestHeaders.push({
      header: 'sec-ch-ua-mobile',
      operation: 'set',
      value: p.uaData && p.uaData.mobile ? '?1' : '?0'
    });
    if (p.uaData && p.uaData.architecture) {
      requestHeaders.push({ header: 'sec-ch-ua-arch', operation: 'set', value: `"${p.uaData.architecture}"` });
    }
    if (p.uaData && p.uaData.bitness) {
      requestHeaders.push({ header: 'sec-ch-ua-bitness', operation: 'set', value: `"${p.uaData.bitness}"` });
    }
    if (p.uaData && p.uaData.mobile && p.uaData.model) {
      requestHeaders.push({ header: 'sec-ch-ua-model', operation: 'set', value: `"${p.uaData.model}"` });
    } else {
      requestHeaders.push({ header: 'sec-ch-ua-model', operation: 'remove' });
    }
  } else {
    // Safari / Firefox do not send UA client hints at all.
    ['sec-ch-ua', 'sec-ch-ua-full-version', 'sec-ch-ua-full-version-list', 'sec-ch-ua-platform',
      'sec-ch-ua-platform-version', 'sec-ch-ua-mobile', 'sec-ch-ua-arch', 'sec-ch-ua-bitness',
      'sec-ch-ua-model', 'sec-ch-ua-wow'].forEach((h) => {
      requestHeaders.push({ header: h, operation: 'remove' });
    });
  }

  // The Ads Topics header carries a random per-profile id for the ad
  // tracking topic. It belongs to the real browser, not to the claimed
  // device, so it never leaves the machine.
  requestHeaders.push({ header: 'topic', operation: 'remove' });

  if (chromium) {
    // Chrome only sends the privacy toggles when the user switched them on.
    requestHeaders.push({ header: 'dnt', operation: 'remove' });
    requestHeaders.push({ header: 'sec-gpc', operation: 'remove' });

    const formFactors = (p.uaData && p.uaData.formFactors) || ['Desktop'];
    requestHeaders.push({
      header: 'sec-ch-ua-form-factors',
      operation: 'set',
      value: '"' + formFactors.join(', ') + '"'
    });

    // The user-preference hints have to agree with the values the page sees
    // through matchMedia, otherwise the two layers contradict each other.
    const appearance = p.appearance || {};
    requestHeaders.push({
      header: 'sec-ch-prefers-color-scheme',
      operation: 'set',
      value: '"' + (appearance['prefers-color-scheme'] || 'light') + '"'
    });
    requestHeaders.push({
      header: 'sec-ch-prefers-reduced-motion',
      operation: 'set',
      value: '"' + (appearance['prefers-reduced-motion'] || 'no-preference') + '"'
    });
  } else if (p.browser === 'firefox') {
    // Firefox 135 dropped DNT and signals Global Privacy Control instead.
    requestHeaders.push({ header: 'sec-gpc', operation: 'set', value: '1' });
    requestHeaders.push({ header: 'dnt', operation: 'remove' });
  } else {
    // Safari sends neither DNT nor GPC.
    requestHeaders.push({ header: 'dnt', operation: 'remove' });
    requestHeaders.push({ header: 'sec-gpc', operation: 'remove' });
  }

  return requestHeaders;
}

/**
 * A tab that wears a different identity needs its own header rule, scoped
 * by tab id. Rules with a higher priority win over the default one.
 */
async function applyTabHeaderRule(tabId, profile) {
  if (!tabId || !profile) return;
  const ruleId = DNR_TAB_RULE_BASE + tabId;
  const requestHeaders = headerRules(profile);
  if (!requestHeaders.length) return;
  try {
    await new Promise((resolve, reject) => {
      // NOTE: a rule that is scoped to a tab is only allowed in the
      // session rule set - Chrome rejects "tabIds" in a dynamic rule.
      api.declarativeNetRequest.updateSessionRules(
        {
          removeRuleIds: [ruleId],
          addRules: [{
            id: ruleId,
            priority: 2,
            action: { type: 'modifyHeaders', requestHeaders },
            condition: { urlFilter: '*', tabIds: [tabId], resourceTypes: DNR_RESOURCE_TYPES }
          }]
        },
        () => {
          const err = api.declarativeNetRequest.lastError;
          if (err) reject(new Error(err.message));
          else resolve();
        }
      );
    });
  } catch (e) { console.warn('[Veil] tab rule failed:', e && e.message); }
}

async function clearTabHeaderRule(tabId) {
  if (!tabId) return;
  try {
    await new Promise((resolve) => {
      api.declarativeNetRequest.updateSessionRules(
        { removeRuleIds: [DNR_TAB_RULE_BASE + tabId] },
        () => { void api.declarativeNetRequest.lastError; resolve(); }
      );
    });
  } catch (e) { /* ignore */ }
}

async function applyHeaderRules(profile) {
  const requestHeaders = headerRules(profile);
  const rules = [];
  if (requestHeaders.length) {
    rules.push({
      id: DNR_RULE_ID,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders,
        responseHeaders: [
          // Alt-Svc is how a site tells the browser "come back over HTTP/3".
          // HTTP/3 runs on QUIC, which has its own TLS fingerprint and can
          // travel around an HTTP proxy, so the advertisement is removed.
          { header: 'alt-svc', operation: 'remove' },
          // The server may not ask for more client hints than we control.
          { header: 'accept-ch', operation: 'remove' },
          { header: 'critical-ch', operation: 'remove' },
          // Network error reports would be sent to a third party.
          { header: 'nel', operation: 'remove' },
          { header: 'report-to', operation: 'remove' },
          { header: 'reporting-endpoints', operation: 'remove' }
        ]
      },
      condition: {
        // '*' matches every URL the extension has host permission for.
        // ('||http' would only match hosts literally starting with "http".)
        urlFilter: '*',
        resourceTypes: DNR_RESOURCE_TYPES
      }
    });
  }

  try {
    await new Promise((resolve, reject) => {
      api.declarativeNetRequest.updateDynamicRules(
        { removeRuleIds: [DNR_RULE_ID], addRules: rules },
        () => {
          const err = api.declarativeNetRequest.lastError;
          if (err) reject(new Error(err.message));
          else resolve();
        }
      );
    });
  } catch (e) {
    console.warn('[Veil] header rules failed:', e && e.message);
    stats.lastError = 'Header rules: ' + String(e && e.message);
    return;
  }
  stats.lastError = '';
}

/* ------------------------------------------------------------------ *
 * Network layer: proxy (this is what actually hides the IP)
 *
 * Chrome and Firefox want completely different shapes here, and Chrome
 * rejects a string for `bypassList` (it must be an array) — a rejected
 * config means the proxy silently never applies and the real IP leaks.
 * ------------------------------------------------------------------ */
// Chrome 148+ also exposes a `browser.*` namespace, so `typeof browser` does
// not identify Firefox. runtime.getBrowserInfo() is Firefox-only.
const IS_FIREFOX = typeof browser !== 'undefined' && browser.runtime &&
  typeof browser.runtime.getBrowserInfo === 'function';

function normalizeScheme(scheme) {
  const s = String(scheme || 'socks5').toLowerCase();
  if (s === 'socks' || s === 'socks5') return 'socks5';
  if (s === 'socks4') return 'socks4';
  if (s === 'https') return 'https';
  if (s === 'quic') return 'quic';
  return 'http';
}

function splitBypass(value) {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  return String(value || '')
    .split(/[,\s]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function defaultPortFor(scheme) {
  switch (scheme) {
    case 'http': return 80;
    case 'https': return 443;
    case 'socks4':
    case 'socks5': return 1080;
    default: return 1080;
  }
}

async function readEffectiveProxy() {
  try {
    const result = await new Promise((resolve) => {
      api.proxy.settings.get({ incognito: false }, (cfg) => resolve(cfg));
    });
    // Chrome hands back the ChromeSetting wrapper ({value, levelOfControl}),
    // Firefox hands back the config itself.
    const cfg = (result && result.value) ? result.value : (result || {});
    const rules = cfg.rules || {};
    const sp = rules.singleProxy || {};
    return {
      mode: cfg.mode || 'unknown',
      scheme: sp.scheme || null,
      host: sp.host || null,
      port: sp.port || null,
      bypass: rules.bypassList || null
    };
  } catch (e) {
    return { mode: 'unknown', error: String(e && e.message) };
  }
}

async function applyProxy(profile) {
  const proxy = (profile && profile.proxy) || {};
  if (!proxy.enabled || !proxy.host || !String(proxy.host).trim()) {
    try {
      await new Promise((resolve) => {
        api.proxy.settings.clear({ scope: 'regular' }, () => resolve());
      });
      stats.proxy = { enabled: false, mode: 'direct' };
      stats.lastError = '';
      await audit('proxy', { enabled: false });
      return { ok: true, cleared: true };
    } catch (e) {
      stats.lastError = 'Proxy: ' + String(e && e.message);
      return { ok: false, error: stats.lastError };
    }
  }

  const scheme = normalizeScheme(proxy.scheme);
  const host = String(proxy.host).trim();
  const port = Number(proxy.port) || defaultPortFor(scheme);
  const bypass = splitBypass(proxy.bypassList);

  try {
    if (IS_FIREFOX) {
      const value = { proxyType: 'manual' };
      if (scheme === 'socks5' || scheme === 'socks4') {
        value.socks = host;
        value.socksVersion = scheme === 'socks4' ? 4 : 5;
        value.proxyDNS = scheme === 'socks5';
      } else {
        value.http = `http://${host}:${port}`;
        value.ssl = `http://${host}:${port}`;
      }
      if (bypass.length) value.passthrough = bypass.join(', ');
      await api.proxy.settings.set({ value });
    } else {
      const value = {
        mode: 'fixed_servers',
        rules: {
          // NOTE: Chrome requires bypassList to be an array — passing a
          // string makes the whole rule invalid and the proxy never applies.
          singleProxy: { scheme, host, port },
          bypassList: bypass
        }
      };
      await new Promise((resolve, reject) => {
        api.proxy.settings.set({ value, scope: 'regular' }, () => {
          const err = api.proxy.lastError;
          if (err) reject(new Error(err.message));
          else resolve();
        });
      });
    }
    stats.proxy = { enabled: true, scheme, host, port, bypass };
    stats.lastError = '';
    await audit('proxy', { enabled: true, scheme, host, port });
    return { ok: true, cleared: false, scheme, host, port };
  } catch (e) {
    console.warn('[Veil] proxy failed:', e && e.message);
    stats.lastError = 'Proxy: ' + String(e && e.message);
    stats.proxy = { enabled: false, error: stats.lastError };
    await audit('proxy-error', stats.lastError);
    return { ok: false, error: stats.lastError };
  }
}

/* ------------------------------------------------------------------ *
 * Network layer: WebRTC IP leak + real geolocation leak
 * ------------------------------------------------------------------ */
async function applyPrivacy(profile) {
  const proxyOn = !!(profile && profile.proxy && profile.proxy.enabled && profile.proxy.host);
  const on = proxyOn || !!(profile && profile.flags && profile.flags.spoofWebRTC);
  try {
    if (api.privacy && api.privacy.network && api.privacy.network.webRTCIPHandlingPolicy) {
      await new Promise((resolve) => {
        api.privacy.network.webRTCIPHandlingPolicy.set(
          { value: on ? 'disable_non_proxied_udp' : 'default' },
          () => resolve()
        );
      });
    }
  } catch (e) { /* ignore */ }

  // DNS prefetch and preconnect resolve host names outside the proxy.
  try {
    if (api.privacy && api.privacy.network && api.privacy.network.networkPredictionEnabled) {
      await new Promise((resolve) => {
        api.privacy.network.networkPredictionEnabled.set({ value: false }, () => resolve());
      });
      stats.dnsPrefetchOff = true;
    }
  } catch (e) { /* not available in this browser */ }

  try {
    if (api.contentSettings && api.contentSettings.geolocation) {
      const spoofGeo = !!(profile && profile.flags && profile.flags.spoofGeo && profile.geolocation && profile.geolocation.enabled);
      await new Promise((resolve) => {
        api.contentSettings.geolocation.set(
          { primaryPattern: '<all_urls>', setting: spoofGeo ? 'block' : 'prompt' },
          () => resolve()
        );
      });
    }
  } catch (e) { /* ignore */ }
}

/* ------------------------------------------------------------------ *
 * Delivery of the profile into pages
 * ------------------------------------------------------------------ */
/**
 * Tell every open page to re-read its profile.
 *
 * The worker never injects anything into a page's world: the bridge in
 * each frame asks the worker for the profile of its own host, so
 * per-site overrides keep working and nothing is written into the page
 * from the outside.
 */
async function pushToAllTabs() {
  let tabs = [];
  try {
    tabs = await new Promise((resolve) => api.tabs.query({}, (t) => resolve(t || [])));
  } catch (e) { tabs = []; }
  await Promise.all(
    tabs
      .filter((t) => t.id && /^https?:/.test(t.url || ''))
      .map((t) => new Promise((resolve) => {
        // NOTE: chrome.runtime.sendMessage never reaches content scripts -
        // only chrome.tabs.sendMessage does. That was the reason a profile
        // switch updated the request headers but not the page.
        try {
          api.tabs.sendMessage(t.id, { type: 'veil:refresh' }, () => {
            void api.tabs.lastError;
            resolve();
          });
        } catch (e) { resolve(); }
      }))
  );
}

function safeHost(url) {
  try { return new URL(url).hostname; } catch (e) { return ''; }
}

/* ------------------------------------------------------------------ *
 * Apply everything
 * ------------------------------------------------------------------ */
async function applyEverything() {
  await applyHeaderRules(cache.profile);
  await applyProxy(cache.profile);
  await applyPrivacy(cache.profile);
  await pushToAllTabs();
  await publishStatus();
}

/**
 * A small, machine-readable snapshot of the worker's state. The options
 * page and the test harness read it from storage.
 */
async function publishStatus() {
  try {
    await storageSet({
      veilStatus: {
        at: Date.now(),
        enabled: cache.enabled !== false,
        appliedTabs: stats.appliedTabs,
        lastApplied: stats.lastApplied,
        altSvcStripped: true,
        proxy: stats.proxy || null,
        exposure: exposureReport(),
        managed: !!cache.managed,
        locked: !!cache.locked
      }
    });
  } catch (e) { /* ignore */ }
}

/* ------------------------------------------------------------------ *
 * Context menu
 * ------------------------------------------------------------------ */
function buildMenu() {
  try {
    api.contextMenus.removeAll(() => {
      api.contextMenus.create({
        id: 'veil-submenu',
        title: 'Veil — device profile',
        contexts: ['page', 'action']
      }, () => { void api.contextMenus.lastError; });

      api.contextMenus.create({
        id: 'veil-use-default',
        parentId: 'veil-submenu',
        title: 'Use the default profile on this site',
        contexts: ['page', 'action']
      }, () => { void api.contextMenus.lastError; });

      PRESETS.forEach((p) => {
        api.contextMenus.create({
          id: 'veil-profile-' + p.id,
          parentId: 'veil-submenu',
          title: p.name,
          contexts: ['page', 'action']
        }, () => { void api.contextMenus.lastError; });
      });
    });
  } catch (e) { /* ignore */ }
}

/* ------------------------------------------------------------------ *
 * Event wiring
 * ------------------------------------------------------------------ */
if (api.proxy && api.proxy.onProxyError) {
  api.proxy.onProxyError.addListener((details) => {
    const msg = 'Proxy error: ' + (details && details.error ? details.error : 'unknown');
    stats.lastError = msg;
    stats.proxyError = msg;
    console.warn('[Veil]', msg);
  });
}

api.runtime.onInstalled.addListener(async (details) => {
  await loadCache();
  if (details && details.reason === 'install') {
    await storageSet({ [STORAGE.enabled]: true, [STORAGE.profile]: cache.profile, [STORAGE.siteMap]: {} });
  }
  await applyEverything();
  buildMenu();
});

api.runtime.onStartup.addListener(async () => {
  await loadCache();
  await applyEverything();
});

api.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local') return;
  if (changes[STORAGE.profile]) cache.profile = changes[STORAGE.profile].newValue || cache.profile;
  if (changes[STORAGE.enabled]) cache.enabled = changes[STORAGE.enabled].newValue !== false;
  if (changes[STORAGE.siteMap]) cache.siteMap = changes[STORAGE.siteMap].newValue || {};
  if (changes[STORAGE.identities]) cache.identities = changes[STORAGE.identities].newValue || [];
  if (changes[STORAGE.rotation]) {
    cache.rotation = Object.assign(
      { mode: 'off', intervalMinutes: 30, pinned: [] },
      changes[STORAGE.rotation].newValue || {}
    );
    tabIdentities.clear();
    tabIdentityProfiles.clear();
  }
  if (changes[STORAGE.profile] || changes[STORAGE.enabled] || changes[STORAGE.siteMap] ||
      changes[STORAGE.identities] || changes[STORAGE.rotation]) {
    cache.generation = Date.now();
    await applyEverything();
  }
});

// Delivery happens in the page itself: the bridge content script runs at
// document_start, negotiates a random channel with the engine and asks
// for the profile. The worker is never injected into a page.

api.tabs.onRemoved.addListener(async (tabId) => {
  stats.appliedTabs = 0;
  tabIdentities.delete(tabId);
  tabIdentityProfiles.delete(tabId);
  await clearTabHeaderRule(tabId);
});

api.contextMenus.onClicked.addListener(async (info, tab) => {
  const id = info.menuItemId;
  if (!id || !tab || !tab.url) return;
  const host = safeHost(tab.url);
  if (id === 'veil-use-default') {
    const siteMap = { ...cache.siteMap };
    delete siteMap[host];
    cache.siteMap = siteMap;
    await storageSet({ [STORAGE.siteMap]: siteMap });
    return;
  }
  if (id.startsWith('veil-profile-')) {
    const profileId = id.replace('veil-profile-', '');
    const siteMap = { ...cache.siteMap, [host]: profileId };
    cache.siteMap = siteMap;
    await storageSet({ [STORAGE.siteMap]: siteMap });
  }
});

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Keep the message port open: the answers below are sent after an await,
  // and Chrome closes the port as soon as a listener returns without
  // returning true. Without this the pages fell back to reading the
  // storage directly and the worker never heard back from anyone.
  (async () => {
    switch (msg && msg.type) {
      case 'veil:configFor': {
        await loadCache();
        const tabId = sender && sender.tab ? sender.tab.id : null;
        const cfg = buildConfig(msg.hostname, tabId);
        // A tab that wears another identity needs its own header rule.
        if (tabId && cfg.profile && cfg.profile.id !== cache.profile.id) {
          await applyTabHeaderRule(tabId, cfg.profile);
        }
        sendResponse(cfg);
        break;
      }
      case 'veil:applied': {
        stats.appliedTabs += 1;
        stats.lastApplied = Date.now();
        sendResponse({ ok: true });
        await publishStatus();
        break;
      }
      case 'veil:exposure': {
        await loadCache();
        sendResponse(exposureReport());
        break;
      }
      case 'veil:rotation': {
        await loadCache();
        sendResponse({
          rotation: cache.rotation,
          identities: (cache.identities || []).map((p) => ({
            id: p.id, name: p.name, browser: p.browser, os: p.os, model: p.model || ''
          }))
        });
        break;
      }
      case 'veil:rotation:set': {
        if (cache.locked) { sendResponse({ ok: false, locked: true }); break; }
        cache.rotation = {
          mode: String((msg.rotation && msg.rotation.mode) || 'off'),
          intervalMinutes: Math.max(1, Number(msg.rotation && msg.rotation.intervalMinutes) || 30),
          pinned: Array.isArray(msg.rotation && msg.rotation.pinned) ? msg.rotation.pinned : []
        };
        tabIdentities.clear();
        tabIdentityProfiles.clear();
        lastRotationAt = Date.now();
        await storageSet({ [STORAGE.rotation]: cache.rotation });
        await audit('rotation', cache.rotation);
        await applyEverything();
        sendResponse({ ok: true, rotation: cache.rotation });
        break;
      }
      case 'veil:identities:add': {
        if (cache.locked) { sendResponse({ ok: false, locked: true }); break; }
        const incoming = msg.profile && msg.profile.ua ? msg.profile : null;
        if (!incoming) { sendResponse({ ok: false }); break; }
        const list = Array.isArray(cache.identities) ? cache.identities.slice() : [];
        if (!list.find((x) => x.id === incoming.id)) list.push(incoming);
        cache.identities = list;
        await storageSet({ [STORAGE.identities]: list });
        await audit('identity-added', { id: incoming.id, name: incoming.name });
        sendResponse({ ok: true, count: list.length });
        break;
      }
      case 'veil:identities:remove': {
        if (cache.locked) { sendResponse({ ok: false, locked: true }); break; }
        cache.identities = (cache.identities || []).filter((x) => x.id !== msg.id);
        await storageSet({ [STORAGE.identities]: cache.identities });
        await audit('identity-removed', { id: msg.id });
        sendResponse({ ok: true, count: cache.identities.length });
        break;
      }
      case 'veil:audit': {
        const items = await storageGet([AUDIT_KEY]);
        const entries = Array.isArray(items[AUDIT_KEY]) ? items[AUDIT_KEY] : [];
        sendResponse({ entries, limit: AUDIT_LIMIT });
        break;
      }
      case 'veil:auditClear': {
        await storageSet({ [AUDIT_KEY]: [] });
        sendResponse({ ok: true });
        break;
      }
      case 'veil:managed': {
        await loadCache();
        sendResponse({ managed: cache.managed || null, locked: !!cache.locked });
        break;
      }
      case 'veil:getState': {
        await loadCache();
        sendResponse({
          enabled: cache.enabled,
          profile: cache.profile,
          presets: PRESETS.map((p) => ({ id: p.id, name: p.name })),
          siteMap: cache.siteMap,
          generation: cache.generation,
          proxy: stats.proxy || null,
          effectiveProxy: await readEffectiveProxy(),
          exposure: exposureReport(),
          managed: cache.managed || null,
          locked: !!cache.locked,
          stats
        });
        break;
      }
      case 'veil:setEnabled': {
        if (cache.locked) {
          await audit('blocked', 'enable/disable refused: the extension is managed by policy');
          sendResponse({ ok: false, locked: true });
          break;
        }
        cache.enabled = !!msg.enabled;
        cache.generation = Date.now();
        await storageSet({ [STORAGE.enabled]: cache.enabled });
        await applyEverything();
        await audit('enabled', { enabled: cache.enabled });
        sendResponse({ ok: true, enabled: cache.enabled });
        break;
      }
      case 'veil:saveProfile': {
        const profile = msg.profile && msg.profile.ua ? msg.profile : syncProfile(emptyProfile(msg.profile || {}));
        const generation = await saveProfile(profile);
        sendResponse({ ok: true, generation, profile });
        break;
      }
      case 'veil:randomize': {
        const profile = randomProfile(msg.seed || Date.now());
        const generation = await saveProfile(profile);
        sendResponse({ ok: true, generation, profile });
        break;
      }
      case 'veil:matchDevice': {
        const profile = matchCurrentDevice();
        const generation = await saveProfile(profile);
        sendResponse({ ok: true, generation, profile });
        break;
      }
      case 'veil:setSiteProfile': {
        const siteMap = { ...cache.siteMap };
        if (msg.profileId) siteMap[msg.hostname] = msg.profileId;
        else delete siteMap[msg.hostname];
        cache.siteMap = siteMap;
        cache.generation = Date.now();
        await storageSet({ [STORAGE.siteMap]: siteMap });
        await applyEverything();
        sendResponse({ ok: true, siteMap });
        break;
      }
      case 'veil:applyNow': {
        await loadCache();
        await applyEverything();
        sendResponse({ ok: true });
        break;
      }
      default:
        sendResponse({ ok: false });
    }
  })().catch((e) => {
    sendResponse({ ok: false, error: String(e && e.message) });
  });
  return true; // async response
});

/* ------------------------------------------------------------------ *
 * Boot
 * ------------------------------------------------------------------ */
(async () => {
  await loadCache();
  await applyEverything();
  buildMenu();
})();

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
  serializeBrands
} from '../lib/profiles.js';

const api = typeof browser !== 'undefined' && browser.runtime ? browser : chrome;

/* ------------------------------------------------------------------ *
 * State
 * ------------------------------------------------------------------ */
let cache = {
  enabled: true,
  profile: PRESETS[0],
  siteMap: {},
  generation: Date.now()
};

const stats = { appliedTabs: 0, lastApplied: 0 };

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
  const items = await storageGet([STORAGE.enabled, STORAGE.profile, STORAGE.siteMap]);
  cache.enabled = items[STORAGE.enabled] !== false;
  cache.profile = items[STORAGE.profile] || PRESETS[0];
  cache.siteMap = items[STORAGE.siteMap] || {};
  if (!cache.profile || !cache.profile.ua) cache.profile = PRESETS[0];
  return cache;
}

async function saveProfile(profile, extra = {}) {
  cache.profile = profile;
  cache.generation = Date.now();
  await storageSet({ [STORAGE.profile]: profile, [STORAGE.enabled]: cache.enabled, ...extra });
  await applyEverything();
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

function buildConfig(hostname) {
  const profile = profileForHost(hostname);
  return {
    enabled: cache.enabled !== false,
    profile,
    generation: cache.generation
  };
}

/* ------------------------------------------------------------------ *
 * Network layer: request headers via declarativeNetRequest
 * ------------------------------------------------------------------ */
const DNR_RULE_ID = 1;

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

async function applyHeaderRules(profile) {
  const requestHeaders = headerRules(profile);
  const rules = [];
  if (requestHeaders.length) {
    rules.push({
      id: DNR_RULE_ID,
      priority: 1,
      action: { type: 'modifyHeaders', requestHeaders },
      condition: {
        // '*' matches every URL the extension has host permission for.
        // ('||http' would only match hosts literally starting with "http".)
        urlFilter: '*',
        resourceTypes: [
          'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
          'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'other',
          'webtransport', 'webbundle'
        ]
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
    return { ok: true, cleared: false, scheme, host, port };
  } catch (e) {
    console.warn('[Veil] proxy failed:', e && e.message);
    stats.lastError = 'Proxy: ' + String(e && e.message);
    stats.proxy = { enabled: false, error: stats.lastError };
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
/** Self-contained function executed inside the page's MAIN world. */
function applyConfigInPage(json) {
  try {
    const engine = window[Symbol.for('veil.engine')];
    if (engine && typeof engine.setConfig === 'function') {
      engine.setConfig(json);
      return 'engine';
    }
  } catch (e) { /* ignore */ }
  try {
    document.dispatchEvent(new CustomEvent('veil:config', { detail: json }));
    return 'event';
  } catch (e) { /* ignore */ }
  return 'failed';
}

async function injectIntoFrame(tabId, frameId, hostname) {
  const payload = JSON.stringify(buildConfig(hostname));
  const target = frameId === undefined
    ? { tabId, allFrames: true }
    : { tabId, frameIds: [frameId] };
  try {
    await api.scripting.executeScript({
      target,
      world: 'MAIN',
      func: applyConfigInPage,
      args: [payload],
      injectImmediately: true
    });
    return true;
  } catch (e) {
    // Firefox < 128 does not know `injectImmediately`; retry without it.
    try {
      await api.scripting.executeScript({
        target,
        world: 'MAIN',
        func: applyConfigInPage,
        args: [payload]
      });
      return true;
    } catch (e2) {
      return false;
    }
  }
}

async function pushToAllTabs() {
  let tabs = [];
  try {
    tabs = await new Promise((resolve) => api.tabs.query({}, (t) => resolve(t || [])));
  } catch (e) {
    tabs = [];
  }
  await Promise.all(
    tabs
      .filter((t) => t.id && /^https?:/.test(t.url || ''))
      .map((t) => injectIntoFrame(t.id, undefined, safeHost(t.url)))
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
  if (changes[STORAGE.profile] || changes[STORAGE.enabled] || changes[STORAGE.siteMap]) {
    cache.generation = Date.now();
    await applyEverything();
  }
});

// Earliest possible delivery: right after a navigation commits, before the
// page's own scripts run.
if (api.webNavigation && api.webNavigation.onCommitted) {
  api.webNavigation.onCommitted.addListener(async (details) => {
    if (details.frameId !== 0) return;
    await loadCache();
    await injectIntoFrame(details.tabId, 0, details.url);
  });
}

api.tabs.onRemoved.addListener(() => { stats.appliedTabs = 0; });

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
  (async () => {
    switch (msg && msg.type) {
      case 'veil:configFor': {
        await loadCache();
        sendResponse(buildConfig(msg.hostname));
        break;
      }
      case 'veil:applied': {
        stats.appliedTabs += 1;
        stats.lastApplied = Date.now();
        sendResponse({ ok: true });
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
          stats
        });
        break;
      }
      case 'veil:setEnabled': {
        cache.enabled = !!msg.enabled;
        cache.generation = Date.now();
        await storageSet({ [STORAGE.enabled]: cache.enabled });
        await applyEverything();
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

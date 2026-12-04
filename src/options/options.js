/**
 * Veil — options page.
 *
 * Reads the active profile from the service worker, renders it, and writes
 * every change straight back. All edits go through the same profile model,
 * so the user agent, client hints and screen can never drift apart.
 */
import { PRESETS, TIMEZONES, DEFAULT_FLAGS, emptyProfile, syncProfile } from '../lib/profiles.js';
import { searchDevices, brands, deviceCount, kindCounts, deviceToProfile } from '../lib/catalog.js';

const api = typeof browser !== 'undefined' && browser.runtime ? browser : chrome;

const el = (id) => document.getElementById(id);

const TOGGLE_LABELS = {
  spoofUA: ['User agent & platform', 'navigator.userAgent, platform, vendor'],
  spoofUAData: ['Client hints', 'navigator.userAgentData, getHighEntropyValues'],
  spoofScreen: ['Screen & display', 'screen.*, devicePixelRatio, window size'],
  spoofCanvas: ['Canvas', '2D canvas read-back noise'],
  spoofWebGL: ['WebGL', 'GPU vendor, renderer, limits'],
  spoofAudio: ['WebAudio', 'audio buffer noise'],
  spoofTimezone: ['Timezone', 'Date, Intl, getTimezoneOffset'],
  spoofGeo: ['Geolocation', 'navigator.geolocation, permissions.query'],
  spoofWebRTC: ['WebRTC', 'ICE candidate addresses'],
  spoofFonts: ['Fonts', 'document.fonts.check'],
  spoofHardware: ['Hardware', 'cores, memory, touch points'],
  spoofConnection: ['Connection', 'rtt, downlink, effectiveType'],
  spoofBattery: ['Battery', 'navigator.getBattery'],
  spoofDevices: ['Media devices', 'enumerateDevices'],
  spoofPairedDevices: ['Paired devices', 'USB, HID, Bluetooth, serial lists'],
  spoofAppearance: ['Appearance', 'colour scheme, reduced motion, contrast'],
  spoofPosture: ['Posture & orientation', 'devicePosture, screen.orientation'],
  spoofMotion: ['Motion sensors', 'deviceorientation, devicemotion'],
  spoofPermissionState: ['Permission states', 'permissions.query reports prompt'],
  hideAuthenticator: ['Hide security key', 'platform authenticator, AAGUID'],
  spoofSpeech: ['Speech voices', 'speechSynthesis.getVoices'],
  spoofStorage: ['Storage quota', 'StorageManager.estimate'],
  spoofTiming: ['Timing jitter', 'performance.now() — can break timing-sensitive sites'],
  hideChrome: ['Hide window.chrome', 'for non-Chromium profiles'],
  hidePlugins: ['Replace plugin list', 'navigator.plugins / mimeTypes'],
  hideAutomation: ['Hide automation flag', 'navigator.webdriver'],
  blockWebRTC: ['Hard-block WebRTC', 'removes RTCPeerConnection entirely'],
  normalizeTiming: ['Normalise timer precision', 'quantises performance.now() / Date.now()']
};

let profile = null;
let enabled = true;
let saveTimer = null;

function send(message) {
  return new Promise((resolve) => {
    try {
      api.runtime.sendMessage(message, (res) => {
        void api.runtime.lastError;
        resolve(res);
      });
    } catch (e) {
      resolve(null);
    }
  });
}

function toast(text, isError) {
  let node = document.querySelector('.toast');
  if (!node) {
    node = document.createElement('div');
    node.className = 'toast';
    document.body.appendChild(node);
  }
  node.textContent = text;
  node.classList.toggle('err', !!isError);
  node.classList.add('show');
  clearTimeout(node._t);
  node._t = setTimeout(() => node.classList.remove('show'), 2200);
}

/* ------------------------------------------------------------------ *
 * Rendering
 * ------------------------------------------------------------------ */
function renderToggles() {
  const host = el('toggles');
  host.innerHTML = '';
  for (const [key, meta] of Object.entries(TOGGLE_LABELS)) {
    const wrap = document.createElement('label');
    wrap.className = 'toggle';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.dataset.flag = key;
    box.checked = !!(profile.flags && profile.flags[key] !== undefined
      ? profile.flags[key]
      : DEFAULT_FLAGS[key]);
    const text = document.createElement('span');
    text.innerHTML = `${meta[0]} <span class="tag">· ${meta[1]}</span>`;
    wrap.appendChild(box);
    wrap.appendChild(text);
    host.appendChild(wrap);
  }
  host.querySelectorAll('input[data-flag]').forEach((box) => {
    box.addEventListener('change', () => {
      profile.flags = profile.flags || {};
      profile.flags[box.dataset.flag] = box.checked;
      queueSave();
    });
  });
}

function renderProfile() {
  const p = profile;
  el('profileName').value = p.name || '';
  el('browser').value = p.browser || 'chrome';
  el('os').value = p.os || 'windows';
  el('model').value = p.model || '';
  el('ua').value = p.ua || '';
  el('secChUa').value = p.uaData && p.uaData.brands
    ? p.uaData.brands.map((b) => `"${b.brand}";v="${b.version}"`).join(', ')
    : '';
  el('chPlatform').value = (p.uaData && p.uaData.platform) || '';
  el('chModel').value = (p.uaData && p.uaData.model) || '';
  el('chPlatformVersion').value = (p.uaData && p.uaData.platformVersion) || '';
  el('screenWidth').value = p.screen.width;
  el('screenHeight').value = p.screen.height;
  el('screenAvailWidth').value = p.screen.availWidth;
  el('screenAvailHeight').value = p.screen.availHeight;
  el('dpr').value = p.screen.devicePixelRatio;
  el('cores').value = p.hardwareConcurrency;
  el('mem').value = p.deviceMemory;
  el('touch').value = p.maxTouchPoints;
  el('language').value = p.language || '';
  el('languages').value = (p.languages || []).join(', ');
  el('timezone').value = p.timezone || '';
  el('geoEnabled').value = String(!!p.geolocation.enabled);
  el('lat').value = p.geolocation.latitude;
  el('lon').value = p.geolocation.longitude;
  el('accuracy').value = p.geolocation.accuracy;
  el('blockWebRTC').value = String(!!(p.flags && p.flags.blockWebRTC));
  el('rtcEnabled').value = String(!!p.webRTC.enabled);
  el('rtcIp').value = p.webRTC.publicIp || '';
  el('proxyEnabled').value = String(!!p.proxy.enabled);
  el('proxyScheme').value = p.proxy.scheme || 'socks5';
  el('proxyHost').value = p.proxy.host || '';
  el('proxyPort').value = p.proxy.port || 0;
  el('proxyBypass').value = p.proxy.bypassList || '<local>';
  el('canvasStrength').value = p.canvas.strength;
  el('glVendor').value = p.webgl.vendor || '';
  el('glRenderer').value = p.webgl.renderer || '';
  renderToggles();
}

function renderStatus(state) {
  el('masterEnabled').checked = enabled;
  el('masterLabel').textContent = enabled ? 'Enabled' : 'Disabled';
  el('statusProfile').textContent = profile.name || '—';
  const proxy = profile.proxy && profile.proxy.enabled ? ` · via ${profile.proxy.scheme}://${profile.proxy.host}:${profile.proxy.port}` : ' · direct (real IP visible)';
  el('statusNet').textContent = `${profile.browser} ${profile.fullVersion ? profile.fullVersion.split('.')[0] : ''} · ${profile.os}${proxy}`;
  el('statusApplied').textContent = state && state.stats && state.stats.lastApplied
    ? new Date(state.stats.lastApplied).toLocaleTimeString()
    : 'not yet';
  const px = el('proxyState');
  if (px) {
    const eff = state.effectiveProxy || {};
    const cfg = profile.proxy || {};
    if (cfg.enabled && cfg.host) {
      px.textContent = `proxy: ${eff.mode || 'unknown'} → ${eff.scheme || cfg.scheme}://${eff.host || cfg.host}:${eff.port || cfg.port}` +
        (state.stats && state.stats.lastError ? '  |  ' + state.stats.lastError : '');
      px.className = 'proxystate ' + (eff.mode === 'fixed_servers' ? 'on' : 'err');
    } else {
      px.textContent = 'proxy: off — your real IP address is visible to every site you visit';
      px.className = 'proxystate err';
    }
  }
  const cons = el('consistency');
  if (cons) {
    const missing = [];
    const allowed = (profile.fonts && profile.fonts.allowed) || [];
    ['Calibri', 'Helvetica Neue', 'Roboto', 'DejaVu Sans', 'Menlo', 'Segoe UI', 'Arial', 'Times New Roman'].forEach((f) => {
      if (allowed.indexOf(f) === -1) return;
      try { if (!document.fonts.check('12px "' + f + '"')) missing.push(f); } catch (e) { /* ignore */ }
    });
    const gpu = (profile.webgl && profile.webgl.renderer) || '';
    const soft = /swiftshader|llvmpipe|software/i.test(gpu);
    if (soft) {
      cons.textContent = 'consistency: the claimed GPU is a software rasteriser — a server that renders and compares pixels can tell';
      cons.className = 'proxystate err';
    } else if (missing.length) {
      cons.textContent = 'consistency: this machine lacks ' + missing.join(', ') +
        ' — text drawn into a canvas will not match a real ' + profile.os + ' device';
      cons.className = 'proxystate err';
    } else {
      cons.textContent = 'consistency: fonts and GPU match the claimed ' + profile.os + ' device';
      cons.className = 'proxystate on';
    }
  }
  const err = state && state.stats && state.stats.lastError;
  const box = el('statusError');
  if (err) {
    box.textContent = err;
    box.classList.add('show');
  } else {
    box.classList.remove('show');
  }
}

function renderCatalogue() {
  const hint = el('catHint');
  const counts = kindCounts();
  if (hint) {
    hint.textContent = `${deviceCount().toLocaleString()} real devices — ${(counts.phone || 0).toLocaleString()} phones, ` +
      `${(counts.tablet || 0).toLocaleString()} tablets, ${(counts.desktop || 0).toLocaleString()} desktops.`;
  }
  const brandSel = el('deviceBrand');
  if (brandSel && brandSel.options.length <= 1) {
    brands().forEach((b) => {
      const o = document.createElement('option');
      o.value = b; o.textContent = b;
      brandSel.appendChild(o);
    });
  }
}

function renderResults() {
  const host = el('deviceResults');
  if (!host) return;
  const list = searchDevices(el('deviceSearch').value, {
    kind: el('deviceKind').value,
    brand: el('deviceBrand').value,
    limit: 80
  });
  host.innerHTML = '';
  if (!list.length) {
    host.innerHTML = '<div class="empty">No device matches that search.</div>';
    return;
  }
  list.forEach((d) => {
    const row = document.createElement('div');
    row.className = 'row-item';
    const label = document.createElement('span');
    label.className = 'm';
    label.textContent = (d.brand ? d.brand + ' ' : '') + d.name;
    const id = document.createElement('span');
    id.className = 'id';
    id.textContent = d.id;
    const sp = document.createElement('span');
    sp.className = 'sp';
    sp.textContent = `${d.width}×${d.height}@${d.dpr} · ${d.kind}${d.osVersion ? ' · v' + d.osVersion : ''}`;
    row.appendChild(label); row.appendChild(id); row.appendChild(sp);
    row.addEventListener('click', () => {
      profile = deviceToProfile(d, profile);
      renderProfile();
      el('presetSelect').value = '__custom__';
      queueSave();
      toast(`${label.textContent} applied`);
    });
    host.appendChild(row);
  });
}

function renderPresetSelect() {
  const sel = el('presetSelect');
  sel.innerHTML = '';
  const custom = document.createElement('option');
  custom.value = '__custom__';
  custom.textContent = 'Custom (current settings)';
  sel.appendChild(custom);
  for (const p of PRESETS) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    sel.appendChild(opt);
  }
  const match = PRESETS.find((p) => p.id === profile.id);
  sel.value = match ? match.id : '__custom__';
}

/* ------------------------------------------------------------------ *
 * Saving
 * ------------------------------------------------------------------ */
function collect() {
  const p = profile;
  p.name = el('profileName').value.trim() || 'Custom profile';
  p.browser = el('browser').value;
  p.os = el('os').value;
  p.model = el('model').value.trim();
  p.screen.width = Number(el('screenWidth').value) || 1920;
  p.screen.height = Number(el('screenHeight').value) || 1080;
  p.screen.availWidth = Number(el('screenAvailWidth').value) || p.screen.width;
  p.screen.availHeight = Number(el('screenAvailHeight').value) || p.screen.height;
  p.screen.devicePixelRatio = Number(el('dpr').value) || 1;
  p.hardwareConcurrency = Number(el('cores').value) || 8;
  p.deviceMemory = Number(el('mem').value) || 8;
  p.maxTouchPoints = Number(el('touch').value) || 0;
  p.language = el('language').value.trim() || 'en-US';
  p.languages = el('languages').value.split(',').map((s) => s.trim()).filter(Boolean);
  if (!p.languages.length) p.languages = [p.language];
  p.timezone = el('timezone').value.trim() || 'UTC';
  p.geolocation.enabled = el('geoEnabled').value === 'true';
  p.geolocation.latitude = Number(el('lat').value) || 0;
  p.geolocation.longitude = Number(el('lon').value) || 0;
  p.geolocation.accuracy = Number(el('accuracy').value) || 50;
  p.flags = p.flags || {};
  p.flags.blockWebRTC = el('blockWebRTC').value === 'true';
  p.flags.normalizeTiming = !!(p.flags.normalizeTiming !== false);
  p.webRTC.enabled = el('rtcEnabled').value === 'true';
  p.webRTC.publicIp = el('rtcIp').value.trim() || '203.0.113.45';
  p.proxy.enabled = el('proxyEnabled').value === 'true';
  p.proxy.scheme = el('proxyScheme').value;
  p.proxy.host = el('proxyHost').value.trim();
  p.proxy.port = Number(el('proxyPort').value) || 0;
  p.proxy.bypassList = el('proxyBypass').value.trim() || '<local>';
  p.canvas.strength = Number(el('canvasStrength').value) || 0;
  p.webgl.vendor = el('glVendor').value.trim();
  p.webgl.renderer = el('glRenderer').value.trim();

  // Re-derive UA + client hints from browser/OS, then re-apply manual UA edits.
  const manualUa = el('ua').value.trim();
  const manualCh = el('secChUa').value.trim();
  const manualPlatform = el('chPlatform').value.trim();
  const manualModel = el('chModel').value.trim();
  const manualPlatformVersion = el('chPlatformVersion').value.trim();

  const derived = syncProfile(p);
  derived.flags = Object.assign({}, p.flags);
  derived.androidVersion = p.androidVersion || '14';
  derived.deviceId = p.deviceId;
  derived.deviceKind = p.deviceKind;
  derived.canvas = p.canvas;
  derived.webgl = p.webgl;
  derived.geolocation = p.geolocation;
  derived.webRTC = p.webRTC;
  derived.proxy = p.proxy;
  derived.seed = p.seed;

  if (manualUa) derived.ua = manualUa;
  if (manualCh) {
    derived.uaData.brands = manualCh.split(',').map((chunk) => {
      const m = /"([^"]+)";\s*v="([^"]+)"/.exec(chunk.trim());
      return m ? { brand: m[1], version: m[2] } : { brand: chunk.trim(), version: '0' };
    });
  }
  if (manualPlatform) derived.uaData.platform = manualPlatform;
  if (manualModel) derived.uaData.model = manualModel;
  if (manualPlatformVersion) derived.uaData.platformVersion = manualPlatformVersion;
  derived.appVersion = derived.ua.replace(/^Mozilla\//, '');
  return derived;
}

function queueSave() {
  el('saveState').textContent = 'Saving…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    profile = collect();
    const res = await send({ type: 'veil:saveProfile', profile });
    el('saveState').textContent = res && res.ok ? 'Saved' : 'Save failed';
    if (res && res.ok) refreshStatus();
  }, 220);
}

/* ------------------------------------------------------------------ *
 * Wiring
 * ------------------------------------------------------------------ */
function bindInputs() {
  const ids = [
    'profileName', 'model', 'screenWidth', 'screenHeight', 'screenAvailWidth', 'screenAvailHeight',
    'dpr', 'cores', 'mem', 'touch', 'language', 'languages', 'timezone', 'lat', 'lon', 'accuracy',
    'rtcIp', 'proxyScheme', 'proxyHost', 'proxyPort', 'proxyBypass', 'canvasStrength', 'glVendor',
    'glRenderer'
  ];
  ids.forEach((id) => {
    const node = el(id);
    node.addEventListener('change', queueSave);
    if (node.tagName === 'INPUT' && node.type === 'text') node.addEventListener('blur', queueSave);
  });

  ['browser', 'os', 'geoEnabled', 'rtcEnabled', 'proxyEnabled'].forEach((id) => {
    el(id).addEventListener('change', async () => {
      if (id === 'browser' || id === 'os') {
        const derived = syncProfile(collect());
        derived.flags = profile.flags;
        profile = derived;
        renderProfile();
      }
      queueSave();
    });
  });

  el('masterEnabled').addEventListener('change', async (ev) => {
    enabled = ev.target.checked;
    await send({ type: 'veil:setEnabled', enabled });
    el('masterLabel').textContent = enabled ? 'Enabled' : 'Disabled';
    refreshStatus();
  });

  let catTimer = null;
  const onCatInput = () => { clearTimeout(catTimer); catTimer = setTimeout(renderResults, 120); };
  ['deviceSearch', 'deviceKind', 'deviceBrand'].forEach((id) => {
    const node = el(id);
    if (node) node.addEventListener('input', onCatInput);
    if (node) node.addEventListener('change', onCatInput);
  });

  el('btnApply').addEventListener('click', async () => {
    await send({ type: 'veil:applyNow' });
    toast('Applied to all open tabs');
    refreshStatus();
  });

  el('btnTest').addEventListener('click', () => {
    api.tabs.create({ url: api.runtime.getURL('test/fingerprint.html') });
  });

  el('presetSelect').addEventListener('change', (ev) => {
    const preset = PRESETS.find((p) => p.id === ev.target.value);
    if (!preset) return;
    profile = JSON.parse(JSON.stringify(preset));
    renderProfile();
    el('presetSelect').value = preset.id;
    queueSave();
  });

  el('btnMatch').addEventListener('click', async () => {
    const res = await send({ type: 'veil:matchDevice' });
    if (res && res.profile) {
      profile = res.profile;
      renderProfile();
      toast('Matched to this device');
    }
  });

  el('btnRandom').addEventListener('click', async () => {
    const res = await send({ type: 'veil:randomize' });
    if (res && res.profile) {
      profile = res.profile;
      renderProfile();
      toast('New random profile generated');
    }
  });

  el('btnExport').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(profile, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `veil-profile-${(profile.name || 'profile').replace(/\W+/g, '-').toLowerCase()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  });

  el('btnImport').addEventListener('click', () => el('fileImport').click());
  el('fileImport').addEventListener('change', async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const merged = syncProfile(emptyProfile(parsed));
      merged.flags = { ...DEFAULT_FLAGS, ...(parsed.flags || {}) };
      profile = merged;
      renderProfile();
      queueSave();
      toast('Profile imported');
    } catch (e) {
      toast('Could not read that file', true);
    }
    ev.target.value = '';
  });
}

async function refreshStatus() {
  const state = await send({ type: 'veil:getState' });
  if (!state) return;
  enabled = state.enabled;
  renderStatus(state);
  await refreshPosture();
  await refreshAudit();
}

/* ------------------------------------------------------------------ *
 * Security posture and audit log
 * ------------------------------------------------------------------ */
function summarizeDetail(detail) {
  if (detail === null || detail === undefined) return '';
  if (typeof detail === 'string') return detail.slice(0, 120);
  try { return JSON.stringify(detail).slice(0, 120); } catch (e) { return ''; }
}

function renderPosture(exposure) {
  const host = el('postureList');
  host.innerHTML = '';
  const fix = el('btnMatchReal');
  if (!exposure) {
    el('postureSummary').textContent = 'the service worker did not answer';
    fix.hidden = true;
    return;
  }
  const head = document.createElement('li');
  head.className = exposure.engineMismatch ? 'warn' : 'ok';
  head.textContent = exposure.engineMismatch
    ? 'Engine mismatch - the profile claims ' + exposure.claimedEngine +
      ', this browser is ' + exposure.realEngine
    : 'Engine consistent - ' + exposure.realEngine + ' everywhere';
  host.appendChild(head);
  (exposure.notes || []).forEach((n) => {
    const li = document.createElement('li');
    li.textContent = n;
    host.appendChild(li);
  });
  el('postureSummary').textContent = exposure.engineMismatch
    ? 'a network scanner can see the contradiction'
    : 'network fingerprint agrees with the claimed browser';
  fix.hidden = !exposure.engineMismatch;
}

function renderAudit(entries) {
  const host = el('auditList');
  host.innerHTML = '';
  if (!entries || !entries.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.style.padding = '12px';
    p.textContent = 'No entries yet.';
    host.appendChild(p);
    return;
  }
  entries.slice().reverse().forEach((e) => {
    const row = document.createElement('div');
    row.className = 'auditrow';
    const detail = summarizeDetail(e.detail);
    row.textContent = new Date(e.t).toLocaleString() + ' · ' + e.type + (detail ? ' · ' + detail : '');
    host.appendChild(row);
  });
}

function downloadFile(name, text, mime) {
  const blob = new Blob([text], { type: mime || 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ------------------------------------------------------------------ *
 * Identity rotation
 * ------------------------------------------------------------------ */
let rotation = { mode: 'off', intervalMinutes: 30, pinned: [] };
let identities = [];

function renderIdentities() {
  const host = el('identList');
  host.innerHTML = '';
  if (!identities.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.style.padding = '12px';
    p.textContent = 'No identities yet. Add one to enable rotation.';
    host.appendChild(p);
    return;
  }
  identities.forEach((id) => {
    const row = document.createElement('div');
    row.className = 'auditrow';
    row.textContent = id.name + ' · ' + id.browser + '/' + id.os + (id.model ? ' · ' + id.model : '');
    const btn = document.createElement('button');
    btn.className = 'btn ghost';
    btn.textContent = 'remove';
    btn.addEventListener('click', async () => {
      await send({ type: 'veil:identities:remove', id: id.id });
      await refreshRotation();
    });
    row.appendChild(btn);
    host.appendChild(row);
  });
}

function renderPins() {
  const host = el('pinList');
  host.innerHTML = '';
  const pinned = rotation.pinned || [];
  if (!pinned.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.style.padding = '12px';
    p.textContent = 'No pinned sites.';
    host.appendChild(p);
    return;
  }
  pinned.forEach((domain) => {
    const row = document.createElement('div');
    row.className = 'auditrow';
    row.textContent = domain;
    const btn = document.createElement('button');
    btn.className = 'btn ghost';
    btn.textContent = 'unpin';
    btn.addEventListener('click', async () => {
      await saveRotation({ ...rotation, pinned: pinned.filter((x) => x !== domain) });
    });
    row.appendChild(btn);
    host.appendChild(row);
  });
}

async function saveRotation(next) {
  const res = await send({ type: 'veil:rotation:set', rotation: next });
  if (res && res.ok) {
    rotation = res.rotation || rotation;
    toast('Rotation updated');
    await refreshRotation();
    await refreshAudit();
  }
}

async function refreshRotation() {
  const res = await send({ type: 'veil:rotation' });
  if (!res) return;
  rotation = res.rotation || rotation;
  identities = res.identities || [];
  el('rotMode').value = rotation.mode || 'off';
  el('rotInterval').value = rotation.intervalMinutes || 30;
  renderIdentities();
  renderPins();
}

function bindRotation() {
  el('rotMode').addEventListener('change', () => {
    saveRotation({ ...rotation, mode: el('rotMode').value });
  });
  el('rotInterval').addEventListener('change', () => {
    saveRotation({ ...rotation, intervalMinutes: Number(el('rotInterval').value) || 30 });
  });
  el('btnAddIdentity').addEventListener('click', async () => {
    await send({ type: 'veil:identities:add', profile });
    await refreshRotation();
    toast('Identity added');
  });
  el('identityPreset').addEventListener('change', async () => {
    const id = el('identityPreset').value;
    if (!id) return;
    const preset = PRESETS.find((p) => p.id === id);
    if (preset) {
      await send({ type: 'veil:identities:add', profile: preset });
      await refreshRotation();
      toast('Identity added');
    }
    el('identityPreset').value = '';
  });
  el('btnPin').addEventListener('click', async () => {
    const host = el('pinHost').value.trim().toLowerCase();
    if (!host) return;
    const pinned = (rotation.pinned || []).slice();
    if (!pinned.includes(host)) pinned.push(host);
    el('pinHost').value = '';
    await saveRotation({ ...rotation, pinned });
  });
}

async function refreshPosture() {
  const exposure = await send({ type: 'veil:exposure' });
  renderPosture(exposure);
  const managed = await send({ type: 'veil:managed' });
  const banner = el('managedBanner');
  if (managed && managed.locked) {
    banner.style.display = 'block';
    banner.textContent = 'Managed by your administrator: the profile and these settings are enforced by policy.';
  } else {
    banner.style.display = 'none';
  }
}

async function refreshAudit() {
  const res = await send({ type: 'veil:audit' });
  renderAudit(res && res.entries);
}

function bindPosture() {
  el('btnRefreshPosture').addEventListener('click', () => { refreshPosture(); });
  el('btnMatchReal').addEventListener('click', async () => {
    const res = await send({ type: 'veil:matchDevice' });
    if (res && res.ok) {
      await refreshStatus();
      await refreshPosture();
      toast('The profile now claims this browser');
    }
  });
  el('btnAuditJson').addEventListener('click', async () => {
    const res = await send({ type: 'veil:audit' });
    downloadFile('veil-audit-' + Date.now() + '.json',
      JSON.stringify((res && res.entries) || [], null, 2), 'application/json');
  });
  el('btnAuditCsv').addEventListener('click', async () => {
    const res = await send({ type: 'veil:audit' });
    const rows = [['time', 'type', 'detail']];
    ((res && res.entries) || []).forEach((e) => {
      rows.push([new Date(e.t).toISOString(), e.type, summarizeDetail(e.detail)]);
    });
    const csv = rows.map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n');
    downloadFile('veil-audit-' + Date.now() + '.csv', csv, 'text/csv');
  });
  el('btnAuditClear').addEventListener('click', async () => {
    await send({ type: 'veil:auditClear' });
    await refreshAudit();
    toast('Audit log cleared');
  });
}

(async function init() {
  const tz = el('tzList');
  TIMEZONES.forEach((t) => {
    const o = document.createElement('option');
    o.value = t;
    tz.appendChild(o);
  });

  const state = await send({ type: 'veil:getState' });
  if (!state) {
    toast('Could not reach the extension service worker', true);
    return;
  }
  profile = state.profile || PRESETS[0];
  enabled = state.enabled;
  renderCatalogue();
  renderPresetSelect();
  renderProfile();
  renderStatus(state);
  renderResults();
  bindInputs();
  bindPosture();
  bindRotation();
  PRESETS.forEach((p) => {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name;
    el('identityPreset').appendChild(o);
  });
  await refreshPosture();
  await refreshAudit();
  await refreshRotation();
  el('saveState').textContent = 'Saved';
})();

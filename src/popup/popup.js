/**
 * Veil — toolbar popup: quick toggle, profile switch, per-site override.
 */
import { PRESETS } from '../lib/profiles.js';

const api = typeof browser !== 'undefined' && browser.runtime ? browser : chrome;
const el = (id) => document.getElementById(id);

let state = null;
let host = '';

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

async function currentTab() {
  return new Promise((resolve) => {
    try {
      api.tabs.query({ active: true, currentWindow: true }, (tabs) => resolve((tabs && tabs[0]) || null));
    } catch (e) {
      resolve(null);
    }
  });
}

function render() {
  const p = state.profile;
  el('profileName').textContent = p.name || '—';
  el('enabled').checked = state.enabled !== false;

  const chromeVer = p.fullVersion ? p.fullVersion.split('.')[0] : '';
  el('netId').textContent = `${p.browser} ${chromeVer} · ${p.os} · ${p.screen.width}×${p.screen.height}@${p.screen.devicePixelRatio}x`;

  const ipState = el('ipState');
  const eff = state.effectiveProxy || {};
  if (p.proxy && p.proxy.enabled && p.proxy.host) {
    if (eff.mode === 'fixed_servers' && eff.host) {
      ipState.textContent = `hidden via ${eff.scheme}://${eff.host}:${eff.port}`;
      ipState.className = 'good';
    } else {
      ipState.textContent = 'proxy NOT applied (' + (eff.mode || 'unknown') + ')';
      ipState.className = 'warn';
    }
    if (state.stats && state.stats.lastError) {
      ipState.textContent += ' — ' + state.stats.lastError;
      ipState.className = 'warn';
    }
  } else {
    ipState.textContent = 'real IP visible — no proxy';
    ipState.className = 'warn';
  }

  const rtc = el('rtcState');
  if (rtc) {
    const blocked = !!(p.flags && p.flags.blockWebRTC);
    rtc.textContent = blocked ? 'WebRTC API removed' : 'WebRTC candidates rewritten';
    rtc.className = blocked ? 'good' : '';
  }

  const sel = el('preset');
  sel.innerHTML = '';
  for (const preset of PRESETS) {
    const opt = document.createElement('option');
    opt.value = preset.id;
    opt.textContent = preset.name;
    sel.appendChild(opt);
  }
  const current = PRESETS.find((x) => x.id === p.id);
  sel.value = current ? current.id : '';

  el('siteHost').textContent = host || 'this site';
}

el('enabled').addEventListener('change', async (ev) => {
  await send({ type: 'veil:setEnabled', enabled: ev.target.checked });
  state = await send({ type: 'veil:getState' });
  render();
});

el('preset').addEventListener('change', async (ev) => {
  const preset = PRESETS.find((p) => p.id === ev.target.value);
  if (!preset) return;
  if (el('siteOnly').checked && host) {
    await send({ type: 'veil:setSiteProfile', hostname: host, profileId: preset.id });
  } else {
    await send({ type: 'veil:saveProfile', profile: preset });
  }
  state = await send({ type: 'veil:getState' });
  render();
});

el('btnRandom').addEventListener('click', async () => {
  await send({ type: 'veil:randomize' });
  state = await send({ type: 'veil:getState' });
  render();
});

el('btnMatch').addEventListener('click', async () => {
  await send({ type: 'veil:matchDevice' });
  state = await send({ type: 'veil:getState' });
  render();
});

el('btnOptions').addEventListener('click', () => {
  api.runtime.openOptionsPage();
});

el('btnTest').addEventListener('click', () => {
  api.tabs.create({ url: api.runtime.getURL('test/fingerprint.html') });
});

el('btnReload').addEventListener('click', async () => {
  const tab = await currentTab();
  if (tab) {
    try { await api.tabs.reload(tab.id); } catch (e) { /* ignore */ }
  }
  window.close();
});

(async function init() {
  const tab = await currentTab();
  if (tab && tab.url) {
    try { host = new URL(tab.url).hostname; } catch (e) { host = ''; }
  }
  state = await send({ type: 'veil:getState' });
  if (!state) return;
  render();
})();

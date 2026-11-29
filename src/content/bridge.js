/**
 * Veil — isolated-world bridge.
 *
 * Lives in the content-script (isolated) world. Its only job is to hand the
 * active profile to the MAIN-world engine as early as possible and to relay
 * status back to the service worker.
 */
(function () {
  'use strict';

  var EVENT = 'veil:config';

  function dispatch(json) {
    if (typeof json !== 'string') return;
    try {
      document.dispatchEvent(new CustomEvent(EVENT, { detail: json }));
    } catch (e) {
      try {
        document.documentElement.setAttribute('data-veil', json);
      } catch (e2) { /* ignore */ }
    }
  }

  function hostname() {
    try { return location.hostname || ''; } catch (e) { return ''; }
  }

  function requestConfig() {
    return new Promise(function (resolve) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        fallback();
      }, 1200);

      function fallback() {
        try {
          chrome.storage.local.get(['veilEnabled', 'veilProfile'], function (items) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({
              enabled: items.veilEnabled !== false,
              profile: items.veilProfile || null,
              generation: Date.now()
            });
          });
        } catch (e) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      }

      try {
        chrome.runtime.sendMessage({ type: 'veil:configFor', hostname: hostname() }, function (res) {
          if (settled) return;
          if (!res || !res.profile) { fallback(); return; }
          settled = true;
          clearTimeout(timer);
          resolve(res);
        });
      } catch (e) {
        fallback();
      }
    });
  }

  function apply(res) {
    if (!res || !res.profile) return;
    dispatch(JSON.stringify({
      enabled: res.enabled !== false,
      profile: res.profile,
      generation: res.generation || 0
    }));
  }

  // Relay "engine is live" back to the service worker (diagnostics only).
  document.addEventListener('veil:applied', function () {
    try {
      chrome.runtime.sendMessage({ type: 'veil:applied' }, function () { void chrome.runtime.lastError; });
    } catch (e) { /* ignore */ }
  });

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (msg && msg.type === 'veil:config' && typeof msg.payload === 'string') {
      dispatch(msg.payload);
      sendResponse({ ok: true });
    }
    return false;
  });

  requestConfig().then(apply);
})();

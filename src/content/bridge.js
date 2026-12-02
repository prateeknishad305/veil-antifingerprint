/**
 * Veil - isolated-world bridge.
 *
 * Lives in the content-script (isolated) world. Its only job is to hand
 * the active profile to the MAIN-world engine as early as possible and to
 * relay status back to the service worker.
 *
 * The channel name is random per page load. It is written into a DOM
 * attribute that the engine reads and removes again immediately, so a page
 * script never sees it and cannot subscribe to it.
 */
(function () {
  'use strict';

  var ATTR = 'data-vc';

  function randomId(n) {
    var len = n || 16;
    var bytes = new Uint8Array(len);
    try { crypto.getRandomValues(bytes); }
    catch (e) { for (var i = 0; i < len; i++) bytes[i] = (Math.random() * 256) | 0; }
    var out = '';
    for (var j = 0; j < len; j++) out += ('0' + bytes[j].toString(16)).slice(-2);
    return out;
  }

  var CHANNEL = randomId(16);

  try {
    document.documentElement.setAttribute(ATTR, CHANNEL);
  } catch (e) { /* ignore */ }

  function dispatch(json) {
    if (typeof json !== 'string') return;
    try {
      document.dispatchEvent(new CustomEvent(CHANNEL, { detail: json }));
    } catch (e) { /* ignore */ }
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

  // The engine asks for the profile as soon as it knows the channel.
  document.addEventListener(CHANNEL + ':req', function () {
    requestConfig().then(apply);
  });

  // Relay "engine is live" back to the service worker (diagnostics only).
  document.addEventListener(CHANNEL + ':ack', function (ev) {
    try {
      chrome.runtime.sendMessage({ type: 'veil:applied', detail: ev && ev.detail }, function () {
        void chrome.runtime.lastError;
      });
    } catch (e) { /* ignore */ }
  });

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg) return false;
    if (msg.type === 'veil:config' && typeof msg.payload === 'string') {
      dispatch(msg.payload);
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === 'veil:refresh') {
      requestConfig().then(apply);
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  // Announce ourselves; the engine may already be listening.
  requestConfig().then(apply);
})();

/**
 * Veil — device fingerprint spoofing engine.
 *
 * Runs in the page's MAIN world (the same realm as the site's own scripts) so
 * that `navigator.*`, `screen.*`, canvas, WebGL, WebAudio, Intl, geolocation
 * and WebRTC read back the spoofed device instead of the real one.
 *
 * The engine installs itself at document_start and keeps a reference to the
 * active profile. Every override is a lazy getter, so switching profiles
 * takes effect immediately without re-injecting the script.
 *
 * The profile is delivered by the isolated-world bridge over a channel
 * name that is random per page load. The bridge hands the name over in a
 * DOM attribute that the engine removes again before any page script runs,
 * so neither side of the conversation is guessable from the outside.
 */
(function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * Stealth
   *
   * A fingerprinting script can tell a patched browser from a real one
   * without reading a single value: it looks at the *code* behind the
   * API. A native accessor stringifies as "function get userAgent() {
   * [native code] }" - ours used to show its own source. It can also find
   * the extension's handle on the window, or listen for the well-known
   * event name the configuration travels on.
   *
   * So every function we install is masked to look native, the handle is a
   * per-load random key hidden from property enumeration, and the
   * configuration channel is a random name handed over by the
   * isolated-world bridge at document_start.
   * ------------------------------------------------------------------ */

  var CHANNEL_ATTR = 'data-vc';
  var FALLBACK_CHANNEL = 'veil:config';
  var CHANNEL = null;
  var HANDLE_KEY = null;
  var API = null;

  var NATIVE_FNS = new Set();
  var NATIVE_META = new Map();
  var HIDDEN_KEYS = new Set();

  function randomId(n) {
    var len = n || 16;
    var bytes = new Uint8Array(len);
    try { crypto.getRandomValues(bytes); }
    catch (e) { for (var i = 0; i < len; i++) bytes[i] = (Math.random() * 256) | 0; }
    var out = '';
    for (var j = 0; j < len; j++) out += ('0' + bytes[j].toString(16)).slice(-2);
    return out;
  }

  /** Register a function so that it stringifies exactly like a native one. */
  function asNative(fn, name, kind, len) {
    if (typeof fn !== 'function') return fn;
    try {
      Object.defineProperty(fn, 'name', { value: name, configurable: true });
      Object.defineProperty(fn, 'length', { value: typeof len === 'number' ? len : 0, configurable: true });
    } catch (e) { /* ignore */ }
    NATIVE_FNS.add(fn);
    NATIVE_META.set(fn, { name: name, kind: kind || 'function' });
    return fn;
  }

  function installNativeToString() {
    var orig = Function.prototype.toString;
    if (NATIVE_FNS.has(orig)) return;
    var patched = function toString() {
      var meta = NATIVE_META.get(this);
      if (meta) return 'function ' + meta.name + '() { [native code] }';
      return orig.call(this);
    };
    asNative(patched, 'toString', 'function', orig.length);
    try {
      Object.defineProperty(Function.prototype, 'toString', {
        configurable: true, enumerable: false, writable: true, value: patched
      });
    } catch (e) { /* ignore */ }
  }

  /** Keep the engine handle out of Object.getOwnPropertyNames & friends. */
  function installEnumerationHiding() {
    var origNames = Object.getOwnPropertyNames;
    var origOwnKeys = Reflect.ownKeys;
    var origDescriptors = Object.getOwnPropertyDescriptors;

    function keep(list) {
      if (!HIDDEN_KEYS.size || !list || list.length < 2) return list;
      var out = null;
      for (var i = 0; i < list.length; i++) {
        if (typeof list[i] === 'string' && HIDDEN_KEYS.has(list[i])) {
          if (!out) out = list.slice(0, i);
          continue;
        }
        if (out) out.push(list[i]);
      }
      return out || list;
    }

    try {
      var namesFn = function getOwnPropertyNames() {
        return keep(origNames.call(Object, arguments[0]));
      };
      asNative(namesFn, 'getOwnPropertyNames', 'function', origNames.length);
      Object.defineProperty(Object, 'getOwnPropertyNames', {
        configurable: true, enumerable: false, writable: true, value: namesFn
      });
    } catch (e) { /* ignore */ }

    try {
      var ownKeysFn = function ownKeys() {
        return keep(origOwnKeys.call(Reflect, arguments[0]));
      };
      asNative(ownKeysFn, 'ownKeys', 'function', origOwnKeys.length);
      Object.defineProperty(Reflect, 'ownKeys', {
        configurable: true, enumerable: false, writable: true, value: ownKeysFn
      });
    } catch (e) { /* ignore */ }

    try {
      var descFn = function getOwnPropertyDescriptors() {
        var out = origDescriptors.call(Object, arguments[0]);
        if (!out || !HIDDEN_KEYS.size) return out;
        HIDDEN_KEYS.forEach(function (k) {
          if (Object.prototype.hasOwnProperty.call(out, k)) delete out[k];
        });
        return out;
      };
      asNative(descFn, 'getOwnPropertyDescriptors', 'function', origDescriptors.length);
      Object.defineProperty(Object, 'getOwnPropertyDescriptors', {
        configurable: true, enumerable: false, writable: true, value: descFn
      });
    } catch (e) { /* ignore */ }
  }

  function readChannelAttr() {
    try {
      var el = document.documentElement;
      return el ? el.getAttribute(CHANNEL_ATTR) : null;
    } catch (e) { return null; }
  }

  function exposeApi() {
    if (!API || !HANDLE_KEY) return;
    try {
      Object.defineProperty(window, HANDLE_KEY, {
        value: API, enumerable: false, configurable: true, writable: true
      });
    } catch (e) {
      try { window[HANDLE_KEY] = API; } catch (e2) { /* ignore */ }
    }
  }

  function onConfigEvent(ev) {
    if (ev && typeof ev.detail === 'string') setConfig(ev.detail);
  }

  /**
   * Adopt a channel. The name is random per page load, so a site cannot
   * listen for it, and the engine asks the bridge for the profile instead
   * of the other way round.
   */
  function setupChannel(value) {
    var v = value && String(value).length >= 8 ? String(value) : '';
    if (!v) v = FALLBACK_CHANNEL;
    if (CHANNEL === v) return CHANNEL;
    if (CHANNEL && CHANNEL !== FALLBACK_CHANNEL) return CHANNEL;
    if (CHANNEL === FALLBACK_CHANNEL) {
      document.removeEventListener(FALLBACK_CHANNEL, onConfigEvent, true);
      window.removeEventListener(FALLBACK_CHANNEL, onConfigEvent, true);
    }
    CHANNEL = v;
    HANDLE_KEY = 'v' + CHANNEL;
    HIDDEN_KEYS.add(HANDLE_KEY);
    document.addEventListener(CHANNEL, onConfigEvent, true);
    window.addEventListener(CHANNEL, onConfigEvent, true);
    exposeApi();
    // Ask the bridge for the profile.
    try {
      document.dispatchEvent(new CustomEvent(CHANNEL + ':req', { detail: '1' }));
    } catch (e) { /* ignore */ }
    return CHANNEL;
  }

  /** The bridge may still be starting; wait for the channel attribute. */
  function watchChannel() {
    function check() {
      var v = readChannelAttr();
      if (!v || v.length < 8) return false;
      try { document.documentElement.removeAttribute(CHANNEL_ATTR); } catch (e) { /* ignore */ }
      setupChannel(v);
      return true;
    }
    if (check()) return;
    try {
      var mo = new MutationObserver(function () { if (check()) mo.disconnect(); });
      mo.observe(document.documentElement, { attributes: true, attributeFilter: [CHANNEL_ATTR] });
    } catch (e) { /* ignore */ }
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (check() || tries > 40) clearInterval(timer);
    }, 25);
  }

  /* ------------------------------------------------------------------ *
   * State
   * ------------------------------------------------------------------ */
  var state = { raw: null, cfg: null, generation: 0, applied: false };
  var noiseTiles = {};
  var REAL = {};

  function captureReal() {
    var nav = navigator;
    REAL = {
      ua: nav.userAgent,
      appVersion: nav.appVersion,
      platform: nav.platform,
      vendor: nav.vendor,
      vendorSub: nav.vendorSub,
      product: nav.product,
      productSub: nav.productSub,
      hardwareConcurrency: nav.hardwareConcurrency,
      deviceMemory: nav.deviceMemory,
      maxTouchPoints: nav.maxTouchPoints,
      language: nav.language,
      languages: nav.languages ? Array.prototype.slice.call(nav.languages) : ['en-US'],
      doNotTrack: nav.doNotTrack,
      webdriver: nav.webdriver,
      pdfViewerEnabled: nav.pdfViewerEnabled,
      userAgentData: nav.userAgentData,
      oscpu: nav.oscpu,
      plugins: nav.plugins,
      mimeTypes: nav.mimeTypes,
      screen: {
        width: screen.width, height: screen.height,
        availWidth: screen.availWidth, availHeight: screen.availHeight,
        availTop: screen.availTop, availLeft: screen.availLeft,
        colorDepth: screen.colorDepth, pixelDepth: screen.pixelDepth,
        isExtended: !!screen.isExtended
      },
      devicePixelRatio: window.devicePixelRatio,
      outerWidth: window.outerWidth, outerHeight: window.outerHeight,
      screenX: window.screenX, screenY: window.screenY,
      screenLeft: window.screenLeft, screenTop: window.screenTop,
      innerWidth: window.innerWidth, innerHeight: window.innerHeight,
      webdriverFlag: nav.webdriver,
      devicePosture: nav.devicePosture,
      orientationAngle: (screen.orientation && screen.orientation.angle) || 0,
      orientationType: (screen.orientation && screen.orientation.type) || 'landscape-primary'
    };
  }

  /** Active profile or null (null = passthrough, i.e. extension disabled). */
  function P() { return state.cfg; }
  function flag(name) {
    var p = P();
    return !!(p && p.flags && p.flags[name]);
  }

  function parse(raw) {
    if (typeof raw !== 'string') return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }

  function setConfig(raw) {
    var parsed = parse(raw);
    if (!parsed) return false;
    state.raw = raw;
    state.cfg = parsed.enabled === false ? null : (parsed.profile || null);
    state.generation = parsed.generation || 0;
    state.applied = true;
    onProfileApplied();
    return true;
  }

  function onProfileApplied() {
    applyChromeVisibility();
    applyRTCVisibility();
    applyPostureExposure();
    notifyHost();
  }

  /** Tell the isolated bridge (and through it, the service worker) we are live. */
  function notifyHost() {
    if (!CHANNEL) return;
    try {
      document.dispatchEvent(new CustomEvent(CHANNEL + ':ack', {
        detail: JSON.stringify({ generation: state.generation, enabled: !!state.cfg })
      }));
    } catch (e) { /* ignore */ }
  }

  /* ------------------------------------------------------------------ *
   * Small helpers
   * ------------------------------------------------------------------ */
  function patch(proto, prop, getter) {
    if (!proto) return false;
    try {
      var d = Object.getOwnPropertyDescriptor(proto, prop);
      if (d && d.configurable === false) return false;
      Object.defineProperty(proto, prop, {
        configurable: true,
        enumerable: d ? d.enumerable : true,
        get: asNative(getter, 'get ' + prop, 'getter', 0)
      });
      return true;
    } catch (e) { return false; }
  }

  function wrapMethod(proto, name, wrapper) {
    if (!proto) return false;
    var orig = proto[name];
    if (typeof orig !== 'function') return false;
    try {
      var d = Object.getOwnPropertyDescriptor(proto, name);
      Object.defineProperty(proto, name, {
        configurable: true,
        enumerable: d ? d.enumerable : true,
        writable: true,
        value: asNative(wrapper(orig), name, 'function', orig.length)
      });
      return true;
    } catch (e) { if (window.__veilDebug) console.error('[veil] wrapMethod failed', name, e && e.message); return false; }
  }

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function clamp255(v) { return v < 0 ? 0 : v > 255 ? 255 : v; }

  /**
   * On a real device the canvas hash and the audio hash are functions of the
   * GPU / sound card, not of the user. Deriving the seeds from the claimed
   * hardware keeps that correlation after spoofing: an "Apple M2" profile
   * always produces the same canvas hash, and a different GPU produces a
   * different one.
   */
  function hardwareSeed(p) {
    if (!p) return 1;
    if (p.hardwareSeed) return p.hardwareSeed >>> 0;
    var h = 0x811c9dc5;
    var str = String(p.seed || 1) + '|' + String(p.webgl && p.webgl.renderer) + '|' + String(p.os);
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0) || 1;
  }

  function audioSeed(p) {
    if (!p) return 1;
    if (p.audioSeed) return p.audioSeed >>> 0;
    return (hardwareSeed(p) ^ 0x51ed270b) >>> 0;
  }

  /* ------------------------------------------------------------------ *
   * Navigator
   * ------------------------------------------------------------------ */
  function makeUAData(p) {
    var data = p.uaData || {};
    var brands = (data.brands || []).map(function (b) { return { brand: b.brand, version: b.version }; });
    var fullList = (data.fullVersionList || brands).map(function (b) {
      return { brand: b.brand, version: b.version };
    });
    var base = {
      brands: brands,
      mobile: !!data.mobile,
      platform: data.platform || '',
      getHighEntropyValues: function (hints) {
        var out = { brands: brands, mobile: !!data.mobile, platform: data.platform || '' };
        (hints || []).forEach(function (h) {
          switch (h) {
            case 'architecture': out.architecture = data.architecture || ''; break;
            case 'bitness': out.bitness = data.bitness || ''; break;
            case 'model': out.model = data.model || ''; break;
            case 'platformVersion': out.platformVersion = data.platformVersion || ''; break;
            case 'uaFullVersion': out.uaFullVersion = data.uaFullVersion || p.fullVersion || ''; break;
            case 'fullVersionList': out.fullVersionList = fullList; break;
            case 'wow64': out.wow64 = !!data.wow64; break;
            case 'formFactors': out.formFactors = data.formFactors || (data.mobile ? ['Mobile'] : ['Desktop']); break;
            default: break;
          }
        });
        return Promise.resolve(out);
      },
      toJSON: function () {
        return {
          brands: brands,
          mobile: !!data.mobile,
          platform: data.platform || '',
          architecture: data.architecture || '',
          bitness: data.bitness || '',
          model: data.model || '',
          platformVersion: data.platformVersion || '',
          uaFullVersion: data.uaFullVersion || p.fullVersion || '',
          fullVersionList: fullList,
          wow64: !!data.wow64
        };
      }
    };
    try { Object.defineProperty(base, 'uaFullVersion', { value: data.uaFullVersion || p.fullVersion || '', enumerable: true }); } catch (e) { /* ignore */ }
    return base;
  }

  function installNavigator() {
    var NP = Navigator.prototype;

    patch(NP, 'userAgent', function () { var p = P(); return p && p.flags.spoofUA ? p.ua : REAL.ua; });
    patch(NP, 'appVersion', function () { var p = P(); return p && p.flags.spoofUA ? p.appVersion : REAL.appVersion; });
    patch(NP, 'platform', function () { var p = P(); return p && p.flags.spoofUA ? p.platform : REAL.platform; });
    patch(NP, 'vendor', function () { var p = P(); return p && p.flags.spoofUA ? p.vendor : REAL.vendor; });
    patch(NP, 'vendorSub', function () { var p = P(); return p && p.flags.spoofUA ? (p.vendorSub || '') : REAL.vendorSub; });
    patch(NP, 'product', function () { var p = P(); return p && p.flags.spoofUA ? p.product : REAL.product; });
    patch(NP, 'productSub', function () { var p = P(); return p && p.flags.spoofUA ? p.productSub : REAL.productSub; });

    patch(NP, 'hardwareConcurrency', function () {
      var p = P(); return p && p.flags.spoofHardware ? p.hardwareConcurrency : REAL.hardwareConcurrency;
    });
    patch(NP, 'deviceMemory', function () {
      var p = P(); return p && p.flags.spoofHardware ? p.deviceMemory : REAL.deviceMemory;
    });
    patch(NP, 'maxTouchPoints', function () {
      var p = P(); return p && p.flags.spoofHardware ? p.maxTouchPoints : REAL.maxTouchPoints;
    });

    patch(NP, 'language', function () {
      var p = P(); return p && p.flags.spoofUA ? p.language : REAL.language;
    });
    patch(NP, 'languages', function () {
      var p = P();
      return p && p.flags.spoofUA ? (p.languages || []).slice() : REAL.languages.slice();
    });
    patch(NP, 'doNotTrack', function () {
      var p = P(); return p && p.flags.spoofUA ? (p.doNotTrack || null) : REAL.doNotTrack;
    });
    patch(NP, 'pdfViewerEnabled', function () {
      var p = P(); return p && p.flags.spoofUA ? true : REAL.pdfViewerEnabled;
    });
    if ('oscpu' in NP) {
      patch(NP, 'oscpu', function () { var p = P(); return p && p.flags.spoofUA ? '' : REAL.oscpu; });
    }
    patch(NP, 'webdriver', function () {
      var p = P();
      if (!p) return REAL.webdriver;
      return p.flags.hideAutomation ? false : REAL.webdriver;
    });
    patch(NP, 'userAgentData', function () {
      var p = P();
      return p && p.flags.spoofUAData ? makeUAData(p) : REAL.userAgentData;
    });

    // Plugins / mime types: the real Chrome PDF plugin list is also what
    // Safari and Firefox emulate, so it is only replaced on request.
    patch(NP, 'plugins', function () {
      var p = P();
      if (p && p.flags.hidePlugins && p.plugins) return makePluginArray(p.plugins);
      return REAL.plugins;
    });
    patch(NP, 'mimeTypes', function () {
      var p = P();
      if (p && p.flags.hidePlugins && p.plugins) return makeMimeTypeArray(p.plugins);
      return REAL.mimeTypes;
    });

    // Battery
    wrapMethod(NP, 'getBattery', function (orig) {
      return function () {
        var p = P();
        if (!p || !p.flags.spoofBattery) return orig.apply(this, arguments);
        return Promise.resolve(makeBattery(p));
      };
    });

    // Keyboard layout
    if (window.Keyboard) {
      wrapMethod(Keyboard.prototype, 'getLayoutMap', function (orig) {
        return function () {
          var p = P();
          if (!p || !p.flags.spoofUA) return orig.apply(this, arguments);
          return Promise.resolve(makeLayoutMap(p.language));
        };
      });
    }

    // NetworkInformation
    if (window.NetworkInformation) {
      var NI = NetworkInformation.prototype;
      patch(NI, 'rtt', function () { var p = P(); return p && p.flags.spoofConnection ? p.connection.rtt : REAL.connectionRtt; });
      patch(NI, 'downlink', function () { var p = P(); return p && p.flags.spoofConnection ? p.connection.downlink : REAL.connectionDownlink; });
      patch(NI, 'effectiveType', function () { var p = P(); return p && p.flags.spoofConnection ? p.connection.effectiveType : REAL.connectionEffectiveType; });
      patch(NI, 'type', function () { var p = P(); return p && p.flags.spoofConnection ? p.connection.type : REAL.connectionType; });
      patch(NI, 'saveData', function () { var p = P(); return p && p.flags.spoofConnection ? !!p.connection.saveData : REAL.connectionSaveData; });
    }

    // Media devices
    if (window.MediaDevices) {
      wrapMethod(MediaDevices.prototype, 'enumerateDevices', function (orig) {
        return function () {
          var p = P();
          if (!p || !p.flags.spoofDevices) {
            return orig.apply(this, arguments);
          }
          var list = (p.devices && p.devices.list) || [];
          return Promise.resolve(list.map(function (d) {
            return {
              deviceId: d.deviceId || '',
              kind: d.kind || 'audioinput',
              label: d.label || '',
              groupId: d.groupId || ''
            };
          }));
        };
      });
    }

    // Storage quota
    if (window.StorageManager) {
      wrapMethod(StorageManager.prototype, 'estimate', function (orig) {
        return function () {
          var p = P();
          if (!p || !p.flags.spoofStorage) return orig.apply(this, arguments);
          return Promise.resolve({ quota: p.storage.quota, usage: p.storage.usage, usageDetails: {} });
        };
      });
    }
  }

  function makeBattery(p) {
    var listeners = {};
    var battery = {
      charging: !!p.battery.charging,
      chargingTime: p.battery.charging ? 3600 : 0,
      dischargingTime: 4200,
      level: p.battery.level,
      onchargingchange: null,
      onchargingtimechange: null,
      ondischargingtimechange: null,
      onlevelchange: null,
      addEventListener: function (t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
      removeEventListener: function (t, fn) {
        if (!listeners[t]) return;
        listeners[t] = listeners[t].filter(function (f) { return f !== fn; });
      },
      dispatchEvent: function () { return true; }
    };
    return battery;
  }

  function makeLayoutMap(lang) {
    var map = new Map();
    map.set('a', 'KeyA');
    map.set('b', 'KeyB');
    map.set('c', 'KeyC');
    map.set('d', 'KeyD');
    map.set('e', 'KeyE');
    map.set('f', 'KeyF');
    map.set('g', 'KeyG');
    map.set('h', 'KeyH');
    map.set('i', 'KeyI');
    map.set('j', 'KeyJ');
    map.set('k', 'KeyK');
    map.set('l', 'KeyL');
    map.set('m', 'KeyM');
    map.set('n', 'KeyN');
    map.set('o', 'KeyO');
    map.set('p', 'KeyP');
    map.set('q', 'KeyQ');
    map.set('r', 'KeyR');
    map.set('s', 'KeyS');
    map.set('t', 'KeyT');
    map.set('u', 'KeyU');
    map.set('v', 'KeyV');
    map.set('w', 'KeyW');
    map.set('x', 'KeyX');
    map.set('y', 'KeyY');
    map.set('z', 'KeyZ');
    map.set(' ', 'Space');
    map.set('Meta', lang && lang.indexOf('de') === 0 ? 'MetaLeft' : 'MetaRight');
    return map;
  }

  /* ------------------------------------------------------------------ *
   * Plugins
   * ------------------------------------------------------------------ */
  function makeMimeTypeArray(pluginNames) {
    var mimeTypes = [];
    pluginNames.forEach(function (name) {
      ['application/pdf', 'text/pdf'].forEach(function (type) {
        mimeTypes.push({ type: type, suffixes: 'pdf', description: 'Portable Document Format', pluginName: name });
      });
    });
    return buildArrayLike(mimeTypes, 'MimeTypeArray', window.MimeTypeArray);
  }

  function makePluginArray(pluginNames) {
    var plugins = pluginNames.map(function (name) {
      var mimeTypes = ['application/pdf', 'text/pdf'].map(function (type) {
        return { type: type, suffixes: 'pdf', description: 'Portable Document Format', pluginName: name };
      });
      return { name: name, filename: 'internal-pdf-viewer', description: 'Portable Document Format', mimeTypes: mimeTypes };
    });
    return buildArrayLike(plugins, 'PluginArray', window.PluginArray);
  }

  function buildArrayLike(items, tag, ctor) {
    var arr = { length: items.length };
    items.forEach(function (item, i) {
      arr[i] = item;
      arr[item.name || item.type] = item;
    });
    arr.item = function (i) { return arr[i] !== undefined ? arr[i] : null; };
    arr.namedItem = function (n) { return arr[n] !== undefined ? arr[n] : null; };
    arr.refresh = function () { /* no-op */ };
    try { Object.defineProperty(arr, Symbol.toStringTag, { value: tag, configurable: true }); } catch (e) { /* ignore */ }
    if (ctor && ctor.prototype) {
      try { Object.setPrototypeOf(arr, ctor.prototype); } catch (e) { /* ignore */ }
    }
    return arr;
  }

  /* ------------------------------------------------------------------ *
   * Screen / window geometry
   * ------------------------------------------------------------------ */
  function installScreen() {
    var SP = window.Screen && Screen.prototype;
    if (!SP) return;
    function sc(field, realValue) {
      return function () {
        var p = P();
        return p && p.flags.spoofScreen ? p.screen[field] : realValue;
      };
    }
    patch(SP, 'width', sc('width', REAL.screen.width));
    patch(SP, 'height', sc('height', REAL.screen.height));
    patch(SP, 'availWidth', sc('availWidth', REAL.screen.availWidth));
    patch(SP, 'availHeight', sc('availHeight', REAL.screen.availHeight));
    patch(SP, 'availTop', sc('availTop', REAL.screen.availTop));
    patch(SP, 'availLeft', sc('availLeft', REAL.screen.availLeft));
    patch(SP, 'colorDepth', sc('colorDepth', REAL.screen.colorDepth));
    patch(SP, 'pixelDepth', sc('pixelDepth', REAL.screen.pixelDepth));

    var WP = window.Window ? Window.prototype : null;
    if (!WP) return;

    /**
     * Chrome exposes window geometry (outerWidth, devicePixelRatio, ...) as
     * own accessors on the window *instance*, not on Window.prototype, so
     * both places have to be covered.
     */
    function patchWindow(name, getter) {
      var inst = Object.getOwnPropertyDescriptor(window, name);
      if (inst && inst.configurable !== false) {
        try {
          Object.defineProperty(window, name, {
            configurable: true, enumerable: inst.enumerable, get: getter
          });
          return true;
        } catch (e) { /* fall through to the prototype */ }
      }
      return patch(WP, name, getter);
    }

    patchWindow('devicePixelRatio', function () {
      var p = P();
      return p && p.flags.spoofScreen ? p.screen.devicePixelRatio : REAL.devicePixelRatio;
    });
    patchWindow('outerWidth', function () {
      var p = P();
      return p && p.flags.spoofScreen ? p.window.outerWidth : REAL.outerWidth;
    });
    patchWindow('outerHeight', function () {
      var p = P();
      return p && p.flags.spoofScreen ? p.window.outerHeight : REAL.outerHeight;
    });
    patchWindow('screenX', function () { var p = P(); return p && p.flags.spoofScreen ? p.window.screenX : REAL.screenX; });
    patchWindow('screenY', function () { var p = P(); return p && p.flags.spoofScreen ? p.window.screenY : REAL.screenY; });
    patchWindow('screenLeft', function () { var p = P(); return p && p.flags.spoofScreen ? p.window.screenX : REAL.screenLeft; });
    patchWindow('screenTop', function () { var p = P(); return p && p.flags.spoofScreen ? p.window.screenY : REAL.screenTop; });
  }

  /* ------------------------------------------------------------------ *
   * Canvas
   * ------------------------------------------------------------------ */
  var TILE = 64;
  var MAX_NOISE_PIXELS = 1200000;

  function noiseTile(seed, strength) {
    var key = seed + ':' + strength;
    if (noiseTiles[key]) return noiseTiles[key];
    var rnd = mulberry32((seed >>> 0) || 1);
    var tile = new Int8Array(TILE * TILE * 4);
    for (var i = 0; i < tile.length; i += 4) {
      tile[i] = Math.round((rnd() * 2 - 1) * strength);
      tile[i + 1] = Math.round((rnd() * 2 - 1) * strength);
      tile[i + 2] = Math.round((rnd() * 2 - 1) * strength);
      tile[i + 3] = 0;
    }
    noiseTiles[key] = tile;
    return tile;
  }

  function addNoise(data, w, h, seed, strength) {
    if (!data || !w || !h) return;
    if (w * h > MAX_NOISE_PIXELS) return;
    var tile = noiseTile(seed, strength);
    for (var y = 0, idx = 0; y < h; y++) {
      var rowOff = (y % TILE) * TILE * 4;
      for (var x = 0; x < w; x++) {
        var t = rowOff + (x % TILE) * 4;
        data[idx] = clamp255(data[idx] + tile[t]);
        data[idx + 1] = clamp255(data[idx + 1] + tile[t + 1]);
        data[idx + 2] = clamp255(data[idx + 2] + tile[t + 2]);
        idx += 4;
      }
    }
  }

  function installCanvas() {
    if (!window.CanvasRenderingContext2D) return;
    var origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
    var origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    var origToBlob = HTMLCanvasElement.prototype.toBlob;

    wrapMethod(CanvasRenderingContext2D.prototype, 'getImageData', function (orig) {
      return function () {
        var res = orig.apply(this, arguments);
        var p = P();
        if (p && p.flags.spoofCanvas && p.canvas.enabled && res && res.data) {
          addNoise(res.data, res.width, res.height, hardwareSeed(p), p.canvas.strength);
        }
        return res;
      };
    });

    function noisyCopy(source, w, h) {
      var tmp = document.createElement('canvas');
      tmp.width = w; tmp.height = h;
      var ctx = tmp.getContext('2d');
      ctx.drawImage(source, 0, 0);
      var img = origGetImageData.call(ctx, 0, 0, w, h);
      var p = P();
      addNoise(img.data, w, h, hardwareSeed(p), p.canvas.strength);
      var out = document.createElement('canvas');
      out.width = w; out.height = h;
      out.getContext('2d').putImageData(img, 0, 0);
      return out;
    }

    wrapMethod(HTMLCanvasElement.prototype, 'toDataURL', function (orig) {
      return function () {
        var p = P();
        if (!p || !p.flags.spoofCanvas || !p.canvas.enabled) return orig.apply(this, arguments);
        var args = arguments;
        try {
          var w = this.width, h = this.height;
          if (!w || !h) return orig.apply(this, arguments);
          return orig.call(noisyCopy(this, w, h), args[0], args[1]);
        } catch (e) { return orig.apply(this, arguments); }
      };
    });

    wrapMethod(HTMLCanvasElement.prototype, 'toBlob', function (orig) {
      return function () {
        var p = P();
        if (!p || !p.flags.spoofCanvas || !p.canvas.enabled) return orig.apply(this, arguments);
        var args = arguments;
        try {
          var w = this.width, h = this.height;
          if (!w || !h) return orig.apply(this, arguments);
          orig.call(noisyCopy(this, w, h), args[0], args[1]);
        } catch (e) { orig.apply(this, arguments); }
      };
    });

    if (window.OffscreenCanvas && OffscreenCanvas.prototype.convertToBlob) {
      var origConvert = OffscreenCanvas.prototype.convertToBlob;
      wrapMethod(OffscreenCanvas.prototype, 'convertToBlob', function (orig) {
        return function () {
          var p = P();
          if (!p || !p.flags.spoofCanvas || !p.canvas.enabled) return orig.apply(this, arguments);
          var self = this;
          var args = arguments;
          return orig.call(self).then(function (blob) {
            try {
              return createImageBitmap(blob).then(function (bmp) {
                var w = bmp.width, h = bmp.height;
                var tmp = new OffscreenCanvas(w, h);
                var ctx = tmp.getContext('2d');
                ctx.drawImage(bmp, 0, 0);
                var img = origGetImageData.call(ctx, 0, 0, w, h);
                addNoise(img.data, w, h, hardwareSeed(p), p.canvas.strength);
                tmp.getContext('2d').putImageData(img, 0, 0);
                return tmp.convertToBlob.apply(tmp, args);
              });
            } catch (e) { return blob; }
          });
        };
      });
    }
  }

  /* ------------------------------------------------------------------ *
   * WebGL
   * ------------------------------------------------------------------ */
  function installWebGL() {
    var protos = [window.WebGLRenderingContext, window.WebGL2RenderingContext]
      .filter(Boolean).map(function (Ctor) { return Ctor.prototype; }).filter(Boolean);
    protos.forEach(function (PROTO) {
      wrapMethod(PROTO, 'getParameter', function (orig) {
        return function (pname) {
          var p = P();
          if (p && p.flags.spoofWebGL && p.webgl.enabled) {
            var v = spoofedGLParam(p, pname, orig, this);
            if (v !== undefined) return v;
          }
          return orig.apply(this, arguments);
        };
      });

      wrapMethod(PROTO, 'getSupportedExtensions', function (orig) {
        return function () {
          var p = P();
          if (p && p.flags.spoofWebGL && p.webgl.enabled && p.webgl.extensions) {
            return p.webgl.extensions.slice();
          }
          return orig.apply(this, arguments);
        };
      });
    });
  }

  function spoofedGLParam(p, pname, orig, ctx) {
    var g = p.webgl;
    switch (pname) {
      case 0x9245: return g.vendor;          // UNMASKED_VENDOR_WEBGL
      case 0x9246: return g.renderer;        // UNMASKED_RENDERER_WEBGL
      case 0x1F01: return g.version;         // GL_VERSION
      case 0x8B8C: return g.shadingLanguage; // GL_SHADING_LANGUAGE_VERSION
      case 0x0D33: return g.maxTextureSize || 16384;  // MAX_TEXTURE_SIZE
      case 0x8E4F: return g.maxTextureSize || 16384;  // MAX_RENDERBUFFER_SIZE
      case 0x8DFB: return 4096;             // MAX_VERTEX_UNIFORM_VECTORS
      case 0x8DFD: return 1024;             // MAX_FRAGMENT_UNIFORM_VECTORS
      case 0x8DFC: return 15;               // MAX_VARYING_VECTORS
      case 0x8869: return 16;               // MAX_VERTEX_ATTRIBS
      case 0x8872: return 16;               // MAX_TEXTURE_IMAGE_UNITS
      case 0x0D3A: {                        // MAX_VIEWPORT_DIMS
        try {
          var dims = orig.call(ctx, 0x0D3A);
          if (dims && dims.length >= 2) return new Int32Array([16384, 16384]);
          return dims;
        } catch (e) { return undefined; }
      }
      default: return undefined;
    }
  }

  /* ------------------------------------------------------------------ *
   * WebAudio
   * ------------------------------------------------------------------ */
  function installAudio() {
    if (!window.AudioBuffer) return;
    wrapMethod(AudioBuffer.prototype, 'getChannelData', function (orig) {
      return function () {
        var data = orig.apply(this, arguments);
        var p = P();
        if (p && p.flags.spoofAudio && p.audio.enabled && data && !data.__veil) {
          try {
            var rnd = mulberry32((audioSeed(p) ^ 0x9e3779b9) >>> 0);
            var s = p.audio.strength;
            for (var i = 0; i < data.length; i++) data[i] += (rnd() * 2 - 1) * s;
            Object.defineProperty(data, '__veil', { value: true, enumerable: false, configurable: true });
          } catch (e) { /* ignore */ }
        }
        return data;
      };
    });

    if (window.AnalyserNode) {
      ['getFloatFrequencyData', 'getByteFrequencyData', 'getFloatTimeDomainData', 'getByteTimeDomainData'].forEach(function (name) {
        wrapMethod(AnalyserNode.prototype, name, function (orig) {
          return function (array) {
            var res = orig.apply(this, arguments);
            var p = P();
            if (p && p.flags.spoofAudio && p.audio.enabled && array && array.length) {
              try {
                var rnd = mulberry32((audioSeed(p) ^ 0x2f6e2b1d) >>> 0);
                var s = p.audio.strength * (name.indexOf('Byte') >= 0 ? 255 : 1);
                for (var i = 0; i < array.length; i++) {
                  array[i] = name.indexOf('Byte') >= 0
                    ? Math.max(0, Math.min(255, Math.round(array[i] + (rnd() * 2 - 1) * s)))
                    : array[i] + (rnd() * 2 - 1) * s;
                }
              } catch (e) { /* ignore */ }
            }
            return res;
          };
        });
      });
    }
  }

  /* ------------------------------------------------------------------ *
   * Timezone / Intl / Date
   * ------------------------------------------------------------------ */
  var RealDTF = Intl.DateTimeFormat;

  function tzOffsetMinutes(date, timeZone) {
    try {
      var dtf = new RealDTF('en-US', {
        timeZone: timeZone, hour12: false,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
      });
      var parts = dtf.formatToParts(date);
      var map = {};
      for (var i = 0; i < parts.length; i++) map[parts[i].type] = parts[i].value;
      var hour = (parseInt(map.hour, 10) || 0) % 24;
      var asUTC = Date.UTC(
        parseInt(map.year, 10), (parseInt(map.month, 10) || 1) - 1, parseInt(map.day, 10) || 1,
        hour, parseInt(map.minute, 10) || 0, parseInt(map.second, 10) || 0
      );
      return Math.round((date.getTime() - asUTC) / 60000);
    } catch (e) {
      return -date.getTimezoneOffset();
    }
  }

  function tzName(timeZone) {
    try {
      var parts = new RealDTF('en-US', { timeZone: timeZone, timeZoneName: 'long' }).formatToParts(new Date());
      for (var i = 0; i < parts.length; i++) if (parts[i].type === 'timeZoneName') return parts[i].value;
    } catch (e) { /* ignore */ }
    return 'Coordinated Universal Time';
  }

  function offsetLabel(offsetMinutes) {
    var sign = offsetMinutes < 0 ? '-' : '+';
    var abs = Math.abs(offsetMinutes);
    var h = Math.floor(abs / 60);
    var m = abs % 60;
    return 'GMT' + sign + (h < 10 ? '0' : '') + h + (m ? ':' + (m < 10 ? '0' : '') + m : '');
  }

  /**
   * Intl.DateTimeFormat takes (locales, options) — options are the SECOND
   * argument, so a single argument is locales and must never be overwritten.
   */
  function withTimezone(args) {
    var p = P();
    if (!p || !p.flags.spoofTimezone) return args;
    var list = Array.prototype.slice.call(args);
    var opts = Object.assign({}, list[1] || {});
    if (opts.timeZone === undefined) opts.timeZone = p.timezone;
    while (list.length < 2) list.push(undefined);
    list[1] = opts;
    return list;
  }

  function installTime() {
    // Intl.DateTimeFormat: force the spoofed timezone + locale.
    try {
      Intl.DateTimeFormat = new Proxy(RealDTF, {
        construct: function (target, args) {
          return Reflect.construct(target, withTimezone(args));
        },
        apply: function (target, thisArg, args) {
          return Reflect.apply(target, thisArg, withTimezone(args));
        }
      });
    } catch (e) { /* ignore */ }

    // Intl.NumberFormat: force the spoofed locale (thousands separators leak locale).
    try {
      var RealNF = Intl.NumberFormat;
      Intl.NumberFormat = new Proxy(RealNF, {
        construct: function (target, args) {
          var p = P();
          if (p && p.flags.spoofUA) {
            args = Array.prototype.slice.call(args);
            if (args[0] === undefined) args[0] = p.language;
            else if (typeof args[0] === 'string') args[0] = args[0];
          }
          return Reflect.construct(target, args);
        },
        apply: function (target, thisArg, args) {
          var p = P();
          if (p && p.flags.spoofUA && args[0] === undefined) args = [p.language];
          return Reflect.apply(target, thisArg, args);
        }
      });
    } catch (e) { /* ignore */ }

    wrapMethod(Date.prototype, 'getTimezoneOffset', function (orig) {
      return function () {
        var p = P();
        if (p && p.flags.spoofTimezone) return tzOffsetMinutes(this, p.timezone);
        return orig.apply(this, arguments);
      };
    });

    wrapMethod(Date.prototype, 'toString', function (orig) {
      return function () {
        var p = P();
        if (!p || !p.flags.spoofTimezone) return orig.apply(this, arguments);
        var offset = tzOffsetMinutes(this, p.timezone);
        return this.toLocaleString('en-US', { timeZone: p.timezone, weekday: 'short', year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) +
          ' ' + offsetLabel(offset) + ' (' + tzName(p.timezone) + ')';
      };
    });

    wrapMethod(Date.prototype, 'toLocaleString', function (orig) {
      return function () {
        var p = P();
        if (!p || !p.flags.spoofTimezone) return orig.apply(this, arguments);
        return new RealDTF(p.language, { timeZone: p.timezone, dateStyle: 'medium', timeStyle: 'medium' }).format(this);
      };
    });

    wrapMethod(Date.prototype, 'toLocaleDateString', function (orig) {
      return function () {
        var p = P();
        if (!p || !p.flags.spoofTimezone) return orig.apply(this, arguments);
        return new RealDTF(p.language, { timeZone: p.timezone, dateStyle: 'medium' }).format(this);
      };
    });

    wrapMethod(Date.prototype, 'toLocaleTimeString', function (orig) {
      return function () {
        var p = P();
        if (!p || !p.flags.spoofTimezone) return orig.apply(this, arguments);
        return new RealDTF(p.language, { timeZone: p.timezone, timeStyle: 'medium' }).format(this);
      };
    });
  }

  /* ------------------------------------------------------------------ *
   * Geolocation + permissions
   * ------------------------------------------------------------------ */
  function makePosition(p, timestamp) {
    var geo = p.geolocation;
    var coords = {
      latitude: geo.latitude,
      longitude: geo.longitude,
      accuracy: geo.accuracy,
      altitude: null,
      altitudeAccuracy: null,
      heading: null,
      speed: null,
      toJSON: function () {
        return {
          latitude: geo.latitude, longitude: geo.longitude, accuracy: geo.accuracy,
          altitude: null, altitudeAccuracy: null, heading: null, speed: null
        };
      }
    };
    return { coords: coords, timestamp: timestamp, toJSON: function () { return { coords: coords.toJSON(), timestamp: timestamp }; } };
  }

  function installGeolocation() {
    if (!window.Geolocation) return;
    var GP = Geolocation.prototype;

    wrapMethod(GP, 'getCurrentPosition', function (orig) {
      return function (success, error, options) {
        var p = P();
        if (!p || !p.flags.spoofGeo || !p.geolocation.enabled) return orig.apply(this, arguments);
        var pos = makePosition(p, Date.now());
        setTimeout(function () { try { success(pos); } catch (e) { /* ignore */ } }, 25);
      };
    });

    wrapMethod(GP, 'watchPosition', function (orig) {
      return function (success, error, options) {
        var p = P();
        if (!p || !p.flags.spoofGeo || !p.geolocation.enabled) return orig.apply(this, arguments);
        var id = Math.floor(Math.random() * 1e9);
        var pos = makePosition(p, Date.now());
        setTimeout(function () { try { success(pos, id); } catch (e) { /* ignore */ } }, 25);
        return id;
      };
    });

    wrapMethod(GP, 'clearWatchPosition', function (orig) {
      return function (id) {
        var p = P();
        if (!p || !p.flags.spoofGeo || !p.geolocation.enabled) return orig.apply(this, arguments);
        /* spoofed watch ids are synthetic */
      };
    });

    if (window.Permissions) {
      wrapMethod(Permissions.prototype, 'query', function (orig) {
        return function (desc) {
          var p = P();
          if (p && p.flags.spoofGeo && desc && desc.name === 'geolocation') {
            return Promise.resolve({
              state: p.geolocation.enabled ? 'granted' : 'denied',
              name: 'geolocation',
              onchange: null
            });
          }
          return orig.apply(this, arguments);
        };
      });
    }
  }

  /* ------------------------------------------------------------------ *
   * WebRTC
   * ------------------------------------------------------------------ */
  var RTC_GLOBALS = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel',
    'RTCSessionDescription', 'RTCIceCandidate', 'RTCIceTransport', 'RTCRtpTransceiver',
    'RTCSctpTransport'];
  var RTC_ORIGINALS = null;

  function captureRTC() {
    if (RTC_ORIGINALS) return;
    RTC_ORIGINALS = {};
    RTC_GLOBALS.forEach(function (name) { RTC_ORIGINALS[name] = window[name]; });
  }

  /** Hard block / restore of the whole WebRTC API, driven by the profile. */
  function applyRTCVisibility() {
    captureRTC();
    var p = P();
    var block = !!(p && p.flags && p.flags.blockWebRTC);
    RTC_GLOBALS.forEach(function (name) {
      try {
        if (block) {
          delete window[name];
        } else if (window[name] === undefined && RTC_ORIGINALS[name] !== undefined) {
          window[name] = RTC_ORIGINALS[name];
        }
      } catch (e) { /* ignore */ }
    });
  }
  function rewriteSdp(sdp, p) {
    var fakeIp = p.webRTC.publicIp || '203.0.113.45';
    var lines = sdp.split(/\r\n|\n/);
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (line.indexOf('a=candidate:') === 0) {
        var parts = line.split(' ');
        // a=candidate:<foundation> <component> <proto> <priority> <address> <port> typ <type> ...
        var type = '';
        var typeIdx = parts.indexOf('typ');
        if (typeIdx >= 0 && parts[typeIdx + 1]) type = parts[typeIdx + 1];
        if (type === 'host' && p.webRTC.blockLocal) continue; // drop LAN candidates
        if (parts.length > 5) {
          parts[4] = fakeIp;
          line = parts.join(' ');
        }
      }
      out.push(line);
    }
    return out.join('\r\n');
  }

  function installWebRTC() {
    if (!window.RTCPeerConnection) return;

    // Hard blocking is applied when the profile arrives (see applyRTCVisibility).
    wrapMethod(RTCPeerConnection.prototype, 'setLocalDescription', function (orig) {
      return function (desc) {
        var p = P();
        if (p && p.flags.spoofWebRTC && p.webRTC.enabled && desc && desc.sdp) {
          desc = { type: desc.type, sdp: rewriteSdp(desc.sdp, p) };
        }
        return orig.apply(this, [desc]);
      };
    });

    wrapMethod(RTCPeerConnection.prototype, 'createOffer', function (orig) {
      return function () {
        var self = this;
        var args = arguments;
        return orig.apply(this, args).then(function (offer) {
          var p = P();
          if (p && p.flags.spoofWebRTC && p.webRTC.enabled && offer && offer.sdp) {
            offer.sdp = rewriteSdp(offer.sdp, p);
          }
          return offer;
        });
      };
    });
  }

  /* ------------------------------------------------------------------ *
   * Fonts
   * ------------------------------------------------------------------ */
  function installFonts() {
    if (!window.FontFaceSet) return;
    wrapMethod(FontFaceSet.prototype, 'check', function (orig) {
      return function (font) {
        var p = P();
        if (!p || !p.flags.spoofFonts) return orig.apply(this, arguments);
        var text = String(font || '');
        var m = /^\s*(?:normal|small-caps)?\s*(?:[\d.]+(?:px|pt|em|rem|%)?\s+)?(?:["']?)([^"']+?)["']?\s*(?:,|$)/.exec(text);
        var family = (m ? m[1] : text).trim().toLowerCase();
        if (!family) return orig.apply(this, arguments);
        // A font is only reported as available when it belongs to the
        // claimed OS *and* the browser can actually render it — claiming a
        // font you do not have is exactly what font-metric checks catch.
        var allowed = (p.fonts && p.fonts.allowed) || [];
        var listed = false;
        for (var i = 0; i < allowed.length; i++) {
          if (family.indexOf(String(allowed[i]).toLowerCase()) >= 0) { listed = true; break; }
        }
        if (!listed) return false;
        return orig.apply(this, arguments);
      };
    });
  }

  /* ------------------------------------------------------------------ *
   * Speech synthesis
   * ------------------------------------------------------------------ */
  function installSpeech() {
    if (!window.speechSynthesis) return;
    var SP = window.SpeechSynthesis ? SpeechSynthesis.prototype : null;
    if (!SP) return;
    wrapMethod(SP, 'getVoices', function (orig) {
      return function () {
        var p = P();
        if (p && p.flags.spoofSpeech && p.speech && p.speech.voices && p.speech.voices.length) {
          return p.speech.voices.map(function (v) { return Object.assign({}, v); });
        }
        return orig.apply(this, arguments);
      };
    });
  }

  /* ------------------------------------------------------------------ *
   * Timing jitter (off by default — can break timing-sensitive sites)
   * ------------------------------------------------------------------ */
  function installTiming() {
    if (!window.Performance) return;

    // Quantise the clock so the execution-speed fingerprint of the JS engine
    // cannot be reconstructed from timer resolution.
    wrapMethod(Performance.prototype, 'now', function (orig) {
      return function () {
        var p = P();
        if (!p || !p.flags.normalizeTiming) return orig.apply(this, arguments);
        var v = orig.apply(this, arguments);
        return Math.floor(v * 10) / 10; // 0.1 ms resolution
      };
    });

    wrapMethod(Date, 'now', function (orig) {
      return function () {
        var p = P();
        if (!p || !p.flags.normalizeTiming) return orig.apply(this, arguments);
        return Math.floor(orig.apply(this, arguments)); // 1 ms resolution
      };
    });

    // Optional jitter (off by default: it can break timing-sensitive sites).
    wrapMethod(Performance.prototype, 'now', function (orig) {
      return function () {
        var p = P();
        if (!p || !p.flags.spoofTiming) return orig.apply(this, arguments);
        var v = orig.apply(this, arguments);
        var rnd = mulberry32((hardwareSeed(p) ^ Math.floor(v)) >>> 0);
        return v + rnd() * 0.8;
      };
    });
  }

  /* ------------------------------------------------------------------ *
   * window.chrome (Chromium-only marker)
   * ------------------------------------------------------------------ */
  function applyChromeVisibility() {
    var p = P();
    var chromium = !p || !p.flags.hideChrome || p.browser === 'chrome' || p.browser === 'edge' ||
      p.browser === 'brave' || p.browser === 'opera';
    try {
      if (!chromium) {
        delete window.chrome;
      } else if (!window.chrome) {
        window.chrome = {
          runtime: {},
          csi: function () { return { startE: Date.now(), pageT: 1e6, tran: 15 }; },
          loadTimes: function () { return { commitLoadTime: Date.now() / 1000, finishDocumentLoadTime: Date.now() / 1000 }; },
          app: { isInstalled: false, InstallState: {}, RunningState: {} }
        };
      }
    } catch (e) { /* ignore */ }
  }

  /* ------------------------------------------------------------------ *
   * Device identity surfaces
   *
   * The IMEI, the Android ID and the phone number are native identifiers:
   * no web page can read them, so there is nothing for an extension to
   * spoof there. What a page *can* read are the hardware identifiers next
   * to them - paired Bluetooth/USB/HID devices, camera labels, the model
   * of the security key, screen posture, sensor readings and the
   * permission states a previous visit left behind. Those are what this
   * section rewrites.
   * ------------------------------------------------------------------ */

  function installPairedDevices() {
    function hideList(proto, name) {
      if (!proto) return;
      wrapMethod(proto, name, function () {
        return function () { return Promise.resolve([]); };
      });
    }
    function rejectRequest(proto, name) {
      if (!proto) return;
      wrapMethod(proto, name, function () {
        return function () {
          try {
            return Promise.reject(new DOMException('No matching device found.', 'NotFoundError'));
          } catch (e) {
            return Promise.reject(new Error('No matching device found.'));
          }
        };
      });
    }

    // A paired device list names the real hardware ("Galaxy Buds3 Pro",
    // "Pixel Watch 3", "Keychron K3") and survives across sites.
    if (window.USB) {
      hideList(USB.prototype, 'getDevices');
      hideList(USB.prototype, 'getPorts');
      rejectRequest(USB.prototype, 'requestDevice');
      rejectRequest(USB.prototype, 'requestPort');
    }
    if (window.HID) {
      hideList(HID.prototype, 'getDevices');
      rejectRequest(HID.prototype, 'requestDevice');
    }
    if (window.Bluetooth) {
      hideList(Bluetooth.prototype, 'getDevices');
      rejectRequest(Bluetooth.prototype, 'requestDevice');
    }
    if (window.Serial) {
      hideList(Serial.prototype, 'getPorts');
      rejectRequest(Serial.prototype, 'requestPort');
    }
  }

  /* ------------------------------------------------------------------ *
   * Appearance preferences (colour scheme, motion, contrast)
   * ------------------------------------------------------------------ */

  var APPEARANCE_FEATURES = [
    'prefers-color-scheme',
    'prefers-reduced-motion',
    'prefers-contrast',
    'prefers-reduced-data',
    'forced-colors',
    'inverted-colors'
  ];

  function appearanceValue(p, feature) {
    var a = (p && p.appearance) || {};
    if (Object.prototype.hasOwnProperty.call(a, feature)) return a[feature];
    return 'no-preference';
  }

  function makeMediaQueryList(query, matches) {
    var listeners = [];
    var mql = {
      media: String(query),
      matches: !!matches,
      onchange: null,
      addListener: function (fn) { if (typeof fn === 'function') listeners.push(fn); },
      removeListener: function (fn) {
        var i = listeners.indexOf(fn);
        if (i !== -1) listeners.splice(i, 1);
      },
      addEventListener: function (type, fn) {
        if (type === 'change' && typeof fn === 'function') listeners.push(fn);
      },
      removeEventListener: function (type, fn) {
        if (type !== 'change') return;
        var i = listeners.indexOf(fn);
        if (i !== -1) listeners.splice(i, 1);
      },
      dispatchEvent: function () { return true; },
      toJSON: function () { return { media: mql.media, matches: mql.matches }; }
    };
    return mql;
  }

  function installAppearance() {
    var orig = window.matchMedia;
    if (typeof orig !== 'function') return;

    function evaluate(query) {
      var p = P();
      var q = String(query || '').toLowerCase();
      var feature = null;
      var value = null;
      for (var i = 0; i < APPEARANCE_FEATURES.length; i++) {
        if (q.indexOf(APPEARANCE_FEATURES[i]) !== -1) { feature = APPEARANCE_FEATURES[i]; break; }
      }
      if (feature) {
        value = appearanceValue(p, feature);
      } else {
        for (var j = 0; j < INPUT_FEATURES.length; j++) {
          // "(pointer-events: none)" must not be mistaken for "(pointer: ...)"
          if (new RegExp('\\(\\s*' + INPUT_FEATURES[j] + '\\s*[:)]').test(q)) {
            feature = INPUT_FEATURES[j];
            break;
          }
        }
        if (!feature) return null;
        value = inputValue(p, feature);
      }
      var re = new RegExp('\\(\\s*' + feature + '\\s*:\\s*([a-z-]+)\\s*\\)');
      var m = q.match(re);
      var wanted = m ? m[1] : null;
      var featureMatches;
      if (wanted) {
        featureMatches = (wanted === 'no-preference') ? (value === 'no-preference') : (value === wanted);
      } else {
        featureMatches = !(value === 'no-preference' || value === 'none');
      }

      // The rest of a compound query is evaluated by the real implementation.
      var rest = q.replace(re, ' ').replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').trim();
      var negate = false;
      if (rest.indexOf('not ') === 0) { negate = true; rest = rest.slice(4).trim(); }
      if (rest.indexOf('and ') === 0) rest = rest.slice(4).trim();
      if (rest.indexOf('or ') === 0) rest = rest.slice(3).trim();
      var restMatches = true;
      if (rest) {
        try { restMatches = !!orig.call(window, rest).matches; } catch (e) { restMatches = true; }
      }
      return negate ? (!featureMatches && restMatches) : (featureMatches && restMatches);
    }

    try {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        enumerable: true,
        writable: true,
        value: function (query) {
          var p = P();
          if (!p || !p.flags.spoofAppearance) return orig.call(window, query);
          var result = evaluate(query);
          if (result === null) return orig.call(window, query);
          return makeMediaQueryList(query, result);
        }
      });
    } catch (e) { /* ignore */ }
  }

  /* ------------------------------------------------------------------ *
   * Posture: foldable state and screen orientation
   * ------------------------------------------------------------------ */

  var POSTURE_DESCRIPTOR = null;

  function postureGetter() {
    return function () {
      var p = P();
      if (!p || !p.flags.spoofPosture) return REAL.devicePosture;
      var posture = p.posture || {};
      // Only a foldable is ever "folded"; a flat device reports
      // "continuous", whatever the real machine looks like.
      var type = p.mobile ? (posture.type || 'continuous') : 'continuous';
      return {
        type: type,
        onchange: null,
        addEventListener: function () {},
        removeEventListener: function () {}
      };
    };
  }

  function installPostureGetter() {
    patch(Navigator.prototype, 'devicePosture', postureGetter());
  }

  function installPosture() {
    POSTURE_DESCRIPTOR = Object.getOwnPropertyDescriptor(Navigator.prototype, 'devicePosture');
    installPostureGetter();

    if (window.ScreenOrientation && ScreenOrientation.prototype) {
      patch(ScreenOrientation.prototype, 'angle', function () {
        var p = P();
        if (!p || !p.flags.spoofPosture) return REAL.orientationAngle;
        var posture = p.posture || {};
        return typeof posture.angle === 'number' ? posture.angle : 0;
      });
      patch(ScreenOrientation.prototype, 'type', function () {
        var p = P();
        if (!p || !p.flags.spoofPosture) return REAL.orientationType;
        var posture = p.posture || {};
        return posture.orientation || 'landscape-primary';
      });
    }
  }

  /**
   * Chrome only exposes navigator.devicePosture on foldables and tablets.
   * A desktop profile must not have the property at all, otherwise the
   * mere presence of the API gives the claim away.
   */
  function applyPostureExposure() {
    var p = P();
    if (!p) {
      // Extension switched off: hand the page its own property back.
      try {
        if (POSTURE_DESCRIPTOR) {
          Object.defineProperty(Navigator.prototype, 'devicePosture', POSTURE_DESCRIPTOR);
        } else {
          delete Navigator.prototype.devicePosture;
        }
      } catch (e) { /* ignore */ }
      return;
    }
    var chromium = p.browser === 'chrome' || p.browser === 'edge' ||
      p.browser === 'brave' || p.browser === 'opera';
    if (chromium && p.flags.spoofPosture) {
      // Chromium ships the Device Posture API on every platform.
      installPostureGetter();
      return;
    }
    // Firefox and Safari do not implement it at all.
    try { delete Navigator.prototype.devicePosture; } catch (e) { /* ignore */ }
  }

  /* ------------------------------------------------------------------ *
   * Motion sensors
   * ------------------------------------------------------------------ */

  function overrideEventValue(ev, name, value) {
    try {
      Object.defineProperty(ev, name, {
        configurable: true,
        enumerable: true,
        get: function () { return value; }
      });
      return true;
    } catch (e) { return false; }
  }

  function installMotion() {
    try {
      window.addEventListener('deviceorientation', function (ev) {
        var p = P();
        if (!p || !p.flags.spoofMotion) return;
        if (!p.mobile) {
          // A desktop has no orientation sensor at all.
          try { ev.stopImmediatePropagation(); } catch (e) { /* ignore */ }
          return;
        }
        var o = (p.motion && p.motion.orientation) || {};
        overrideEventValue(ev, 'alpha', o.alpha || 0);
        overrideEventValue(ev, 'beta', o.beta || 0);
        overrideEventValue(ev, 'gamma', o.gamma || 0);
        overrideEventValue(ev, 'absolute', o.absolute !== false);
      }, true);

      window.addEventListener('devicemotion', function (ev) {
        var p = P();
        if (!p || !p.flags.spoofMotion) return;
        if (!p.mobile) {
          try { ev.stopImmediatePropagation(); } catch (e) { /* ignore */ }
          return;
        }
        var a = (p.motion && p.motion.acceleration) || {};
        var x = a.x || 0;
        var y = a.y || 0;
        var z = a.z || 0;
        overrideEventValue(ev, 'acceleration', { x: x, y: y, z: z });
        overrideEventValue(ev, 'accelerationIncludingGravity', { x: x, y: y, z: z - 9.81 });
        overrideEventValue(ev, 'rotationRate', { alpha: 0, beta: 0, gamma: 0 });
        overrideEventValue(ev, 'interval', 16);
      }, true);
    } catch (e) { /* ignore */ }
  }

  /* ------------------------------------------------------------------ *
   * Permission states
   *
   * "granted" for the camera means the user already allowed this site to
   * use it, which is a strong signal that the browser is a real, used
   * one. Every permission is reported as "prompt" instead.
   * ------------------------------------------------------------------ */

  var GENERIC_PERMISSIONS = [
    'accelerometer', 'accessibility-events', 'ambient-light-sensor', 'background-sync',
    'bluetooth', 'camera', 'capture-handler', 'clipboard-read', 'clipboard-write',
    'display-capture', 'gyroscope', 'idle-detection', 'local-fonts', 'magnetometer',
    'microphone', 'midi', 'nfc', 'notifications', 'payment-handler', 'persistent-storage',
    'push', 'screen-wake-lock', 'sensor', 'speaker-selection', 'storage-access',
    'top-level-storage-access', 'window-management', 'window-placement'
  ];

  function installPermissions() {
    if (!window.Permissions) return;
    wrapMethod(Permissions.prototype, 'query', function (orig) {
      return function (desc) {
        var p = P();
        if (p && p.flags.spoofPermissionState && desc && desc.name) {
          var name = String(desc.name);
          // 'geolocation' is owned by the geolocation patch.
          if (name !== 'geolocation' && GENERIC_PERMISSIONS.indexOf(name) !== -1) {
            return Promise.resolve({ state: 'prompt', name: name, onchange: null });
          }
        }
        return orig.apply(this, arguments);
      };
    });
  }

  /* ------------------------------------------------------------------ *
   * WebAuthn: the security key / platform authenticator
   *
   * The AAGUID identifies the authenticator model exactly ("Google Titan",
   * "YubiKey 5", "Windows Hello"). Unsigned ("none") attestation can be
   * edited safely; a signed one is covered by the signature, so it is
   * left alone rather than breaking the site's verification.
   * ------------------------------------------------------------------ */

  function readCborHead(bytes, i) {
    if (i >= bytes.length) return null;
    var b = bytes[i];
    var major = b >> 5;
    var ai = b & 31;
    var len = 0;
    i += 1;
    if (ai < 24) { len = ai; }
    else if (ai === 24) { if (i + 1 > bytes.length) return null; len = bytes[i]; i += 1; }
    else if (ai === 25) { if (i + 2 > bytes.length) return null; len = (bytes[i] << 8) | bytes[i + 1]; i += 2; }
    else if (ai === 26) {
      if (i + 4 > bytes.length) return null;
      len = bytes[i] * 16777216 + (bytes[i + 1] << 16) + (bytes[i + 2] << 8) + bytes[i + 3];
      i += 4;
    } else { return null; }
    return { major: major, len: len, next: i };
  }

  function skipCborValue(bytes, head) {
    var i = head.next;
    var len = head.len;
    var n;
    var h;
    switch (head.major) {
      case 0: case 1: return i;
      case 2: case 3: return i + len;
      case 4:
        for (n = 0; n < len; n++) {
          h = readCborHead(bytes, i);
          if (!h) return -1;
          i = skipCborValue(bytes, h);
          if (i < 0) return -1;
        }
        return i;
      case 5:
        for (n = 0; n < len * 2; n++) {
          h = readCborHead(bytes, i);
          if (!h) return -1;
          i = skipCborValue(bytes, h);
          if (i < 0) return -1;
        }
        return i;
      case 6:
        h = readCborHead(bytes, i);
        if (!h) return -1;
        return skipCborValue(bytes, h);
      case 7: return i;
      default: return -1;
    }
  }

  function parseAttestation(bytes) {
    try {
      var head = readCborHead(bytes, 0);
      if (!head || head.major !== 5) return null;
      var i = head.next;
      var fmt = null;
      var authDataOffset = -1;
      var k;
      var key;
      for (var n = 0; n < head.len; n++) {
        var kh = readCborHead(bytes, i);
        if (!kh || kh.major !== 3) return null;
        key = '';
        for (k = 0; k < kh.len; k++) key += String.fromCharCode(bytes[kh.next + k]);
        i = kh.next + kh.len;
        var vh = readCborHead(bytes, i);
        if (!vh) return null;
        if (key === 'fmt' && vh.major === 3) {
          fmt = '';
          for (k = 0; k < vh.len; k++) fmt += String.fromCharCode(bytes[vh.next + k]);
          i = vh.next + vh.len;
        } else if (key === 'authData' && vh.major === 2) {
          authDataOffset = vh.next;
          i = vh.next + vh.len;
        } else {
          i = skipCborValue(bytes, vh);
          if (i < 0) return null;
        }
      }
      if (authDataOffset < 0) return null;
      return { fmt: fmt, authDataOffset: authDataOffset };
    } catch (e) { return null; }
  }

  function stripAaguid(credential) {
    try {
      if (!credential || !credential.response) return;
      var raw = credential.response.attestationObject;
      if (!raw || !raw.byteLength) return;
      var bytes = new Uint8Array(raw.slice(0));
      var info = parseAttestation(bytes);
      if (!info || info.fmt !== 'none') return;
      var offset = info.authDataOffset + 37;   // rpIdHash (32) + flags (1) + counter (4)
      if (offset + 16 > bytes.length) return;
      for (var i = 0; i < 16; i++) bytes[offset + i] = 0;
      try {
        Object.defineProperty(credential.response, 'attestationObject', {
          configurable: true,
          enumerable: true,
          writable: false,
          value: bytes.buffer
        });
      } catch (e) { /* ignore */ }
    } catch (e) { /* ignore */ }
  }

  function installAuthenticator() {
    if (!window.PublicKeyCredential) return;

    try {
      var origStatic = PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable;
      if (typeof origStatic === 'function') {
        Object.defineProperty(PublicKeyCredential, 'isUserVerifyingPlatformAuthenticatorAvailable', {
          configurable: true,
          enumerable: true,
          writable: true,
          value: function () {
            var p = P();
            if (p && p.flags.hideAuthenticator) return Promise.resolve(false);
            return origStatic.apply(this, arguments);
          }
        });
      }
    } catch (e) { /* ignore */ }

    try {
      var creds = navigator.credentials;
      if (!creds || typeof creds.get !== 'function') return;
      var origGet = creds.get;
      Object.defineProperty(creds, 'get', {
        configurable: true,
        enumerable: true,
        writable: true,
        value: function () {
          var self = this;
          var args = arguments;
          return origGet.apply(self, args).then(function (result) {
            var p = P();
            if (p && p.flags.hideAuthenticator) stripAaguid(result);
            return result;
          });
        }
      });
    } catch (e) { /* ignore */ }
  }

  /* ------------------------------------------------------------------ *
   * Remaining device signals
   *
   * Everything here is a signal that a scripted scanner can read but
   * that the obvious overrides do not touch: a phone that still claims a
   * fine pointer, an Arabic locale that still reports the gregorian
   * calendar, a second monitor, a connected gamepad, an XR headset.
   * ------------------------------------------------------------------ */

  var INPUT_FEATURES = ['any-pointer', 'pointer', 'any-hover', 'hover'];

  function inputValue(p, feature) {
    var input = (p && p.input) || {};
    if (feature === 'pointer') return input.pointer || 'fine';
    if (feature === 'any-pointer') return input.anyPointer || input.pointer || 'fine';
    if (feature === 'hover') return input.hover || 'hover';
    if (feature === 'any-hover') return input.anyHover || input.hover || 'hover';
    return 'no-preference';
  }

  /**
   * The visual viewport. The width and height stay tied to the real
   * viewport - a claimed screen that does not match window.innerWidth
   * would be a contradiction - but the zoom state is normalised.
   */
  function installViewport() {
    if (!window.VisualViewport || !VisualViewport.prototype) return;
    var VP = VisualViewport.prototype;
    patch(VP, 'scale', function () { return 1; });
    patch(VP, 'offsetLeft', function () { return 0; });
    patch(VP, 'offsetTop', function () { return 0; });
    patch(VP, 'pageLeft', function () { return 0; });
    patch(VP, 'pageTop', function () { return 0; });
  }

  /**
   * The calendar and the numbering system. A profile that claims
   * de-DE but reports "islamic-umalqura" or "arab" gives the region away.
   */
  function installIntlExtras() {
    function decorate(out) {
      var p = P();
      if (!p || !p.flags.spoofTimezone || !p.intl) return out;
      if (p.intl.calendar) out.calendar = p.intl.calendar;
      if (p.intl.numberingSystem) out.numberingSystem = p.intl.numberingSystem;
      return out;
    }
    try {
      var dtfProto = RealDTF.prototype;
      var origDtf = dtfProto.resolvedOptions;
      dtfProto.resolvedOptions = asNative(function () {
        return decorate(origDtf.apply(this, arguments));
      }, 'resolvedOptions', 'function', origDtf.length);
    } catch (e) { /* ignore */ }
    try {
      var nfProto = Intl.NumberFormat.prototype;
      var origNf = nfProto.resolvedOptions;
      nfProto.resolvedOptions = asNative(function () {
        return decorate(origNf.apply(this, arguments));
      }, 'resolvedOptions', 'function', origNf.length);
    } catch (e) { /* ignore */ }
  }

  /** Notification.permission is "granted" only on a profile that has been used. */
  function installNotifications() {
    if (!window.Notification) return;
    try {
      var desc = Object.getOwnPropertyDescriptor(Notification, 'permission');
      if (!desc || desc.configurable === false) return;
      Object.defineProperty(Notification, 'permission', {
        configurable: true,
        enumerable: desc.enumerable,
        get: asNative(function () {
          var p = P();
          if (p && p.flags.spoofPermissionState) return 'default';
          return desc.get ? desc.get.call(Notification) : 'default';
        }, 'get permission', 'getter', 0)
      });
    } catch (e) { /* ignore */ }
  }

  /** A connected controller is a hardware signal, and there is rarely one. */
  function installGamepads() {
    wrapMethod(Navigator.prototype, 'getGamepads', function (orig) {
      return function () {
        var p = P();
        if (p && p.flags.spoofHardware && p.input && !p.input.gamepad) return [];
        return orig.apply(this, arguments);
      };
    });
    try {
      window.addEventListener('gamepadconnected', function (ev) {
        var p = P();
        if (p && p.flags.spoofHardware && p.input && !p.input.gamepad) {
          try { ev.stopImmediatePropagation(); } catch (e) { /* ignore */ }
        }
      }, true);
    } catch (e) { /* ignore */ }
  }

  /**
   * mediaCapabilities reports which codecs the real GPU can decode, which
   * contradicts a spoofed renderer. The answer is flattened to what a
   * current device reports.
   */
  function installMediaCapabilities() {
    if (!window.MediaCapabilities || !MediaCapabilities.prototype) return;
    var MP = MediaCapabilities.prototype;
    var plain = { supported: true, smooth: true, powerEfficient: true };
    function answer(orig) {
      return function () {
        var p = P();
        if (p && p.flags.spoofHardware) {
          return Promise.resolve({ supported: plain.supported, smooth: plain.smooth, powerEfficient: plain.powerEfficient });
        }
        return orig.apply(this, arguments);
      };
    }
    wrapMethod(MP, 'decodingInfo', function (orig) { return answer(orig); });
    wrapMethod(MP, 'encodingInfo', function (orig) { return answer(orig); });
  }

  /** A second monitor is a strong hint about the machine. */
  function installDisplay() {
    if (!window.Screen || !Screen.prototype) return;
    patch(Screen.prototype, 'isExtended', function () {
      var p = P();
      if (p && p.flags.spoofScreen && p.input) return !!p.input.extendedDisplay;
      return REAL.screen.isExtended;
    });
  }

  /** An XR headset would be obvious in the user agent anyway. */
  function installXR() {
    if (!window.XRSystem || !XRSystem.prototype) return;
    wrapMethod(XRSystem.prototype, 'isSessionSupported', function (orig) {
      return function () {
        var p = P();
        if (p && p.flags.spoofHardware && p.input && !p.input.xr) return Promise.resolve(false);
        return orig.apply(this, arguments);
      };
    });
  }

  /**
   * Globals that only exist in a specific browser. Brave's navigator.brave
   * or Opera's window.opera give the real vendor away in one line.
   */
  var VENDOR_GLOBALS = ['brave', 'opera', 'samsung', 'duckduckgo', 'vivaldi', 'yandex', 'coccoc'];

  function installVendorGlobals() {
    var p = P();
    if (!p || !p.flags.spoofUA) return;
    VENDOR_GLOBALS.forEach(function (name) {
      if (name === p.browser) return;
      try { if (name in navigator) delete navigator[name]; } catch (e) { /* ignore */ }
      try { if (window[name]) delete window[name]; } catch (e) { /* ignore */ }
    });
  }

  /* ------------------------------------------------------------------ *
   * Boot
   * ------------------------------------------------------------------ */
  function boot() {
    captureReal();
    try {
      var conn = navigator.connection || {};
      REAL.connectionRtt = conn.rtt;
      REAL.connectionDownlink = conn.downlink;
      REAL.connectionEffectiveType = conn.effectiveType;
      REAL.connectionType = conn.type;
      REAL.connectionSaveData = conn.saveData;
    } catch (e) { /* ignore */ }

    installNavigator();
    installScreen();
    installCanvas();
    installWebGL();
    installAudio();
    installTime();
    installGeolocation();
    captureRTC();
    installWebRTC();
    installFonts();
    installSpeech();
    installTiming();
    installPairedDevices();
    installAppearance();
    installPosture();
    installMotion();
    installPermissions();
    installAuthenticator();
    installViewport();
    installIntlExtras();
    installNotifications();
    installGamepads();
    installMediaCapabilities();
    installDisplay();
    installXR();
    installVendorGlobals();

    var api = {
      setConfig: setConfig,
      /** The random channel this page load negotiated with the bridge. */
      channel: function () { return CHANNEL; },
      stealth: function () {
        return {
          nativeMasking: NATIVE_FNS.size > 0,
          maskedFunctions: NATIVE_FNS.size,
          hiddenHandle: !!HANDLE_KEY && HIDDEN_KEYS.has(HANDLE_KEY),
          randomChannel: !!(CHANNEL && CHANNEL !== FALLBACK_CHANNEL),
          fallbackChannel: CHANNEL === FALLBACK_CHANNEL
        };
      },
      /**
       * Reports what the current machine cannot honestly imitate: fonts the
       * claimed OS would have but this system does not, and whether the
       * claimed GPU is a software rasteriser.
       */
      diagnose: function () {
        var p = P();
        var out = { enabled: !!p, missingFonts: [], fontCount: 0, softwareGpu: false, notes: [] };
        if (!p) return out;
        var allowed = (p.fonts && p.fonts.allowed) || [];
        out.fontCount = allowed.length;
        var renderer = String((p.webgl && p.webgl.renderer) || '');
        if (/swiftshader|llvmpipe|software/i.test(renderer)) {
          out.softwareGpu = true;
          out.notes.push('The claimed GPU renderer is a software rasteriser (SwiftShader/llvmpipe) - a server that renders and compares pixels can tell.');
        }
        try {
          var probe = ['Helvetica Neue', 'Calibri', 'Roboto', 'DejaVu Sans', 'Menlo', 'Segoe UI'];
          allowed.slice(0, 400).forEach(function (f) {
            if (probe.indexOf(f) === -1) return;
            try { if (!document.fonts.check('12px "' + f + '"')) out.missingFonts.push(f); } catch (e) { /* ignore */ }
          });
          if (out.missingFonts.length) {
            out.notes.push('This system does not have ' + out.missingFonts.join(', ') +
              ' installed, so text rendered into a canvas will not match a real ' + p.os + ' device.');
          }
        } catch (e) { /* ignore */ }
        return out;
      },
      getConfig: function () { return state.cfg; },
      getState: function () { return { applied: state.applied, generation: state.generation, enabled: !!state.cfg }; },
      ping: function () { return true; }
    };
    API = api;

    // Make the patched environment look untouched, then negotiate the
    // random configuration channel with the bridge.
    installNativeToString();
    installEnumerationHiding();
    setupChannel(readChannelAttr());
    watchChannel();
  }

  if (document.readyState === 'loading') {
    boot();
  } else {
    boot();
  }
})();

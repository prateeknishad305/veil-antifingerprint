/**
 * Veil — fingerprint report.
 *
 * Collects the real values first, then applies the active Veil profile to
 * this page (extension pages do not receive content scripts) and collects
 * the values again — so the report shows exactly what is being masked.
 */
(function () {
  'use strict';

  const tbody = document.querySelector('#out tbody');
  const report = {};

  // Extension pages get no content scripts, so this page plays the part of
  // the bridge: it negotiates a channel with the engine.
  const CHANNEL = 'veil' + Math.random().toString(36).slice(2) + Date.now().toString(36);

  /* ---------------------------------------------------------------- *
   * helpers
   * ---------------------------------------------------------------- */
  function hash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function canvasData() {
    const c = document.createElement('canvas');
    c.width = 220; c.height = 60;
    const ctx = c.getContext('2d');
    ctx.textBaseline = 'top'; ctx.font = "14px 'Arial'"; ctx.fillStyle = '#f60';
    ctx.fillRect(125, 1, 62, 20);
    ctx.fillStyle = '#069'; ctx.fillText('Cwm fjordbank glyphs vext quiz 😃', 2, 15);
    ctx.fillStyle = 'rgba(102,204,0,0.7)'; ctx.fillText('Cwm fjordbank glyphs vext quiz 😃', 4, 17);
    return c.toDataURL();
  }

  function glInfo() {
    try {
      const gl = document.createElement('canvas').getContext('webgl');
      if (!gl) return 'n/a';
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      return (dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) +
        ' | ' + gl.getParameter(gl.VERSION);
    } catch (e) { return 'error: ' + e.message; }
  }

  function fontProbes() {
    const probes = ['Arial', 'Helvetica', 'Courier New', 'Calibri', 'Menlo', 'Comic Sans MS', 'Times New Roman'];
    return probes.map((f) => f + '=' + document.fonts.check('12px "' + f + '"')).join(' ');
  }

  function snapshot() {
    const n = navigator;
    return {
      userAgent: n.userAgent,
      appVersion: n.appVersion,
      platform: n.platform,
      vendor: n.vendor,
      hardwareConcurrency: n.hardwareConcurrency,
      deviceMemory: n.deviceMemory,
      maxTouchPoints: n.maxTouchPoints,
      languages: (n.languages || []).join(', '),
      language: n.language,
      userAgentData: n.userAgentData
        ? n.userAgentData.brands.map((b) => b.brand + '/' + b.version).join(' | ')
        : 'n/a',
      screen: screen.width + 'x' + screen.height + ' avail ' + screen.availWidth + 'x' + screen.availHeight,
      devicePixelRatio: window.devicePixelRatio,
      windowGeometry: 'outer ' + outerWidth + 'x' + outerHeight + ' inner ' + innerWidth + 'x' + innerHeight,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      timezoneOffset: new Date().getTimezoneOffset(),
      locale: Intl.NumberFormat().resolvedOptions().locale,
      dateString: new Date().toString(),
      canvas: hash(canvasData()),
      webgl: glInfo(),
      fonts: fontProbes(),
      plugins: n.plugins ? Array.from(n.plugins).map((p) => p.name).join(', ') : 'n/a',
      webdriver: String(n.webdriver),
      connection: n.connection ? (n.connection.effectiveType + ' rtt=' + n.connection.rtt) : 'n/a',
      battery: 'n/a',
      storageQuota: 'n/a',
      speechVoices: 'n/a',
      appearance: 'scheme=' + (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') +
        ' reduceMotion=' + window.matchMedia('(prefers-reduced-motion: reduce)').matches +
        ' forcedColors=' + window.matchMedia('(forced-colors: active)').matches,
      posture: ('devicePosture' in navigator ? navigator.devicePosture.type : 'absent') +
        ' | orientation=' + (screen.orientation ? screen.orientation.type + '/' + screen.orientation.angle : 'n/a')
    };
  }

  async function snapshotAsync(base) {
    const out = Object.assign({}, base);
    try {
      const est = await navigator.storage.estimate();
      out.storageQuota = String(est.quota);
    } catch (e) { /* ignore */ }
    try {
      const b = await navigator.getBattery();
      out.battery = b.level + ' charging=' + b.charging;
    } catch (e) { /* ignore */ }
    try {
      const v = speechSynthesis.getVoices();
      out.speechVoices = v.length ? v.map((x) => x.name).join(', ') : 'none';
    } catch (e) { /* ignore */ }
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      out.mediaDevices = list.length
        ? list.map((d) => d.kind + (d.label ? '="' + d.label + '"' : ' (no label)')).join(', ')
        : 'none';
    } catch (e) { out.mediaDevices = 'error'; }
    try {
      const perms = [];
      for (const name of ['camera', 'microphone', 'notifications']) {
        try { perms.push(name + '=' + (await navigator.permissions.query({ name })).state); }
        catch (e) { perms.push(name + '=n/a'); }
      }
      out.permissionStates = perms.join(', ');
    } catch (e) { out.permissionStates = 'n/a'; }
    try {
      const paired = [];
      if (navigator.usb) paired.push('usb=' + (await navigator.usb.getDevices()).length);
      if (navigator.hid) paired.push('hid=' + (await navigator.hid.getDevices()).length);
      if (navigator.bluetooth) paired.push('bt=' + (await navigator.bluetooth.getDevices()).length);
      if (navigator.serial) paired.push('serial=' + (await navigator.serial.getPorts()).length);
      out.pairedDevices = paired.length ? paired.join(', ') : 'none exposed';
    } catch (e) { out.pairedDevices = 'error'; }
    return out;
  }

  /* ---------------------------------------------------------------- *
   * apply the active profile to this page
   * ---------------------------------------------------------------- */
  function applyProfile() {
    return new Promise((resolve) => {
      const finish = (ok) => resolve(ok);

      const run = async () => {
        try {
          const items = await chrome.storage.local.get(['veilEnabled', 'veilProfile']);
          const cfg = {
            enabled: items.veilEnabled !== false,
            profile: items.veilProfile || null,
            generation: Date.now()
          };
          // read the handle fresh: the engine may have loaded just now
          const engine = window['v' + CHANNEL];
          if (engine && typeof engine.setConfig === 'function') {
            engine.setConfig(JSON.stringify(cfg));
            finish(true);
          } else {
            finish(false);
          }
        } catch (e) {
          finish(false);
        }
      };

      if (window['v' + CHANNEL]) { run(); return; }

      // Hand the channel to the engine the way the bridge does, then load
      // the MAIN-world engine into this extension page.
      try { document.documentElement.setAttribute('data-vc', CHANNEL); } catch (e) { /* ignore */ }
      const s = document.createElement('script');
      s.src = '../src/content/spoof.js';
      s.onload = () => run();
      s.onerror = () => finish(false);
      document.head.appendChild(s);
    });
  }

  /* ---------------------------------------------------------------- *
   * rendering
   * ---------------------------------------------------------------- */
  function render(real, spoofed) {
    tbody.innerHTML = '';
    const keys = Object.keys(real);
    let masked = 0;
    for (const key of keys) {
      const a = String(real[key]);
      const b = String(spoofed[key]);
      const differs = a !== b;
      if (differs) masked++;

      const tr = document.createElement('tr');
      const th = document.createElement('th');
      th.textContent = key;
      const tdReal = document.createElement('td');
      tdReal.className = 'real';
      tdReal.textContent = a;
      const tdSpoof = document.createElement('td');
      tdSpoof.className = 'spoof';
      tdSpoof.textContent = b;
      const tdStatus = document.createElement('td');
      const tag = document.createElement('span');
      tag.className = 'tag ' + (differs ? 'spoofed' : 'same');
      tag.textContent = differs ? 'spoofed' : 'same';
      tdStatus.appendChild(tag);
      tr.appendChild(th); tr.appendChild(tdReal); tr.appendChild(tdSpoof); tr.appendChild(tdStatus);
      tbody.appendChild(tr);
    }
    const summary = document.createElement('tr');
    summary.innerHTML = '<th>summary</th><td colspan="3">' + masked + ' of ' + keys.length +
      ' signals differ from this machine\'s real values</td>';
    tbody.appendChild(summary);
    report.masked = masked;
    report.total = keys.length;
  }

  /* ---------------------------------------------------------------- *
   * run
   * ---------------------------------------------------------------- */
  async function collect() {
    const real = await snapshotAsync(await snapshot());
    await applyProfile();
    const spoofed = await snapshotAsync(await snapshot());
    render(real, spoofed);
    report.real = real;
    report.spoofed = spoofed;
    window.__veilReport = report;
  }

  document.getElementById('run').addEventListener('click', collect);

  document.getElementById('copy').addEventListener('click', async () => {
    await collect();
    await navigator.clipboard.writeText(JSON.stringify(window.__veilReport, null, 2));
    alert('Copied to clipboard');
  });

  document.getElementById('geo').addEventListener('click', () => {
    if (!navigator.geolocation) return alert('no geolocation');
    navigator.geolocation.getCurrentPosition(
      (p) => alert('lat ' + p.coords.latitude + ' lon ' + p.coords.longitude + ' acc ' + p.coords.accuracy),
      (e) => alert('error: ' + e.message)
    );
  });

  document.getElementById('rtc').addEventListener('click', async () => {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    const cands = [];
    pc.onicecandidate = (e) => {
      if (!e.candidate) { alert(cands.join('\n') || 'no candidates'); return; }
      cands.push(e.candidate.candidate);
    };
    try {
      await pc.createDataChannel('x');
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
    } catch (e) { alert('error: ' + e.message); }
  });

  collect();
})();

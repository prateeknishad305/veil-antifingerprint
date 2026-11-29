# Veil — device fingerprint & IP privacy for Chrome / Edge / Firefox

Veil makes your browser present a **different device** to the sites you visit:
a different user agent, a different GPU, a different screen, a different
timezone, a different location, and — if you point it at a proxy — a different
IP address. Everything is configured locally; nothing is uploaded anywhere and
the extension has no servers, accounts or telemetry.

> **Use it on machines you own or are authorised to test.** Spoofing device
> identity is legitimate for privacy, QA and security research. Using it to
> evade a ban, to defraud a service, or to harvest other people is not, and
> is illegal in most jurisdictions.

---

## What it actually changes

| Signal | How | Layer |
|---|---|---|
| `navigator.userAgent`, `appVersion`, `platform`, `vendor`, `product` | rewritten from the profile | JS |
| `navigator.userAgentData` + `getHighEntropyValues()` (UA-CH) | rebuilt from the profile | JS |
| `User-Agent` + `Sec-CH-UA*` request headers | rewritten with `declarativeNetRequest` | HTTP |
| `screen.*`, `devicePixelRatio`, window geometry | rewritten from the profile | JS |
| `navigator.hardwareConcurrency`, `deviceMemory`, `maxTouchPoints` | rewritten from the profile | JS |
| Canvas 2D read-back (`toDataURL`, `toBlob`, `getImageData`) | deterministic per-pixel noise | JS |
| WebGL vendor / renderer / limits / extension list | rewritten from the profile | JS |
| WebAudio buffer + analyser data | low-amplitude noise | JS |
| Timezone (`Date`, `Intl`, `getTimezoneOffset`) | rewritten from the profile | JS |
| Geolocation + `permissions.query('geolocation')` | fake coordinates | JS |
| Real geolocation permission | blocked at the browser level | Browser |
| WebRTC ICE candidate addresses | replaced with the fake public IP, LAN candidates dropped | JS + browser |
| `document.fonts.check()` | restricted to the profile's font list | JS |
| `navigator.plugins` / `mimeTypes` | optionally replaced | JS |
| `navigator.getBattery()`, `connection`, `mediaDevices`, `speechSynthesis`, storage quota | optionally replaced | JS |
| `window.chrome` | removed for non-Chromium profiles | JS |
| **IP address** | routed through the proxy you configure | Network |
| Per-site profiles | right-click menu / popup | – |

The user agent string, the UA client hints, the platform and the screen are all
generated from **one** profile object, so the HTTP header and the JavaScript
value can never contradict each other — which is the mistake that gives most
"anti-detect" browsers away.

---

## What it cannot do (read this before you rely on it)

These are browser/architecture limits, not missing features:

- **MAC address.** No website can read your MAC address. The browser never
  exposes it, and Chrome already randomises the WebRTC device identifier per
  session. There is nothing for an extension to change, and the extension
  does not pretend to.
- **Your real IP.** An extension cannot rewrite the source address of your
  network interface. Veil hides it by **routing browser traffic through a
  proxy** you supply (a local VPN client, a SOCKS5/HTTP proxy, …). Without a
  proxy configured, the destination sees your real IP.
- **Hardware-level truth.** The GPU *driver* still is what it is; Veil only
  changes what the page is told about it. A site that can read your hardware
  through a driver bug (out of scope for a web page) is not covered.
- **TLS/JA3 and QUIC fingerprints.** These are produced by the network stack,
  below the extension layer.
- **The `Accept-Language` request header.** Chromium's
  `declarativeNetRequest` refuses to modify it. The JavaScript-visible
  `navigator.languages` *is* spoofed, but the header a server receives is not.
- **`performance.now()` precision** and font *metrics* are only optionally
  perturbed (off by default — jittering timing breaks timing-sensitive sites).
- **The first milliseconds of a brand-new page.** The profile is pushed into
  the page at `document_start` from the service worker; on the very first load
  of a site, a script that executes within ~1 ms of parse start can still
  observe the un-spoofed values. Every subsequent load is consistent. If that
  matters to you, use a profile that matches your real device (see below).

---

## Install

**Chrome / Edge (or any Chromium browser)**

```bash
./scripts/build.sh          # creates dist/chrome and dist/firefox
```

1. Open `chrome://extensions`
2. Turn on **Developer mode**
3. **Load unpacked** → select `dist/chrome`

**Firefox**

1. Open `about:debugging#/runtime/this-firefox`
2. **Load Temporary Add-on** → pick `dist/firefox/manifest.json`

(The Firefox build is the same code; MV3 + `declarativeNetRequest` requires
Firefox 128+.)

---

## Use it

Open the popup for the quick controls, or the options page
(`chrome://extensions` → Veil → *Details* → *Extension options*) for everything.

**Start here:** press **Match this device**. It builds a profile from your real
screen size, CPU count, memory, timezone and locale, and changes only the
strings that identify the device model. That is the strongest anti-fingerprinting
baseline, because a spoofed device whose screen resolution, core count and
timezone contradict each other is trivially detectable.

From there you can pick a preset (Windows 11 / macOS / Linux / Android /
iOS), **Randomize** for a fresh consistent identity, or edit any field
manually.

**Hiding your IP**

1. Options → *Proxy* → On
2. Type = `SOCKS5` (recommended: DNS resolution goes through the proxy too),
   host + port of your VPN client or proxy server
3. Apply

Veil then sets the browser's proxy to `fixed_servers` and additionally:
- rewrites WebRTC candidates so the real IP cannot leak over UDP
- sets Chromium's `webRTCIPHandlingPolicy` to `disable_non_proxied_udp`
- blocks the real Geolocation permission so the OS is never asked for a fix

Note: **QUIC/UDP traffic** may bypass an HTTP proxy. Use a SOCKS5 proxy or a
system-wide VPN for complete coverage.

**Per-site profiles** — right-click a page → *Veil — device profile*, or use the
popup's "use this profile on this site only".

---

## How it works

```
page (MAIN world)          src/content/spoof.js      ← the engine, all overrides
        ▲  profile JSON
        │
isolated content script    src/content/bridge.js      ← fetches + delivers profile
        ▲
service worker            src/background/sw.js       ← profile store, HTTP headers,
                                                       proxy, browser privacy settings
```

- The **engine** runs in the page's own JavaScript world (so a site cannot tell
  the difference) and is installed at `document_start`. Every override is a
  lazy getter, so switching profiles takes effect instantly, in open tabs.
- The **bridge** lives in the isolated content-script world and hands the
  profile to the engine over a `CustomEvent`.
- The **service worker** pushes the profile into the page as early as possible
  (on navigation commit) and owns the network layer: header rewriting via
  `declarativeNetRequest`, proxy settings, geolocation blocking and the WebRTC
  IP-leak policy.

Profile data lives in `chrome.storage.local` only. There is no analytics, no
remote configuration and no outbound request of any kind.

---

## Verify it

```bash
# 1. the engine's own assertions, in a real Chromium
node scripts/verify-engine.mjs        # -> 19/19 checks passed

# 2. the whole extension, loaded into Chromium: JS layer AND wire layer
node scripts/verify-extension.mjs     # -> 25/25 checks passed

# 3. see what your browser actually sends on the wire
node scripts/echo-server.js 8787      # then open http://127.0.0.1:8787
```

Script 2 loads `dist/chrome` into a real browser and asserts both layers at
once — that `navigator.userAgent` matches the profile, that the `User-Agent`
and `Sec-CH-UA` headers on the wire match it too, that switching the profile
updates open tabs *and* the headers, and that switching the extension off
restores the real device.

The **test page** (popup → *Test page*) collects every signal a site could
read — UA, client hints, screen, canvas hash, WebGL renderer, audio hash,
fonts, timezone, locale, geolocation, WebRTC candidates — and prints the real
value next to the spoofed one so you can see exactly what is being masked:

![Fingerprint report](docs/test.png)

---

## Layout

```
manifest.chrome.json      Chromium MV3 manifest
manifest.firefox.json     Firefox MV3 manifest
src/lib/profiles.js       profile model, presets, UA + client-hint generation
src/content/spoof.js      MAIN-world engine (every override)
src/content/bridge.js     isolated-world bridge
src/background/sw.js      service worker: headers, proxy, privacy, delivery
src/options/             settings page
src/popup/               toolbar popup
test/fingerprint.html    local fingerprint report (real vs spoofed)
scripts/                 build, icons, header echo server, verification harnesses
docs/                    screenshots
```

---

## Notes on consistency

A fingerprint is only as good as its internal consistency. Veil derives, from a
single profile:

- the `User-Agent` string **and** the `Sec-CH-UA` brand list **and**
  `navigator.userAgentData` (including high-entropy hints)
- `platform` / `vendor` / `arch` / `bitness` / `model` / `platformVersion`
- screen metrics, `devicePixelRatio` and window geometry
- hardware hints constrained to the values Chromium actually reports
  (`deviceMemory` ∈ {0.25, 0.5, 1, 2, 4, 8})
- a timezone that is applied consistently to `Date`, `Intl.DateTimeFormat`,
  `Intl.NumberFormat` and `getTimezoneOffset()` — including DST

Editing the browser or OS in the options page re-derives all of it; editing the
user agent by hand leaves your client hints alone, which is deliberate: it lets
you pin an exact string without silently breaking the rest.

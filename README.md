# Veil — device fingerprint & IP privacy for Chrome / Edge / Firefox

Veil makes your browser present a **different device** to the sites you visit:
a different user agent, a different GPU, a different screen, a different
timezone, a different location, and — if you point it at a proxy — a different
IP address. Everything is configured locally; nothing is uploaded anywhere and
the extension has no servers, accounts or telemetry.

It works in two layers. The **spoofing layer** makes the browser look like a
different device. The **posture layer** makes sure the extension itself is not
the thing that gives you away: masked native code, a per-page random channel,
no well-known globals, least-privilege permissions, a local audit trail and an
honest report of what a network scanner can still see.

> **Use it on machines you own or are authorised to test.** Spoofing device
> identity is legitimate for privacy, QA and security research. Using it to
> evade a ban, to defraud a service, or to harvest other people is not, and
> is illegal in most jurisdictions.

---

## Releases

Prebuilt, ready-to-load bundles are committed in this repository:

| File | Size | SHA-256 (first 16) |
|---|---|---|
| [`release/veil-chrome-1.2.0.zip`](release/veil-chrome-1.2.0.zip) | 638 KB | `2dd83868ee81422a` |
| [`release/veil-firefox-1.2.0.zip`](release/veil-firefox-1.2.0.zip) | 638 KB | `57bc480c920be1df` |
| [`release/veil-chrome-1.1.0.zip`](release/veil-chrome-1.1.0.zip) | 637 KB | `345e654f30cfe7fb` |
| [`release/veil-firefox-1.1.0.zip`](release/veil-firefox-1.1.0.zip) | 637 KB | `dd5a44789c534883` |
| [`release/veil-chrome-1.0.0.zip`](release/veil-chrome-1.0.0.zip) | 622 KB | `76a62cd39c8549ff` |
| [`release/veil-firefox-1.0.0.zip`](release/veil-firefox-1.0.0.zip) | 622 KB | `91a6983bca8832a5` |

Full checksums are in [`release/SHA256SUMS`](release/SHA256SUMS) — verify with
`sha256sum -c release/SHA256SUMS` after downloading. A per-file manifest of
both bundles is in [`release/MANIFEST.json`](release/MANIFEST.json).

> **1.2.0 is the current release**: the device-identity layer (section 9),
> the enterprise posture layer — stealth, managed policy, audit trail, and an
> honest report of what a network scanner can still see — plus guarded identity
> rotation and the remaining device signals. The older bundles are kept for
> reference.

The Chrome bundle can be loaded unpacked (extract, then *Load unpacked* /
*Load temporary add-on*) or uploaded to the Chrome Web Store as-is.

---

## Quick start

```bash
cd veil-extension
./scripts/build.sh          # -> dist/chrome and dist/firefox
```

1. `chrome://extensions` → Developer mode → **Load unpacked** → `dist/chrome`
2. Open the popup → **Match this device** (keeps your real screen, cores and
   timezone — the strongest anti-fingerprinting baseline)
3. Options → *WebRTC & network* → turn the **proxy on** and enter your
   VPN/proxy host and port. Without this your real IP is visible; the
   extension cannot change it by itself.

Firefox: `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** →
`dist/firefox/manifest.json` (Firefox 128+).

---

## The device catalogue

**55,400 real devices** with their **real model identifiers** — `SM-S938B`,
`Pixel 9`, `SM-A155F`, `2201116TG`, `CPH2451` — not vague "Android phone"
strings. The options page has a searchable picker over the whole catalogue;
picking a device sets the user agent, the UA client hints, the screen metrics,
the pixel ratio, the GPU family, the font set and the touch points from that
one device, so they cannot contradict each other.

Sources (regenerate with `python3 scripts/build-devices.py`):

| Source | License | What it provides |
|---|---|---|
| [androidtrackers/certified-android-devices](https://github.com/androidtrackers/certified-android-devices) | MIT | current Google Play certified list: Build.MODEL → brand, marketing name, codename |
| [pbakondy/android-device-list](https://github.com/pbakondy/android-device-list) | MIT | earlier Play snapshot, marketing names |
| [matomo-org/device-detector](https://github.com/matomo-org/device-detector) | LGPL v3 | device types, marketing names, laptop/desktop models |
| [mataanin/android-devices](https://github.com/mataanin/android-devices) | — | real screen specifications |

Screen metrics that are not in the source data are derived per device class
(phone / tablet / desktop buckets) — they are plausible, not measured.

---

## What it actually changes

| Signal | How | Layer |
|---|---|---|
| `navigator.userAgent`, `appVersion`, `platform`, `vendor`, `product` | rewritten from the profile | JS |
| `navigator.userAgentData` + `getHighEntropyValues()` (UA-CH) | rebuilt from the profile | JS |
| `User-Agent` + `Sec-CH-UA*` request headers | rewritten with `declarativeNetRequest` | HTTP |
| `screen.*`, `devicePixelRatio`, window geometry | rewritten from the profile | JS |
| `navigator.hardwareConcurrency`, `deviceMemory`, `maxTouchPoints` | rewritten from the profile | JS |
| Canvas 2D read-back (`toDataURL`, `toBlob`, `getImageData`) | deterministic noise, **seeded by the claimed GPU** | JS |
| WebGL vendor / renderer / limits / extension list | rewritten from the profile | JS |
| WebAudio buffer + analyser data | low-amplitude noise, **seeded by the claimed hardware** | JS |
| Timezone (`Date`, `Intl`, `getTimezoneOffset`) | rewritten from the profile | JS |
| Timer precision (`performance.now`, `Date.now`) | quantised (0.1 ms / 1 ms) | JS |
| Geolocation + `permissions.query('geolocation')` | fake coordinates | JS |
| Real geolocation permission | blocked at the browser level | Browser |
| WebRTC ICE candidates | replaced with the fake public IP, LAN candidates dropped | JS |
| WebRTC API itself | optionally removed entirely (`blockWebRTC`) | JS |
| `document.fonts.check()` | restricted to the **claimed OS's** font list | JS |
| `navigator.plugins` / `mimeTypes` | optionally replaced | JS |
| `navigator.getBattery()`, `connection`, `mediaDevices`, `speechSynthesis`, storage quota | optionally replaced | JS |
| Paired hardware (`navigator.usb` / `hid` / `bluetooth` / `serial`) | lists emptied, requests rejected | JS |
| Camera & microphone list (`enumerateDevices`) | neutral device list, empty labels, stable ids | JS |
| Screen posture (`devicePosture`) and `screen.orientation` | follows the claimed device class | JS |
| Motion sensors (`deviceorientation`, `devicemotion`) | suppressed on desktop, fixed values on phones | JS |
| Appearance (`prefers-color-scheme`, `-reduced-motion`, `-contrast`, `forced-colors`) | constant values, mirrored in the request headers | JS + HTTP |
| Permission states (`permissions.query`) | reported as `prompt`, never `granted` | JS |
| Security key / platform authenticator (WebAuthn) | hidden, AAGUID blanked in unsigned attestation | JS |
| Ads `Topic` header, `DNT`, `Sec-GPC` | stripped from every request | HTTP |
| `Sec-CH-UA-Form-Factors`, `Sec-CH-Prefers-*` | rewritten from the profile | HTTP |
| `Alt-Svc` (HTTP/3 advertisement) | stripped, so the browser never upgrades to QUIC | HTTP |
| Every patched function's source code | masked as `[native code]` | JS |
| The extension's own handle and event names | random per page load, hidden from enumeration | JS |
| Profile changes, proxy changes, refusals | written to a local audit trail | Local |
| Pointer & hover (`(pointer: coarse)`, `(hover: none)`) | follows the claimed device class | JS |
| Calendar & numbering system (`gregory`, `latn`) | constant, never the real locale's | JS |
| Visual viewport zoom, page offsets | normalised | JS |
| `Notification.permission` | never "granted" | JS |
| Connected gamepads, XR sessions | reported as none | JS |
| `mediaCapabilities` codec support | flattened to what the claimed device reports | JS |
| A second monitor (`screen.isExtended`) | reported as none | JS |
| Browser vendor globals (`navigator.brave`, `window.opera`) | removed unless claimed | JS |
| DNS prefetch & preconnect | switched off, so no resolver leak next to the proxy | Browser |
| `Accept-CH`, `Critical-CH`, `NEL`, `Report-To` | stripped from responses | HTTP |
| `window.chrome`, `navigator.webdriver` | removed / hidden | JS |
| **IP address** | routed through the proxy you configure | Network |
| Per-site profiles | right-click menu / popup | – |

The user agent, the UA client hints, the platform, the screen, the fonts and the
GPU all derive from **one** profile, so the HTTP header and the JavaScript
value can never contradict each other — the mistake that gives most
"anti-detect" browsers away.

---

## Enterprise posture

Anti-fingerprinting is only as good as the extension's own hygiene. A site
that can tell you are running *an* extension can flag you just as easily as
one that reads your real device.

**Stealth.** Every function Veil installs is masked so it stringifies exactly
like a native one — `Object.getOwnPropertyDescriptor(Navigator.prototype,
'userAgent').get.toString()` returns `function get userAgent() { [native
code] }`, and `Function.prototype.toString` does the same for itself. The
handle the engine exposes on `window` uses a key that is random per page
load and is filtered out of `Object.getOwnPropertyNames`, `Reflect.ownKeys`
and `Object.getOwnPropertyDescriptors`. The configuration travels over a
random channel name that the isolated-world bridge hands over in a DOM
attribute the engine deletes again before any page script runs. There is no
`Symbol.for('veil.engine')`, no `veil:config` event and no `data-veil`
attribute left in the page.

**Least privilege.** The manifest asks for five permissions, no host beyond
`<all_urls>`, and a strict content security policy. The worker never
injects code into a page: the profile is handed over by the page's own
bridge, so a switched profile cannot leave a script behind.

**Managed policy.** An administrator can pin the profile through the managed
storage area (Chrome enterprise policy, Firefox `policies.json`):

```json
{
  "veilManaged": {
    "enabled": true,
    "lockdown": true,
    "profile": { "browser": "chrome", "os": "windows", "model": "Pixel 9" }
  }
}
```

With `lockdown`, profile changes and the on/off switch are refused and the
refusal is written to the audit trail.

**Audit trail.** Every profile change, proxy change, policy refusal and
status snapshot is recorded in extension storage — never uploaded — and can
be exported as JSON or CSV from the options page.

**Security posture panel.** The options page names, in order, what is still
visible: whether the claimed browser engine matches the one really running,
whether a proxy is configured, how DNS is resolved, and what a network
scanner cannot be fooled about.

---

## Identity rotation

One profile for every tab is a single point of failure: the same device
shows up on every site. Veil can hand out several identities and switch
between them, **guarded by design**:

| Mode | What it does |
|---|---|
| Off | one identity everywhere (the default) |
| Per tab | every tab gets its own identity from the pool |
| Per site | every host gets its own identity |
| Interval | all identities rotate every N minutes |

The guard rails: **pinned sites always keep the main profile**, the mode can
be switched off completely, an administrator's managed policy overrides
everything, and every switch is written to the audit trail. A tab that wears
another identity also gets its own request headers — the user agent and the
client hints on the wire follow the tab, not just the page.

The identities are ordinary profiles: add the current one, add a preset, or
pick a device from the catalogue.

What it does **not** change: the IP address is still one per proxy, the TLS
fingerprint is still the real engine's, and a site that ties a session to a
cookie will still see one session.

---

## The hard problems, and what is actually possible

Spoofing the surface is the easy half. These are the checks that catch
professional spoofers, with an honest verdict for each.

### 1. WebGL / canvas rendering artifacts — *partly solvable*

Every GPU renders a pixel slightly differently, so a server can render a known
image and compare. Veil cannot reproduce another GPU's pixels, but it does the
two things that matter:

* **correlation** — the canvas noise is seeded from the claimed GPU renderer
  and the device, so an "Apple M2" profile always produces the *same* canvas
  hash and a different GPU produces a different one. Canvas hash, GPU string
  and audio hash all agree with each other, which is the relationship a real
  device has.
* **no software rasteriser** — the options page flags a profile whose renderer
  string contains `SwiftShader` / `llvmpipe`, because those are the give-away
  of a virtual machine and cannot be un-detected from inside a page.

What remains: a server that compares *actual* pixel output of a known test
image against a database of real GPUs can still tell. That needs a real GPU.

### 2. AudioContext fingerprinting — *partly solvable*

The sound card's processing chain produces a unique hash. Veil adds stable,
seeded noise per device (not per read), so the hash is consistent across
reloads, differs between devices, and differs between an Apple profile and a
Windows profile. It does not reproduce a specific sound card's exact transfer
function.

### 3. Font metrics — *mostly solvable, and self-reported*

Windows, macOS and Android ship different fonts, so a "macOS" device that
reports Calibri is caught instantly. Veil gives every OS its real font list
and only reports a font as available if it is in that list **and** the browser
can render it.

Honest limit: if this machine does not have Helvetica Neue installed, text
drawn into a canvas will still have Windows metrics. The options page shows a
**consistency** line telling you exactly which fonts are missing, because no
extension can install system fonts.

### 4. JavaScript engine timing — *partly solvable*

Chrome's V8 and Safari's JavaScriptCore solve the same maths at different
speeds, and changing the user agent does not change the engine. Veil
quantises `performance.now()` to 0.1 ms and `Date.now()` to 1 ms, which
destroys the high-resolution timing signal used to fingerprint the engine.
The engine's *algorithmic* fingerprint (V8 vs JSC) is not changeable from a
page — if you are running Chrome, claim Chrome.

### 5. TLS / JA3-JA4 fingerprint — **not solvable in an extension**

The TLS ClientHello is produced by the network stack below the extension
layer. If you claim Safari while your ClientHello is Chrome's, a server sees
the contradiction — and no extension can rewrite a TLS handshake.

Practical mitigation: **claim the browser you are actually running.** Veil's
defaults do that, and the catalogue is mostly useful for changing the *device
model* within a browser family rather than pretending to be another browser
engine. If you need a different TLS fingerprint, that is a browser-level
project (a hardened browser build), not an extension.

Veil now *detects* the contradiction for you: the options page compares the
engine your profile claims with the engine that is really running and offers
a one-click **"claim the browser I actually run"** fix. The rule is simple —
claiming an Android phone while running Chrome is fine (same engine),
claiming Safari while running Chrome is not.

### 5b. What an advanced network scanner sees

| What is looked at | Veil's answer |
|---|---|
| Source IP | hidden by the proxy you configure |
| DNS | resolved by the proxy (SOCKS5 remote DNS) |
| TLS ClientHello (JA3/JA4) | **cannot be changed** — it belongs to the real engine; the posture panel names the mismatch |
| ALPN and the protocol in use | one transport: the `Alt-Svc` header is stripped, so the browser never upgrades to HTTP/3 |
| HTTP/2 frame fingerprint (SETTINGS, header order, priority) | **cannot be changed** from an extension |
| TCP/IP stack (TTL, MSS, window size) | **cannot be changed** — it is the kernel's; use a VPN or Tor |
| The site's own TLS certificate | not ours, never was |

Anything on that list marked *cannot be changed* is a browser or network
project, not an extension project. Everything else Veil either hides or
states plainly.

### 6. TCP/IP stack fingerprint (TTL, window size, MTU) — **not solvable in an extension**

These come from your kernel and network path. A VPN or proxy changes the MTU
and the TTL sequence, which is how a tunnel is spotted. Veil cannot change
it; using a mainstream VPN client and keeping QUIC disabled closes most of
the gap.

### 7. WebRTC IP leak — *solved*

WebRTC is the classic leak: it bypasses HTTP proxies and hands the real IP to
the page (and to the STUN server). Veil does three things:

* rewrites the candidate addresses the page sees,
* sets Chromium's `webRTCIPHandlingPolicy` to `disable_non_proxied_udp` so no
  un-proxied UDP candidate is gathered at all,
* optionally **removes the WebRTC API entirely** (`blockWebRTC`), the way
  Firefox's `media.peerconnection.enabled=false` does — the only airtight
  option while proxying.

### 8. The IP address itself — *solved, with a proxy*

An extension cannot rewrite the source address of your network interface. It
hides the IP by routing browser traffic through a proxy you supply, and by
blocking the two paths that bypass it (WebRTC UDP, real geolocation).

**This was the bug in the first release:** the proxy config passed a *string*
to Chrome's `bypassList`, which must be an **array** — Chrome rejected the
whole config with "Invalid invocation", the proxy silently never applied, and
your real IP stayed visible. Firefox additionally needs a completely different
config shape (`proxyType`/`socks`/`socksVersion`/`proxyDNS`). Veil now builds
the right shape per browser, reports the **effective** proxy configuration back
to the UI, surfaces proxy errors from `proxy.onProxyError`, and the test suite
proves the request really leaves through the proxy.

### 9. Device identifiers — IMEI, Android ID, phone number — **not reachable from a web page**

This is the one people keep asking for, so it gets a straight answer: a web
page **cannot** read your IMEI, your Android ID or your phone number, and no
extension can change them *for a site* — because they are never handed to the
site in the first place.

* The IMEI sits behind the native telephony API. Since Android 10 it is not
  even readable by ordinary apps, and it has never been exposed to web
  content.
* The Android ID and the advertising ID are native identifiers too. There is
  no web API for any of them.

What a site *does* get is the hardware around those identifiers — and that is
what Veil now covers:

| Surface | What it used to leak | Now |
|---|---|---|
| `navigator.usb/hid/bluetooth/serial` | the model names of your paired gear | empty lists, requests rejected |
| `enumerateDevices()` | your camera's real name | neutral list, empty labels, stable ids |
| WebAuthn | the security-key model via the AAGUID | authenticator hidden, AAGUID blanked |
| `devicePosture` / `screen.orientation` | fold state, tablet vs phone | follows the claimed device |
| `deviceorientation` / `devicemotion` | raw sensor readings | suppressed on desktop, fixed on phones |
| `permissions.query` | which permissions you already granted | always `prompt` |
| `Sec-CH-UA-Form-Factors`, `Sec-CH-Prefers-*` | form factor, colour scheme | rewritten from the profile |
| `Topic` header | Chrome's ad-tracking topic id | stripped |

What stays visible: the **IP address** (use the proxy), the **TLS/JA3**
fingerprint of the real browser, and the fact that a real person is typing.

---

## Verify it

```bash
node scripts/verify-engine.mjs      # -> 48/48   engine behaviour + stealth in Chromium
node scripts/verify-extension.mjs   # -> 52/52   the real extension, JS + wire + proxy + policy + rotation
node scripts/verify-ui.mjs          # -> 14/14   options page + fingerprint report page
node scripts/release-manifest.mjs   # -> release/MANIFEST.json (sha256 per file)
node scripts/echo-server.js 8787    # see the headers your browser really sends
```

The extension suite loads `dist/chrome` into a real Chromium and asserts that
`navigator.userAgent` matches the profile, that the `User-Agent` and
`Sec-CH-UA` headers **on the wire** match it too, that switching the profile
updates open tabs *and* the headers, that the **hard WebRTC block** removes
`RTCPeerConnection`, that timer precision is quantised, and that a request
actually arrives at a proxy instead of going direct.

The **test page** (popup → *Test page*) prints every signal a site could read
next to the value this machine actually has:

![Fingerprint report](docs/test.png)

---

## Layout

```
manifest.chrome.json      Chromium MV3 manifest
manifest.firefox.json     Firefox MV3 manifest
src/lib/profiles.js       profile model, presets, per-OS fonts, UA generation
src/lib/devices/         GENERATED device catalogue (55k real devices, 10 chunks)
src/lib/catalog.js        catalogue search + device -> profile
src/content/spoof.js      MAIN-world engine (every override)
src/content/bridge.js     isolated-world bridge
src/background/sw.js      service worker: headers, proxy, privacy, policy, audit
src/content/bridge.js     isolated-world bridge (random channel)
src/options/             settings page (device picker, proxy, posture, audit log)
src/popup/               toolbar popup
test/fingerprint.html    local fingerprint report (real vs spoofed)
scripts/                 build, catalogue generator, icons, echo server, tests
release/MANIFEST.json    sha256 of every file in both bundles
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
- a timezone applied consistently to `Date`, `Intl.DateTimeFormat`,
  `Intl.NumberFormat` and `getTimezoneOffset()` — including DST
- the font list of the claimed OS
- canvas and audio seeds derived from the claimed GPU and device

Editing the browser or OS in the options page re-derives all of it; editing the
user agent by hand leaves your client hints alone, which is deliberate: it lets
you pin an exact string without silently breaking the rest.

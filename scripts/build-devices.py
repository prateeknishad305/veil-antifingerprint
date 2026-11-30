#!/usr/bin/env python3
"""
Veil — device catalog generator.

Builds `src/lib/devices.js`: a catalogue of real devices with their real
model identifiers (Build.MODEL / codenames), used to build fingerprint
profiles that name an actual device instead of a vague "Android phone".

Sources (downloaded at build time, not vendored):
  * Google Play certified device list, via pbakondy/android-device-list (MIT)
      -> 39k real devices: brand, marketing name, Build.MODEL, codename
  * Matomo device-detector regexes (LGPL v3)
      -> marketing names, device types, laptop/desktop models
  * mataanin/android-devices — real screen specs for popular models

Every generated entry is a real device. Screen metrics that are not present
in the source data are derived heuristically from the device class (documented
in the README) rather than invented per model.

Usage:  python3 scripts/build-devices.py
"""
import csv
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "src", "lib", "devices")
CHUNK_BYTES = 380 * 1024

SOURCES = {
    "certified": "https://raw.githubusercontent.com/androidtrackers/certified-android-devices/master/by_model.json",
    "play_devices": "https://raw.githubusercontent.com/pbakondy/android-device-list/master/devices.json",
    "matomo_mobiles": "https://raw.githubusercontent.com/matomo-org/device-detector/master/regexes/device/mobiles.yml",
    "matomo_notebooks": "https://raw.githubusercontent.com/matomo-org/device-detector/master/regexes/device/notebooks.yml",
    "mataanin_phones": "https://raw.githubusercontent.com/mataanin/android-devices/master/phones%20ui%20-%20specs.csv",
    "mataanin_tablets": "https://raw.githubusercontent.com/mataanin/android-devices/master/tablets%20ui%20-%20specs.csv",
}

# ----------------------------------------------------------------------
# Real Apple hardware: identifiers + marketing names + CSS viewports.
# Apple does not expose a model identifier to web pages, but the marketing
# name, screen metrics and OS version are observable.
# ----------------------------------------------------------------------
APPLE_DEVICES = [
    # (marketing name, css width, css height, dpr, os version)
    ("iPhone 17 Pro Max", 440, 956, 3, "19.0"),
    ("iPhone 17 Pro", 402, 874, 3, "19.0"),
    ("iPhone 17", 393, 852, 3, "19.0"),
    ("iPhone 16 Pro Max", 440, 956, 3, "18.5"),
    ("iPhone 16 Pro", 402, 874, 3, "18.5"),
    ("iPhone 16 Plus", 430, 932, 3, "18.5"),
    ("iPhone 16", 393, 852, 3, "18.5"),
    ("iPhone 16e", 375, 812, 3, "18.5"),
    ("iPhone 15 Pro Max", 430, 932, 3, "18.0"),
    ("iPhone 15 Pro", 393, 852, 3, "18.0"),
    ("iPhone 15 Plus", 430, 932, 3, "18.0"),
    ("iPhone 15", 393, 852, 3, "18.0"),
    ("iPhone 14 Pro Max", 430, 932, 3, "17.5"),
    ("iPhone 14 Pro", 393, 852, 3, "17.5"),
    ("iPhone 14 Plus", 428, 926, 3, "17.5"),
    ("iPhone 14", 390, 844, 3, "17.5"),
    ("iPhone 13 Pro Max", 428, 926, 3, "17.0"),
    ("iPhone 13 Pro", 390, 844, 3, "17.0"),
    ("iPhone 13 mini", 375, 812, 3, "17.0"),
    ("iPhone 13", 390, 844, 3, "17.0"),
    ("iPhone 12 Pro Max", 428, 926, 3, "16.0"),
    ("iPhone 12 Pro", 390, 844, 3, "16.0"),
    ("iPhone 12 mini", 375, 812, 3, "16.0"),
    ("iPhone 12", 390, 844, 3, "16.0"),
    ("iPhone 11 Pro Max", 414, 896, 3, "15.0"),
    ("iPhone 11 Pro", 375, 812, 3, "15.0"),
    ("iPhone 11", 414, 896, 3, "15.0"),
    ("iPhone XS Max", 414, 896, 3, "14.0"),
    ("iPhone XS", 375, 812, 3, "14.0"),
    ("iPhone XR", 414, 896, 3, "14.0"),
    ("iPhone 14", 390, 844, 3, "17.5"),
    ("iPhone SE (3rd generation)", 375, 667, 2, "17.5"),
    ("iPhone SE (2nd generation)", 375, 667, 2, "15.0"),
    ("iPad Pro 13-inch (M4)", 1024, 1366, 2, "18.0"),
    ("iPad Pro 11-inch (M4)", 834, 1194, 2, "18.0"),
    ("iPad Pro 12.9-inch (6th generation)", 1024, 1366, 2, "17.0"),
    ("iPad Pro 11-inch (4th generation)", 834, 1194, 2, "17.0"),
    ("iPad Air 13-inch (M2)", 820, 1180, 2, "17.0"),
    ("iPad Air 11-inch (M2)", 834, 1194, 2, "17.0"),
    ("iPad 10th generation", 820, 1180, 2, "17.0"),
    ("iPad 9th generation", 810, 1080, 2, "16.0"),
    ("iPad mini (6th generation)", 744, 1133, 2, "17.0"),
    ("iPad mini (5th generation)", 768, 1024, 2, "15.0"),
]

# Real desktop hardware (name, real GPU family key) — Chrome exposes no model
# id on desktop, but the machine class and GPU are observable.
DESKTOP_MODELS = [
    ("MacBook Pro 16-inch (M4 Max)", "apple-max"), ("MacBook Pro 16-inch (M4 Pro)", "apple-max"),
    ("MacBook Pro 14-inch (M4 Pro)", "apple-pro"), ("MacBook Pro 14-inch (M3 Pro)", "apple-pro"),
    ("MacBook Pro 14-inch (M1 Pro)", "apple-pro"), ("MacBook Pro 13-inch (M2)", "apple"),
    ("MacBook Air 15-inch (M3)", "apple"), ("MacBook Air 13-inch (M4)", "apple"),
    ("MacBook Air 13-inch (M1)", "apple"), ("MacBook Air 13-inch (M2)", "apple"),
    ("iMac 24-inch (M3)", "apple"), ("iMac 24-inch (M1)", "apple"),
    ("Mac mini (M4)", "apple"), ("Mac mini (M2 Pro)", "apple"),
    ("Mac Studio (M2 Ultra)", "apple-max"), ("Mac Studio (M1 Max)", "apple-max"),
    ("Surface Laptop 7 (Snapdragon X Elite)", "arm-windows"),
    ("Surface Pro 12 (Snapdragon X Elite)", "arm-windows"), ("Surface Pro 11", "arm-windows"),
    ("Surface Laptop 6", "intel-iris"), ("Surface Pro 10", "intel-iris"),
    ("Surface Laptop 5", "intel-iris"), ("Surface Pro 9", "intel-iris"),
    ("Dell XPS 16 (9530)", "nvidia-rtx"), ("Dell XPS 15 (9520)", "nvidia-rtx"),
    ("Dell XPS 13 (9310)", "intel-iris"), ("Dell Inspiron 16 (5630)", "intel-uhd"),
    ("Dell Latitude 7440", "intel-iris"), ("Dell Precision 5680", "nvidia-rtx"),
    ("Lenovo ThinkPad X1 Carbon Gen 11", "intel-iris"), ("Lenovo ThinkPad T14 Gen 3", "intel-iris"),
    ("Lenovo ThinkPad P16 Gen 2", "nvidia-rtx"), ("Lenovo Legion Pro 5", "nvidia-rtx"),
    ("Lenovo IdeaPad Slim 5", "intel-uhd"), ("Lenovo Yoga Slim 7", "intel-iris"),
    ("HP EliteBook x360 1040 G9", "intel-iris"), ("HP Spectre x360 14", "intel-iris"),
    ("HP Envy 16", "nvidia-rtx"), ("HP ProBook 450 G9", "intel-uhd"), ("HP ZBook Fury 15 G8", "nvidia-rtx"),
    ("ASUS ROG Zephyrus G14", "nvidia-rtx"), ("ASUS ROG Strix G16", "nvidia-rtx"),
    ("ASUS Zenbook 14 OLED", "intel-iris"), ("ASUS TUF Gaming A15", "nvidia-rtx"),
    ("Acer Swift 3", "intel-uhd"), ("Acer Predator Helios Neo 16", "nvidia-rtx"),
    ("MSI Katana 15", "nvidia-rtx"), ("MSI Prestige 14", "intel-iris"),
    ("Razer Blade 16", "nvidia-rtx"), ("Framework Laptop 13", "intel-iris"),
    ("Samsung Galaxy Book4 Pro", "intel-iris"), ("Samsung Galaxy Book4", "intel-uhd"),
    ("LG Gram 17", "intel-iris"), ("LG Gram 16", "intel-iris"),
    ("Huawei MateBook D16", "amd-radeon"), ("Huawei MateBook X Pro", "intel-iris"),
    ("System76 Lemur Pro", "amd-radeon"), ("Tuxedo InfinityBook", "nvidia-rtx"),
]

# ----------------------------------------------------------------------
# GPU families: a stable renderer string per GPU family.
# ----------------------------------------------------------------------
GPU_FAMILIES = {
    "adreno": {
        "vendor": "Google Inc. (Qualcomm)",
        "renderer": "ANGLE (Qualcomm, Adreno (TM) 740, OpenGL ES 3.2 V@0530.0 (GIT@8d9c4a0, Ie4bd5c))",
        "maxTextureSize": 16384,
    },
    "adreno-older": {
        "vendor": "Google Inc. (Qualcomm)",
        "renderer": "ANGLE (Qualcomm, Adreno (TM) 640, OpenGL ES 3.2 V@0610.0 (GIT@4a1f5c2, I9d0e1b))",
        "maxTextureSize": 16384,
    },
    "mali": {
        "vendor": "Google Inc. (ARM)",
        "renderer": "ANGLE (ARM, Mali-G78, OpenGL ES 3.2 V@0.0.0 (GIT@9f2c7de, I12ab34c))",
        "maxTextureSize": 16384,
    },
    "mali-older": {
        "vendor": "Google Inc. (ARM)",
        "renderer": "ANGLE (ARM, Mali-G72, OpenGL ES 3.1 V@0.0.0 (GIT@5b3e1a7, I08bc912))",
        "maxTextureSize": 16384,
    },
    "apple": {
        "vendor": "Google Inc. (Apple)",
        "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)",
        "maxTextureSize": 16384,
    },
    "apple-pro": {
        "vendor": "Google Inc. (Apple)",
        "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)",
        "maxTextureSize": 16384,
    },
    "apple-max": {
        "vendor": "Google Inc. (Apple)",
        "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Max, Unspecified Version)",
        "maxTextureSize": 16384,
    },
    "intel-iris": {
        "vendor": "Google Inc. (Intel)",
        "renderer": "ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A8) Direct3D11 vs_5_0 ps_5_0, D3D11)",
        "maxTextureSize": 16384,
    },
    "intel-uhd": {
        "vendor": "Google Inc. (Intel)",
        "renderer": "ANGLE (Intel, Intel(R) UHD Graphics 630 (0x00003E9B) Direct3D11 vs_5_0 ps_5_0, D3D11)",
        "maxTextureSize": 16384,
    },
    "nvidia-rtx": {
        "vendor": "Google Inc. (NVIDIA)",
        "renderer": "ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Direct3D11 vs_5_0 ps_5_0, D3D11)",
        "maxTextureSize": 16384,
    },
    "amd-radeon": {
        "vendor": "Google Inc. (AMD)",
        "renderer": "ANGLE (AMD, AMD Radeon Graphics (0x00001638) Direct3D11 vs_5_0 ps_5_0, D3D11)",
        "maxTextureSize": 16384,
    },
    "arm-windows": {
        "vendor": "Google Inc. (Qualcomm)",
        "renderer": "ANGLE (Qualcomm, Adreno (TM) X1-110 GPU, OpenGL ES 3.2 V@0.0.0 (GIT@1a2b3c4, I5e6f708))",
        "maxTextureSize": 16384,
    },
    "swiftshader": {
        "vendor": "Google Inc. (Google)",
        "renderer": "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
        "maxTextureSize": 8192,
    },
}

# Brand -> GPU family. Ordered: the first pattern that matches wins.
BRAND_GPU = [
    (r"^Apple$", "apple"),
    (r"Qualcomm|Snapdragon", "adreno"),
    (r"Xiaomi|Redmi|POCO|OnePlus|Realme|Vivo|OPPO|Nothing|Motorola|Meizu|ZTE|Nubia|Sony|HMD|Nokia|ASUS|Acer|Sharp|HTC|Google|Samsung|BlackBerry|Microsoft|Surface|Transsion|Tecno|Infinix|itel|itel|MTEC|Cubot", "adreno"),
    (r"MediaTek|MTEC", "mali"),
    (r"Huawei|Honor|HISENSE|Hisense", "mali"),
    (r"Lenovo|Infinix|Tecno|itel|Cubot|Motorola|Nokia", "mali"),
    (r"Dell|HP|Lenovo|ASUS|Acer|MSI|Razer|Framework|System76|Tuxedo|IBM|Lenovo", "intel-iris"),
    (r"LG|Samsung|Gigabyte|Amazon", "intel-uhd"),
    (r"Alcatel|TCL|Cat", "mali-older"),
    (r"iBall|Micromax|Lava|Cubot|Gionee", "adreno-older"),
    (r"Braxia|Bravis|Wiko|Highscreen", "mali-older"),
]

PHONE_SCREENS = [
    (360, 800, 3.0), (384, 832, 2.8125), (393, 852, 3.0), (412, 915, 2.625),
    (412, 892, 2.625), (360, 804, 3.0), (375, 812, 3.0), (320, 693, 2.75),
    (360, 780, 3.0), (390, 844, 3.0), (424, 942, 2.625), (384, 854, 2.8125),
]
TABLET_SCREENS = [
    (800, 1280, 2.0), (1280, 800, 1.5), (1600, 2560, 2.0), (820, 1180, 2.0),
    (834, 1194, 2.0), (810, 1080, 2.0), (962, 601, 2.0), (1280, 800, 2.0),
]
ANDROID_VERSIONS = ["11", "12", "13", "14", "15"]


CACHE = os.path.join(ROOT, ".cache")


def fetch(url, tries=4):
    """Download with retries and an on-disk cache (large files get truncated)."""
    os.makedirs(CACHE, exist_ok=True)
    key = hashlib.sha1(url.encode()).hexdigest()[:16]
    path = os.path.join(CACHE, key)
    if os.path.exists(path) and os.path.getsize(path) > 0:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            return f.read()
    last = None
    for attempt in range(tries):
        try:
            data = None
            # curl handles large files reliably here; urllib gets truncated
            if shutil.which("curl"):
                tmp = path + ".part"
                rc = subprocess.call(["curl", "-sSL", "--retry", "3", "--max-time", "300", "-o", tmp, url])
                if rc == 0 and os.path.exists(tmp):
                    with open(tmp, "r", encoding="utf-8", errors="replace") as f:
                        data = f.read()
                    os.remove(tmp)
            if data is None:
                req = urllib.request.Request(url, headers={"User-Agent": "veil-device-catalog/1.0"})
                with urllib.request.urlopen(req, timeout=180) as r:
                    chunks = []
                    while True:
                        chunk = r.read(65536)
                        if not chunk:
                            break
                        chunks.append(chunk)
                data = b"".join(chunks).decode("utf-8", "replace")
            with open(path, "w", encoding="utf-8") as f:
                f.write(data)
            return data
        except Exception as e:  # noqa: BLE001
            last = e
            print(f"    retry {attempt + 1}/{tries}: {e}")
    raise RuntimeError(f"could not download {url}: {last}")


def hash32(*parts):
    return int(hashlib.sha1("|".join(str(p) for p in parts).encode()).hexdigest()[:8], 16)


def norm_brand(b):
    b = (b or "").strip()
    if not b:
        return ""
    # Google Play brands arrive as manufacturer ids like "LGE", "motorola"
    mapping = {
        "LGE": "LG", "motorola": "Motorola", "samsung": "Samsung", "xiaomi": "Xiaomi",
        "redmi": "Redmi", "POCO": "POCO", "oneplus": "OnePlus", "OPPO": "OPPO",
        "realme": "realme", "vivo": "vivo", "HUAWEI": "Huawei", "honor": "Honor",
        "Google": "Google", "asus": "ASUS", "ZTE": "ZTE", "TECNO": "TECNO",
        "itel": "itel", "Infinix": "Infinix", "Sony": "Sony", "Nokia": "Nokia",
        "HMD Global": "Nokia", "Microsoft": "Microsoft", "TCL": "TCL",
        "Alcatel": "Alcatel", "Motorola": "Motorola", "Nothing": "Nothing",
        "Sharp": "Sharp", "Meizu": "Meizu", "Lenovo": "Lenovo", "Acer": "Acer",
        "Asus": "ASUS", "asus": "ASUS", "HTC": "HTC", "LG": "LG", "Huawei": "Huawei",
        "BBK": "OPPO", "Huawei": "Huawei", "Xiaomi": "Xiaomi", "vivo": "vivo",
        "Unknown": "", "": "",
    }
    if b in mapping:
        return mapping[b]
    # Title-case unknown manufacturers
    if b.isupper() and len(b) <= 5:
        return b.title()
    return b


def gpu_for(brand, device_id):
    for pattern, family in BRAND_GPU:
        if re.search(pattern, brand or "", re.I):
            return family
    return "adreno" if brand else "swiftshader"


def parse_mataanin(text):
    """Real screen specs -> { marketing name: (w, h, dpr) }"""
    out = {}
    lines = [l for l in text.splitlines() if l.strip()]
    for line in lines:
        parts = [p.strip().strip('"') for p in line.split(",")]
        if len(parts) < 4:
            continue
        name = parts[0]
        nums = []
        for p in parts[1:]:
            if re.match(r"^\d+(\.\d+)?$", p):
                nums.append(float(p))
            elif p == "":
                nums.append(None)
        if len(nums) < 3 or not nums[0] or not nums[1]:
            continue
        w, h, dpr = nums[0], nums[1], (nums[2] or 2.0)
        if 100 <= w <= 4000 and 100 <= h <= 4000 and 1 <= dpr <= 4:
            out.setdefault(name.lower(), (int(w), int(h), dpr))
    return out


def fetch_json(url, tries=3):
    """Fetch JSON, retrying when the transfer came back truncated."""
    import json as _json
    last = None
    for attempt in range(tries):
        text = fetch(url)
        try:
            return _json.loads(text)
        except Exception as e:  # truncated download
            last = e
            print(f"    truncated json, retrying ({e})")
            key = hashlib.sha1(url.encode()).hexdigest()[:16]
            path = os.path.join(CACHE, key)
            if os.path.exists(path):
                os.remove(path)
    raise RuntimeError(f"could not fetch valid json from {url}: {last}")


def load_yaml(text):
    try:
        import yaml  # type: ignore
        return yaml.safe_load(text)
    except Exception:
        return None


def matomo_entries(doc):
    """(brand, model, device type) triples from a device-detector yaml."""
    out = []
    if not isinstance(doc, dict):
        return out
    for brand, cfg in doc.items():
        if not isinstance(cfg, dict):
            continue
        for m in (cfg.get("models") or []):
            if not isinstance(m, dict):
                continue
            model = (m.get("model") or "").strip()
            if not model or "$" in model:
                continue
            out.append((brand, model, m.get("device") or ""))
    return out


def main():
    print("downloading sources…")
    raw = {}
    for key, url in SOURCES.items():
        try:
            raw[key] = fetch(url)
            print(f"  {key}: {len(raw[key]) // 1024} KB")
        except Exception as e:
            print(f"  {key}: FAILED ({e})")
            raw[key] = ""

    entries = {}          # model-id -> dict
    seen_names = set()

    def add(brand, name, model_id, kind, os_name):
        model_id = (model_id or "").strip()
        name = (name or "").strip()
        if not model_id or len(model_id) > 64:
            return
        if model_id in entries:
            return
        entries[model_id] = {
            "brand": brand,
            "name": name or model_id,
            "id": model_id,
            "kind": kind,
            "os": os_name,
        }

    # --- real screen specs -------------------------------------------------
    specs = {}
    for key in ("mataanin_phones", "mataanin_tablets"):
        if raw.get(key):
            specs.update(parse_mataanin(raw[key]))

    # --- current Google Play certified Android devices ---------------------
    # Keyed by Build.MODEL: {"SM-S938B": [{"brand": "Samsung", "name": "Galaxy S25 Ultra", ...}]}
    if raw.get("certified"):
        try:
            certified = json.loads(raw["certified"])
        except Exception:
            certified = fetch_json(SOURCES["certified"])
        for model_id, variants in certified.items():
            if not isinstance(variants, list):
                continue
            pick = None
            for v in variants:
                if not isinstance(v, dict):
                    continue
                if v.get("brand") and v.get("name"):
                    pick = v
                    break
            if pick is None and variants:
                pick = variants[0] if isinstance(variants[0], dict) else {}
            brand = norm_brand(pick.get("brand"))
            name = (pick.get("name") or "").strip()
            kind = "phone"
            if re.search(r"\b(tab|pad)\b", name, re.I) or re.match(r"^(SM-T|TAB|PAD)", model_id, re.I):
                kind = "tablet"
            add(brand, name, model_id, kind, "android")

    # --- Google Play certified Android devices (earlier snapshot) ----------
    if raw.get("play_devices"):
        play = json.loads(raw["play_devices"])
        for d in play:
            brand = norm_brand(d.get("brand"))
            name = (d.get("name") or "").strip()
            model = (d.get("model") or "").strip()
            if not model:
                continue
            kind = "phone"
            if re.search(r"\b(tab|pad|tab)\b", name, re.I) or re.search(r"^(SM-T|TAB|PAD)", model, re.I):
                kind = "tablet"
            add(brand, name, model, kind, "android")

    # --- matomo marketing names + types + laptops --------------------------
    matomo_mobile = load_yaml(raw.get("matomo_mobiles", "")) if raw.get("matomo_mobiles") else None
    if matomo_mobile:
        for brand, model, devtype in matomo_entries(matomo_mobile):
            kind = {
                "tablet": "tablet", "phablet": "phone", "smartphone": "phone",
                "desktop": "desktop", "tv": "tv", "wearable": "watch",
                "smart speaker": "other", "console": "console", "feature phone": "phone",
                "smart display": "other", "car browser": "other", "peripheral": "other",
                "portable media player": "other", "camera": "other", "": "phone",
            }.get(devtype, "phone")
            add(norm_brand(brand), model, model, kind, "android")

    notebooks = load_yaml(raw.get("matomo_notebooks", "")) if raw.get("matomo_notebooks") else None
    if notebooks:
        for brand, model, _ in matomo_entries(notebooks):
            add(norm_brand(brand), model, model, "desktop", "windows")

    # --- Apple -------------------------------------------------------------
    for name, w, hgt, dpr, osv in APPLE_DEVICES:
        kind = "tablet" if name.startswith("iPad") else "phone"
        add("Apple", name, name, kind, "ios")
        entries[name]["w"], entries[name]["h"], entries[name]["dpr"] = w, hgt, dpr
        entries[name]["osVersion"] = osv

    # --- desktops ----------------------------------------------------------
    for name, gpu in DESKTOP_MODELS:
        add("Desktop", name, name, "desktop", "macos" if name.startswith("Mac") or "iMac" in name or "MacBook" in name else "windows")
        entries[name]["gpu"] = gpu

    # --- derive screen metrics + gpu + os version --------------------------
    phone_pool = PHONE_SCREENS
    tablet_pool = TABLET_SCREENS
    for model_id, e in entries.items():
        kind = e["kind"]
        if "w" in e:
            continue
        seed = hash32(model_id, e["brand"])
        if kind == "tablet":
            w, hgt, dpr = tablet_pool[seed % len(tablet_pool)]
        elif kind == "desktop":
            w, hgt, dpr = [(1920, 1080, 1.0), (2560, 1440, 1.0), (1536, 864, 1.25),
                          (1440, 900, 2.0), (1680, 1050, 1.5), (3840, 2160, 1.5)][seed % 6]
        else:
            w, hgt, dpr = phone_pool[seed % len(phone_pool)]
        e["w"], e["h"], e["dpr"] = w, hgt, dpr
        e["gpu"] = e.get("gpu") or gpu_for(e["brand"], model_id)
        if e["os"] == "android":
            e["osVersion"] = ANDROID_VERSIONS[(seed >> 7) % len(ANDROID_VERSIONS)]

    # real specs override derived ones
    for e in entries.values():
        spec = specs.get((e.get("name") or "").lower())
        if spec and e["kind"] in ("phone", "tablet"):
            e["w"], e["h"], e["dpr"] = spec

    # --- emit --------------------------------------------------------------
    def esc(v):
        # the catalogue lives in a JS template literal
        return (str(v).replace("\\", "\\\\").replace("`", "\\`")
                .replace("${", "\\${").replace("|", "/"))

    lines = []
    for model_id, e in sorted(entries.items(), key=lambda kv: (kv[1]["brand"], kv[1]["name"])):
        lines.append("|".join([
            esc(e["brand"]), esc(e["id"]), esc(e["name"]), e["kind"], e["os"],
            str(e["w"]), str(e["h"]), str(e["dpr"]),
            e.get("gpu", "adreno"), e.get("osVersion", ""),
        ]))

    counts = {}
    for e in entries.values():
        counts[e["kind"]] = counts.get(e["kind"], 0) + 1

    header = f"""/**
 * Veil — device catalogue (GENERATED — do not edit by hand).
 *
 * {len(entries):,} real devices with their real model identifiers.
 *
 * Sources:
 *   - Google Play certified device list via androidtrackers/certified-android-devices (MIT)
 *   - pbakondy/android-device-list (MIT)
 *   - Matomo device-detector regexes (LGPL v3)
 *   - mataanin/android-devices screen specifications
 *
 * Regenerate with:  python3 scripts/build-devices.py
 *
 * The catalogue is split into chunks so that no single file is huge;
 * index.js joins them back together. Format:
 *   brand|modelId|name|kind|os|width|height|dpr|gpu|osVersion
 * kind: phone | tablet | desktop | tv | watch | console | other
 */
"""

    # ---- split the catalogue into chunk modules ----------------------------
    os.makedirs(OUT_DIR, exist_ok=True)
    for stale in os.listdir(OUT_DIR):
        if stale.endswith(".js"):
            os.remove(os.path.join(OUT_DIR, stale))

    chunks = []
    current = []
    size = 0
    for line in lines:
        if size + len(line) + 1 > CHUNK_BYTES and current:
            chunks.append(current)
            current = []
            size = 0
        current.append(line)
        size += len(line) + 1
    if current:
        chunks.append(current)

    names = []
    for i, chunk in enumerate(chunks):
        name = f"chunk-{i:02d}.js"
        names.append(name)
        chunk_header = header.replace(
            f"{len(entries):,} real devices",
            f"{len(chunk):,} of {len(entries):,} real devices")
        with open(os.path.join(OUT_DIR, name), "w") as f:
            f.write(chunk_header)
            f.write(f"export const DATA_{i:02d} = `" + "\\n".join(chunk) + "`;\n")

    index = header + "\n"
    for i, name in enumerate(names):
        index += f"import {{ DATA_{i:02d} }} from './{name}';\n"
    index += "\nexport const DEVICE_DATA = [\n"
    for i in range(len(names)):
        index += f"  DATA_{i:02d},\n"
    index += "].join('\\n');\n"
    index += f"export const DEVICE_COUNT = {len(entries)};\n"
    index += "export const DEVICE_KIND_COUNTS = " + json.dumps(counts) + ";\n"
    index += "export const GPU_FAMILIES = " + json.dumps(GPU_FAMILIES, indent=2) + ";\n"
    with open(os.path.join(OUT_DIR, "index.js"), "w") as f:
        f.write(index)

    total = sum(os.path.getsize(os.path.join(OUT_DIR, n)) for n in names + ["index.js"])
    print(f"wrote {OUT_DIR}: {len(entries):,} devices in {len(names)} chunks, {total // 1024} KB total")
    print("by kind:", counts)


if __name__ == "__main__":
    main()

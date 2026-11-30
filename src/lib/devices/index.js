/**
 * Veil — device catalogue (GENERATED — do not edit by hand).
 *
 * 55,400 real devices with their real model identifiers.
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

import { DATA_00 } from './chunk-00.js';
import { DATA_01 } from './chunk-01.js';
import { DATA_02 } from './chunk-02.js';
import { DATA_03 } from './chunk-03.js';
import { DATA_04 } from './chunk-04.js';
import { DATA_05 } from './chunk-05.js';
import { DATA_06 } from './chunk-06.js';
import { DATA_07 } from './chunk-07.js';
import { DATA_08 } from './chunk-08.js';
import { DATA_09 } from './chunk-09.js';

export const DEVICE_DATA = [
  DATA_00,
  DATA_01,
  DATA_02,
  DATA_03,
  DATA_04,
  DATA_05,
  DATA_06,
  DATA_07,
  DATA_08,
  DATA_09,
].join('\n');
export const DEVICE_COUNT = 55400;
export const DEVICE_KIND_COUNTS = {"phone": 51784, "tablet": 3084, "desktop": 266, "other": 32, "watch": 81, "tv": 150, "console": 3};
export const GPU_FAMILIES = {
  "adreno": {
    "vendor": "Google Inc. (Qualcomm)",
    "renderer": "ANGLE (Qualcomm, Adreno (TM) 740, OpenGL ES 3.2 V@0530.0 (GIT@8d9c4a0, Ie4bd5c))",
    "maxTextureSize": 16384
  },
  "adreno-older": {
    "vendor": "Google Inc. (Qualcomm)",
    "renderer": "ANGLE (Qualcomm, Adreno (TM) 640, OpenGL ES 3.2 V@0610.0 (GIT@4a1f5c2, I9d0e1b))",
    "maxTextureSize": 16384
  },
  "mali": {
    "vendor": "Google Inc. (ARM)",
    "renderer": "ANGLE (ARM, Mali-G78, OpenGL ES 3.2 V@0.0.0 (GIT@9f2c7de, I12ab34c))",
    "maxTextureSize": 16384
  },
  "mali-older": {
    "vendor": "Google Inc. (ARM)",
    "renderer": "ANGLE (ARM, Mali-G72, OpenGL ES 3.1 V@0.0.0 (GIT@5b3e1a7, I08bc912))",
    "maxTextureSize": 16384
  },
  "apple": {
    "vendor": "Google Inc. (Apple)",
    "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)",
    "maxTextureSize": 16384
  },
  "apple-pro": {
    "vendor": "Google Inc. (Apple)",
    "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)",
    "maxTextureSize": 16384
  },
  "apple-max": {
    "vendor": "Google Inc. (Apple)",
    "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Max, Unspecified Version)",
    "maxTextureSize": 16384
  },
  "intel-iris": {
    "vendor": "Google Inc. (Intel)",
    "renderer": "ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A8) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "maxTextureSize": 16384
  },
  "intel-uhd": {
    "vendor": "Google Inc. (Intel)",
    "renderer": "ANGLE (Intel, Intel(R) UHD Graphics 630 (0x00003E9B) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "maxTextureSize": 16384
  },
  "nvidia-rtx": {
    "vendor": "Google Inc. (NVIDIA)",
    "renderer": "ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "maxTextureSize": 16384
  },
  "amd-radeon": {
    "vendor": "Google Inc. (AMD)",
    "renderer": "ANGLE (AMD, AMD Radeon Graphics (0x00001638) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "maxTextureSize": 16384
  },
  "arm-windows": {
    "vendor": "Google Inc. (Qualcomm)",
    "renderer": "ANGLE (Qualcomm, Adreno (TM) X1-110 GPU, OpenGL ES 3.2 V@0.0.0 (GIT@1a2b3c4, I5e6f708))",
    "maxTextureSize": 16384
  },
  "swiftshader": {
    "vendor": "Google Inc. (Google)",
    "renderer": "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
    "maxTextureSize": 8192
  }
};

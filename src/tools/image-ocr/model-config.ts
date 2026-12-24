/**
 * Self-hosted OCR assets. Kept free of browser/runtime APIs so both the build-time
 * sync script and the OCR engine can consume the same pinned manifest.
 */

export const OCR_ASSET_VERSION = '1';
export const OCR_ASSET_ROOT = `ocr/v${OCR_ASSET_VERSION}`;
export const OCR_MODEL_SOURCE_BASE =
  'https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/main';

/** Must match the exact onnxruntime-web dependency; its loader and WASM are shipped together. */
export const OCR_RUNTIME_VERSION = '1.24.2';
export const OCR_RUNTIME_FILES = [
  'ort-wasm-simd-threaded.jsep.mjs',
  'ort-wasm-simd-threaded.jsep.wasm',
] as const;

/** Cloudflare Pages rejects a single static asset above 25 MiB. */
export const OCR_MAX_ASSET_BYTES = 25 * 1024 * 1024;

export type OcrModelTier = 'tiny' | 'small';
export type OcrModelAssetRole = 'detection' | 'recognition' | 'dictionary';

export interface OcrModelAsset {
  role: OcrModelAssetRole;
  /** Path on the model repository. */
  source: string;
  /** Same-origin path under public/, without a leading slash. */
  path: string;
  sha256: string;
  bytes: number;
}

export interface OcrModelSpec {
  id: OcrModelTier;
  assets: Record<OcrModelAssetRole, OcrModelAsset>;
  totalBytes: number;
}

const tiny: OcrModelSpec = {
  id: 'tiny',
  assets: {
    detection: {
      role: 'detection',
      source: 'detection/PP-OCRv6_tiny_det.onnx',
      path: `${OCR_ASSET_ROOT}/models/tiny/det.onnx`,
      sha256: '193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8',
      bytes: 1_780_590,
    },
    recognition: {
      role: 'recognition',
      source: 'recognition/PP-OCRv6_tiny_rec.onnx',
      path: `${OCR_ASSET_ROOT}/models/tiny/rec.onnx`,
      sha256: '9ef676d6ed3c88256a2d92c640c44f25b0c40947e111b14b8be8f594091563e6',
      bytes: 4_462_639,
    },
    dictionary: {
      role: 'dictionary',
      source: 'recognition/ppocrv6_tiny_dict.txt',
      path: `${OCR_ASSET_ROOT}/models/tiny/dict.txt`,
      sha256: '2f3717bbd530b681b6db3be35cc485e8a41a932b9558b833986bf0894eb21f2d',
      bytes: 27_157,
    },
  },
  totalBytes: 1_780_590 + 4_462_639 + 27_157,
};

const small: OcrModelSpec = {
  id: 'small',
  assets: {
    detection: {
      role: 'detection',
      source: 'detection/PP-OCRv6_small_det.onnx',
      path: `${OCR_ASSET_ROOT}/models/small/det.onnx`,
      sha256: 'd73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e',
      bytes: 9_880_512,
    },
    recognition: {
      role: 'recognition',
      source: 'recognition/PP-OCRv6_small_rec.onnx',
      path: `${OCR_ASSET_ROOT}/models/small/rec.onnx`,
      sha256: '5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634',
      bytes: 21_159_378,
    },
    dictionary: {
      role: 'dictionary',
      source: 'recognition/ppocrv6_dict.txt',
      path: `${OCR_ASSET_ROOT}/models/small/dict.txt`,
      sha256: '41557512862dfe31970cf22407742b629725461dd84c0d8771bde9c87c2202c8',
      bytes: 74_948,
    },
  },
  totalBytes: 9_880_512 + 21_159_378 + 74_948,
};

export const OCR_MODEL_SPECS: Record<OcrModelTier, OcrModelSpec> = { tiny, small };

export const OCR_MODEL_TIERS: readonly OcrModelTier[] = ['tiny', 'small'];

export function isOcrModelTier(value: unknown): value is OcrModelTier {
  return value === 'tiny' || value === 'small';
}

#!/usr/bin/env tsx
/**
 * Fetches the pinned OCR models and copies the matching ONNX Runtime Web loader/WASM
 * into public/ocr/v<N>. Everything is served same-origin at runtime; no browser request
 * ever reaches Hugging Face or a CDN.
 *
 * Usage:
 *   tsx scripts/sync-ocr-assets.ts             # strict (prebuild)
 *   tsx scripts/sync-ocr-assets.ts --optional  # keep dev server usable if assets are unavailable
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  OCR_ASSET_ROOT,
  OCR_MAX_ASSET_BYTES,
  OCR_MODEL_SOURCE_BASE,
  type OcrModelAsset,
  OCR_MODEL_SPECS,
  OCR_MODEL_TIERS,
  OCR_RUNTIME_FILES,
  OCR_RUNTIME_VERSION,
} from '../src/tools/image-ocr/model-config.ts';

const ROOT = process.cwd();
const CACHE_DIR = path.join(ROOT, '.cache/ocr/source');
const PUBLIC_DIR = path.join(ROOT, 'public');
const optional = process.argv.includes('--optional');

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function tryRead(file: string): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await readFile(file));
  } catch {
    return null;
  }
}

async function matches(
  file: string,
  expected: { sha256: string; bytes: number },
): Promise<boolean> {
  const bytes = await tryRead(file);
  return bytes !== null && bytes.length === expected.bytes && sha256(bytes) === expected.sha256;
}

async function download(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function syncModel(asset: OcrModelAsset, label: string) {
  if (asset.bytes > OCR_MAX_ASSET_BYTES) {
    throw new Error(
      `${label} is ${asset.bytes} bytes; the static-host limit is ${OCR_MAX_ASSET_BYTES}`,
    );
  }
  const expected = { sha256: asset.sha256, bytes: asset.bytes };
  const cacheFile = path.join(CACHE_DIR, path.basename(asset.source));
  const destination = path.join(PUBLIC_DIR, asset.path);

  if (!(await matches(cacheFile, expected))) {
    const bytes = await download(`${OCR_MODEL_SOURCE_BASE}/${asset.source}`);
    if (bytes.length !== expected.bytes || sha256(bytes) !== expected.sha256) {
      throw new Error(
        `${label} failed integrity check (got ${bytes.length} bytes, sha256 ${sha256(bytes)})`,
      );
    }
    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(cacheFile, bytes);
  }

  if (!(await matches(destination, expected))) {
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(cacheFile, destination);
    console.log(`[ocr] ${label}: copied`);
  } else {
    console.log(`[ocr] ${label}: present`);
  }
}

async function syncRuntime(file: string) {
  const source = path.join(ROOT, 'node_modules/onnxruntime-web/dist', file);
  const destination = path.join(PUBLIC_DIR, OCR_ASSET_ROOT, 'ort', OCR_RUNTIME_VERSION, file);
  const bytes = await readFile(source);
  if (bytes.length > OCR_MAX_ASSET_BYTES) {
    throw new Error(
      `${file} is ${bytes.length} bytes; the static-host limit is ${OCR_MAX_ASSET_BYTES}`,
    );
  }
  const existing = await tryRead(destination);
  if (existing && sha256(existing) === sha256(bytes)) {
    console.log(`[ocr] ort/${file}: present`);
    return;
  }
  await mkdir(path.dirname(destination), { recursive: true });
  await copyFile(source, destination);
  console.log(`[ocr] ort/${file}: copied`);
}

async function main() {
  const runtimePackage = JSON.parse(
    await readFile(path.join(ROOT, 'node_modules/onnxruntime-web/package.json'), 'utf8'),
  ) as { version: string };
  if (runtimePackage.version !== OCR_RUNTIME_VERSION) {
    throw new Error(
      `onnxruntime-web ${runtimePackage.version} is installed but this asset set was verified against ${OCR_RUNTIME_VERSION}`,
    );
  }

  let failures = 0;
  for (const tier of OCR_MODEL_TIERS) {
    const spec = OCR_MODEL_SPECS[tier];
    for (const [role, asset] of Object.entries(spec.assets)) {
      try {
        await syncModel(asset, `${tier}/${role}`);
      } catch (error) {
        if (!optional) throw error;
        failures += 1;
        console.warn(`[ocr] ${tier}/${role}: skipped (${(error as Error).message})`);
      }
    }
  }

  for (const file of OCR_RUNTIME_FILES) {
    try {
      await syncRuntime(file);
    } catch (error) {
      if (!optional) throw error;
      failures += 1;
      console.warn(`[ocr] ort/${file}: skipped (${(error as Error).message})`);
    }
  }

  if (failures > 0) {
    console.warn(
      '[ocr] assets incomplete; the OCR tool will report that its resources are unavailable',
    );
  } else {
    const wasm = path.join(
      PUBLIC_DIR,
      OCR_ASSET_ROOT,
      'ort',
      OCR_RUNTIME_VERSION,
      'ort-wasm-simd-threaded.jsep.wasm',
    );
    const info = await stat(wasm);
    if (info.size > OCR_MAX_ASSET_BYTES) {
      throw new Error('OCR runtime exceeds the static-host limit');
    }
  }
}

main().catch((error) => {
  console.error(`[ocr] asset sync failed: ${(error as Error).message}`);
  process.exit(1);
});

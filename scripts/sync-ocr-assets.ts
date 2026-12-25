#!/usr/bin/env tsx
/**
 * Fetches the pinned OCR models into public/ocr/v<N>. The shared ONNX Runtime Web
 * loader/WASM lives under public/ort/<version>/ and is synced by sync-ort-runtime.ts.
 * Everything is served same-origin at runtime; no browser request reaches Hugging Face
 * or a CDN.
 *
 * Usage:
 *   tsx scripts/sync-ocr-assets.ts             # strict (prebuild)
 *   tsx scripts/sync-ocr-assets.ts --optional  # keep dev server usable if assets are unavailable
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  OCR_MAX_ASSET_BYTES,
  OCR_MODEL_SOURCE_BASE,
  type OcrModelAsset,
  OCR_MODEL_SPECS,
  OCR_MODEL_TIERS,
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

async function main() {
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

  if (failures > 0) {
    console.warn(
      '[ocr] assets incomplete; the OCR tool will report that its resources are unavailable',
    );
  } else {
    console.log('[ocr] assets complete');
  }
}

main().catch((error) => {
  console.error(`[ocr] asset sync failed: ${(error as Error).message}`);
  process.exit(1);
});

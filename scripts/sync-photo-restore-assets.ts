#!/usr/bin/env tsx
/**
 * Fetches the pinned photo-restore ONNX models, verifies their SHA-256 and splits them
 * into < 16 MiB chunks under public/photo-restore/v<N>/ (Cloudflare Pages rejects files
 * over 25 MiB). The browser reassembles chunks into Cache Storage at first use.
 *
 * Usage:
 *   tsx scripts/sync-photo-restore-assets.ts             # strict (prebuild)
 *   tsx scripts/sync-photo-restore-assets.ts --optional  # keep dev server usable if unavailable
 *   tsx scripts/sync-photo-restore-assets.ts --only=nafnet-deblur
 *
 * PHOTO_RESTORE_SOURCE_BASE can point at a mirror; the default is huggingface.co.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  PHOTO_MAX_ASSET_BYTES,
  PHOTO_MODEL_IDS,
  PHOTO_MODEL_SOURCE_BASE,
  PHOTO_MODEL_SPECS,
  type PhotoModelId,
  type PhotoModelSpec,
} from '../src/tools/photo-restore/model-config.ts';

const ROOT = process.cwd();
const CACHE_DIR = path.join(ROOT, '.cache/photo-restore/source');
const PUBLIC_DIR = path.join(ROOT, 'public');
const CHUNK_BYTES = 16 * 1024 * 1024;
const optional = process.argv.includes('--optional');
const onlyArg = process.argv.find((arg) => arg.startsWith('--only='));
const only = onlyArg ? (onlyArg.slice('--only='.length) as PhotoModelId) : null;
const sourceBase = (process.env.PHOTO_RESTORE_SOURCE_BASE || PHOTO_MODEL_SOURCE_BASE).replace(
  /\/+$/,
  '',
);

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function tryRead(file: string): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await readFile(file));
  } catch {
    return null;
  }
}

function chunkPath(spec: PhotoModelSpec, index: number, count: number): string {
  const width = Math.max(3, String(count - 1).length);
  return path.join(PUBLIC_DIR, `${spec.asset.path}.part${String(index).padStart(width, '0')}`);
}

async function download(url: string, destination: string): Promise<void> {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(`${destination}.part`, bytes);
  await rename(`${destination}.part`, destination);
}

async function syncModel(spec: PhotoModelSpec) {
  const id = spec.id;
  if (!/^[0-9a-f]{64}$/.test(spec.asset.sha256)) {
    throw new Error(`${id} has no pinned sha256 yet`);
  }
  if (CHUNK_BYTES > PHOTO_MAX_ASSET_BYTES) {
    throw new Error(
      `chunk size ${CHUNK_BYTES} exceeds the static-host limit ${PHOTO_MAX_ASSET_BYTES}`,
    );
  }
  const cacheFile = path.join(CACHE_DIR, `${id}.onnx`);
  let bytes = await tryRead(cacheFile);
  const valid =
    bytes !== null && bytes.length === spec.asset.bytes && sha256(bytes) === spec.asset.sha256;
  if (!valid) {
    const url = `${sourceBase}/${spec.source}`;
    console.log(`[photo-restore] ${id}: downloading ${spec.asset.bytes} bytes`);
    await download(url, cacheFile);
    bytes = new Uint8Array(await readFile(cacheFile));
    if (bytes.length !== spec.asset.bytes || sha256(bytes) !== spec.asset.sha256) {
      throw new Error(
        `${id} failed integrity check (got ${bytes.length} bytes, sha256 ${sha256(bytes)})`,
      );
    }
  }

  const count = Math.ceil(spec.asset.bytes / CHUNK_BYTES);
  const destinationDir = path.dirname(chunkPath(spec, 0, count));
  await mkdir(destinationDir, { recursive: true });
  const baseName = path.basename(spec.asset.path);
  const expectedNames = new Set(
    Array.from({ length: count }, (_, i) => path.basename(chunkPath(spec, i, count))),
  );
  for (const entry of await readdir(destinationDir)) {
    const prefix = `${baseName}.part`;
    if (entry.startsWith(prefix) && !expectedNames.has(entry)) {
      await unlink(path.join(destinationDir, entry));
    }
  }

  let wrote = 0;
  for (let i = 0; i < count; i += 1) {
    const start = i * CHUNK_BYTES;
    const end = Math.min(spec.asset.bytes, start + CHUNK_BYTES);
    const expected = bytes.subarray(start, end);
    const destination = chunkPath(spec, i, count);
    const existing = await tryRead(destination);
    if (existing && existing.length === expected.length && sha256(existing) === sha256(expected)) {
      continue;
    }
    await writeFile(destination, expected);
    wrote += 1;
  }
  console.log(
    `[photo-restore] ${id}: ${wrote === 0 ? 'present' : `copied ${wrote}/${count} chunks`} (${count} chunks)`,
  );
}

async function main() {
  const ids = only ? [only] : PHOTO_MODEL_IDS;
  if (only && !PHOTO_MODEL_SPECS[only]) throw new Error(`Unknown model: ${only}`);
  let failures = 0;
  for (const id of ids) {
    try {
      await syncModel(PHOTO_MODEL_SPECS[id]);
    } catch (error) {
      if (!optional) throw error;
      failures += 1;
      console.warn(`[photo-restore] ${id}: skipped (${(error as Error).message})`);
    }
  }
  if (failures > 0) {
    console.warn(
      '[photo-restore] assets incomplete; the tool will report that its models are unavailable',
    );
  }
}

main().catch((error) => {
  console.error(`[photo-restore] asset sync failed: ${(error as Error).message}`);
  process.exit(1);
});

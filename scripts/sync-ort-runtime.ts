#!/usr/bin/env tsx
/**
 * Copies the exact onnxruntime-web loader and chunks the WASM binary (29.5 MB, above the
 * 25 MiB static-host file cap) into public/ort/<version>/. Everything is served
 * same-origin and reassembled in the browser before the first ORT session is created.
 *
 * Usage:
 *   tsx scripts/sync-ort-runtime.ts             # strict (prebuild)
 *   tsx scripts/sync-ort-runtime.ts --optional  # keep dev server usable if unavailable
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  chunkCount,
  chunkPublicPath,
  chunkSizeAt,
  MODEL_CHUNK_BYTES,
} from '../src/core/ml/model-assets.ts';
import {
  ORT_RUNTIME_DIR,
  ORT_RUNTIME_FILES,
  ORT_RUNTIME_VERSION,
  ORT_RUNTIME_WASM_ASSET,
} from '../src/core/ml/ort-runtime.ts';

const ROOT = process.cwd();
const PUBLIC_DIR = path.join(ROOT, 'public');
const DIST_DIR = path.join(ROOT, 'node_modules/onnxruntime-web/dist');
const MAX_ASSET_BYTES = 25 * 1024 * 1024;
const optional = process.argv.includes('--optional');

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function tryRead(file: string): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await readFile(file));
  } catch {
    return null;
  }
}

async function syncRuntime() {
  const runtimePackage = JSON.parse(
    await readFile(path.join(ROOT, 'node_modules/onnxruntime-web/package.json'), 'utf8'),
  ) as { version: string };
  if (runtimePackage.version !== ORT_RUNTIME_VERSION) {
    throw new Error(
      `onnxruntime-web ${runtimePackage.version} is installed but this asset set was verified against ${ORT_RUNTIME_VERSION}`,
    );
  }
  const outDir = path.join(PUBLIC_DIR, ORT_RUNTIME_DIR);
  await mkdir(outDir, { recursive: true });
  const expected = new Set<string>();

  for (const file of ORT_RUNTIME_FILES) {
    const source = path.join(DIST_DIR, file);
    const destination = path.join(outDir, file);
    if (!file.endsWith('.mjs')) continue;
    const bytes = await readFile(source);
    if (bytes.length > MAX_ASSET_BYTES) {
      throw new Error(
        `${file} is ${bytes.length} bytes; the static-host limit is ${MAX_ASSET_BYTES}`,
      );
    }
    const existing = await tryRead(destination);
    if (existing && sha256(existing) === sha256(bytes)) {
      console.log(`[ort] ${file}: present`);
    } else {
      await copyFile(source, destination);
      console.log(`[ort] ${file}: copied`);
    }
    expected.add(file);
  }

  const wasmSource = path.join(DIST_DIR, ORT_RUNTIME_FILES[1]);
  const wasm = await readFile(wasmSource);
  if (
    wasm.length !== ORT_RUNTIME_WASM_ASSET.bytes ||
    sha256(wasm) !== ORT_RUNTIME_WASM_ASSET.sha256
  ) {
    throw new Error(
      `WASM binary does not match the pinned asset (${wasm.length} bytes, sha256 ${sha256(wasm)}); bump ORT_RUNTIME_WASM_ASSET after verifying the new runtime`,
    );
  }
  const count = chunkCount(wasm.length, MODEL_CHUNK_BYTES);
  const wasmName = path.basename(ORT_RUNTIME_WASM_ASSET.path);
  let written = 0;
  for (let i = 0; i < count; i += 1) {
    const relative = chunkPublicPath(
      ORT_RUNTIME_WASM_ASSET.path,
      i,
      wasm.length,
      MODEL_CHUNK_BYTES,
    );
    const destination = path.join(PUBLIC_DIR, relative);
    const size = chunkSizeAt(wasm.length, i, MODEL_CHUNK_BYTES);
    const piece = wasm.subarray(i * MODEL_CHUNK_BYTES, i * MODEL_CHUNK_BYTES + size);
    const existing = await tryRead(destination);
    if (!existing || sha256(existing) !== sha256(piece)) {
      await writeFile(destination, piece);
      written += 1;
    }
    expected.add(path.basename(destination));
  }
  console.log(
    `[ort] ${wasmName}: ${count} chunks (${written} updated) sha256 ${ORT_RUNTIME_WASM_ASSET.sha256.slice(0, 12)}…`,
  );

  // Remove stale files (e.g. a formerly un-chunked wasm) so nothing over the cap ships.
  for (const entry of await readdir(outDir)) {
    if (expected.has(entry)) continue;
    await unlink(path.join(outDir, entry));
    console.log(`[ort] ${entry}: removed (stale)`);
  }
}

async function main() {
  try {
    await syncRuntime();
  } catch (error) {
    if (!optional) throw error;
    console.warn(`[ort] runtime skipped (${(error as Error).message})`);
  }
}

main().catch((error) => {
  console.error(`[ort] runtime sync failed: ${(error as Error).message}`);
  process.exit(1);
});

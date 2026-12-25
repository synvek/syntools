import {
  loadModelFile,
  MODEL_CHUNK_BYTES,
  type ModelFileAsset,
  type ModelProgress,
} from './model-assets';
import { assetUrl } from './asset-url';

export { assetUrl };

/**
 * Shared onnxruntime-web runtime. Every ONNX tool loads the exact same pinned version
 * from `public/ort/<version>/`, served same-origin.
 *
 * The jsep WASM binary is larger than 25 MiB (the static-host per-file cap), so the
 * sync script splits it into 16 MiB chunks. At runtime the chunks are reassembled and
 * handed to ORT through `env.wasm.wasmBinary` before the first session is created.
 */

export const ORT_RUNTIME_VERSION = '1.31.1';

/** Logical runtime files; the .mjs loader is served directly and the .wasm in chunks. */
export const ORT_RUNTIME_FILES = [
  'ort-wasm-simd-threaded.jsep.mjs',
  'ort-wasm-simd-threaded.jsep.wasm',
] as const;

export const ORT_RUNTIME_DIR = `ort/${ORT_RUNTIME_VERSION}/`;

export const ORT_RUNTIME_WASM_ASSET: ModelFileAsset = {
  path: `ort/${ORT_RUNTIME_VERSION}/ort-wasm-simd-threaded.jsep.wasm`,
  bytes: 29_520_971,
  sha256: '5ab8361783822d02a57d1e97cf2514bceb451a628f2b29ae0d7b6e618201ff8f',
};

export const ORT_RUNTIME_CACHE_NAME = `syntools-ort-runtime-v${ORT_RUNTIME_VERSION}`;

interface OrtEnvLike {
  wasm: {
    wasmPaths?: unknown;
    wasmBinary?: ArrayBufferLike | Uint8Array;
    numThreads?: number;
    proxy?: boolean;
  };
  logLevel?: 'verbose' | 'info' | 'warning' | 'error' | 'fatal';
}

/**
 * Configure ORT before any session is created. Single-threaded WASM is used because
 * the app is not cross-origin isolated; WebGPU is selected per session instead.
 */
export function configureOrtRuntime(env: OrtEnvLike): void {
  env.wasm.wasmPaths = assetUrl(ORT_RUNTIME_DIR);
  env.wasm.numThreads = 1;
  env.wasm.proxy = false;
  env.logLevel = 'error';
}

let wasmBinaryPromise: Promise<Uint8Array> | null = null;

export interface OrtRuntimeLoadOptions {
  onProgress?: (progress: ModelProgress) => void;
  signal?: AbortSignal;
}

/** Load the chunked WASM binary (cached in Cache Storage) as a single buffer. */
export function loadOrtRuntimeBinary(options: OrtRuntimeLoadOptions = {}): Promise<Uint8Array> {
  if (!wasmBinaryPromise) {
    wasmBinaryPromise = loadModelFile(ORT_RUNTIME_WASM_ASSET, {
      cacheName: ORT_RUNTIME_CACHE_NAME,
      chunkBytes: MODEL_CHUNK_BYTES,
      onProgress: options.onProgress,
      signal: options.signal,
    })
      .then((buffer) => new Uint8Array(buffer))
      .catch((error) => {
        wasmBinaryPromise = null;
        throw error;
      });
  }
  return wasmBinaryPromise;
}

/** Configure ORT and make sure the WASM binary is available before creating sessions. */
export async function ensureOrtRuntime(
  env: OrtEnvLike,
  options: OrtRuntimeLoadOptions = {},
): Promise<void> {
  configureOrtRuntime(env);
  if (env.wasm.wasmBinary) return;
  const binary = await loadOrtRuntimeBinary(options);
  env.wasm.wasmBinary = binary;
}

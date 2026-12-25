import * as ort from 'onnxruntime-web';
import { configureOrtRuntime, ensureOrtRuntime } from '@/core/ml/ort-runtime';
import {
  loadModelFile,
  ModelAssetError,
  MODEL_CHUNK_BYTES,
  type ModelFileAsset,
  type ModelProgress,
} from '@/core/ml/model-assets';
import { classifyEngineFailure, PhotoError, type PhotoErrorCode } from '../core';
import {
  PHOTO_CACHE_NAME,
  PHOTO_MODEL_SPECS,
  type PhotoModelId,
  type PhotoModelSpec,
} from '../model-config';

configureOrtRuntime(ort.env);

export type ExecutionBackend = 'webgpu' | 'wasm';

export interface LoadedModel {
  session: ort.InferenceSession;
  backend: ExecutionBackend;
  spec: PhotoModelSpec;
}

const MAX_SESSIONS = 3;

/**
 * WebGPU must only be listed for models verified to produce correct pixels on it. The
 * OpenCV NAFNet deblur graph executes on WebGPU without throwing but returns corrupted
 * (posterised pattern) output on ORT Web 1.31, so it is pinned to single-threaded WASM.
 */
const GPU_PREFERRED: ReadonlySet<PhotoModelId> = new Set(['lama', 'gfpgan']);

export interface SessionLoadReporter {
  onDownload?: (progress: ModelProgress) => void;
  onInitialize?: () => void;
  signal?: AbortSignal;
}

function mapAssetError(error: unknown): PhotoError {
  if (error instanceof ModelAssetError) {
    const code: PhotoErrorCode =
      error.code === 'UNAVAILABLE'
        ? 'MODEL_UNAVAILABLE'
        : error.code === 'INTEGRITY_FAILED'
          ? 'MODEL_DOWNLOAD_FAILED'
          : error.code === 'CANCELLED'
            ? 'CANCELLED'
            : 'MODEL_DOWNLOAD_FAILED';
    return new PhotoError(code);
  }
  if (error instanceof PhotoError) return error;
  if (error instanceof DOMException && error.name === 'AbortError')
    return new PhotoError('CANCELLED');
  return new PhotoError(classifyEngineFailure(error));
}

async function webGpuAvailable(): Promise<boolean> {
  try {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
    if (!gpu) return false;
    return Boolean(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

/**
 * Worker-side session cache. Models are downloaded lazily (chunked + Cache Storage) and
 * sessions are evicted LRU so only a few hundred MB of weights stay resident.
 */
export class ModelSessionCache {
  private readonly entries = new Map<PhotoModelId, LoadedModel>();
  private gpuAvailable: boolean | null = null;

  async get(modelId: PhotoModelId, reporter: SessionLoadReporter = {}): Promise<LoadedModel> {
    const hit = this.entries.get(modelId);
    if (hit) {
      // Refresh LRU position.
      this.entries.delete(modelId);
      this.entries.set(modelId, hit);
      return hit;
    }
    if (reporter.signal?.aborted) throw new PhotoError('CANCELLED');
    const spec = PHOTO_MODEL_SPECS[modelId];
    const asset: ModelFileAsset = spec.asset;
    let buffer: ArrayBuffer;
    try {
      buffer = await loadModelFile(asset, {
        cacheName: PHOTO_CACHE_NAME,
        chunkBytes: MODEL_CHUNK_BYTES,
        onProgress: reporter.onDownload,
        signal: reporter.signal,
      });
    } catch (error) {
      throw mapAssetError(error);
    }
    if (reporter.signal?.aborted) throw new PhotoError('CANCELLED');
    try {
      await ensureOrtRuntime(ort.env, { signal: reporter.signal });
    } catch (error) {
      throw mapAssetError(error);
    }
    if (reporter.signal?.aborted) throw new PhotoError('CANCELLED');
    reporter.onInitialize?.();

    if (!GPU_PREFERRED.has(modelId)) {
      return this.createAndStore(spec, buffer, 'wasm', reporter.signal);
    }
    if (this.gpuAvailable === null) this.gpuAvailable = await webGpuAvailable();
    if (this.gpuAvailable) {
      try {
        return await this.createAndStore(spec, buffer, 'webgpu', reporter.signal);
      } catch {
        // WebGPU can fail for quantized/unsupported graphs; WASM remains the reliable fallback.
      }
    }
    return this.createAndStore(spec, buffer, 'wasm', reporter.signal);
  }

  private async createAndStore(
    spec: PhotoModelSpec,
    buffer: ArrayBuffer,
    backend: ExecutionBackend,
    signal?: AbortSignal,
  ): Promise<LoadedModel> {
    while (this.entries.size >= MAX_SESSIONS) {
      const oldest = this.entries.keys().next().value;
      if (!oldest) break;
      const entry = this.entries.get(oldest);
      this.entries.delete(oldest);
      if (entry) await releaseSession(entry.session);
    }
    try {
      const session = await createSession(buffer, spec, backend);
      const loaded: LoadedModel = { session, backend, spec };
      this.entries.set(spec.id, loaded);
      if (signal?.aborted) {
        this.entries.delete(spec.id);
        await releaseSession(session);
        throw new PhotoError('CANCELLED');
      }
      return loaded;
    } catch (error) {
      if (error instanceof PhotoError) throw error;
      throw new PhotoError(classifyEngineFailure(error));
    }
  }

  /**
   * Re-create a WebGPU session on WASM after an inference-time failure (some quantized graphs
   * initialize on WebGPU but fail when executed). The cached model chunks are reused.
   */
  async fallBackToWasm(
    model: LoadedModel,
    reporter: SessionLoadReporter = {},
  ): Promise<LoadedModel> {
    if (model.backend !== 'webgpu') return model;
    if (reporter.signal?.aborted) throw new PhotoError('CANCELLED');
    const spec = model.spec;
    let buffer: ArrayBuffer;
    try {
      buffer = await loadModelFile(spec.asset, {
        cacheName: PHOTO_CACHE_NAME,
        chunkBytes: MODEL_CHUNK_BYTES,
        onProgress: reporter.onDownload,
        signal: reporter.signal,
      });
    } catch (error) {
      throw mapAssetError(error);
    }
    if (reporter.signal?.aborted) throw new PhotoError('CANCELLED');
    if (this.entries.get(spec.id) === model) this.entries.delete(spec.id);
    await releaseSession(model.session);
    reporter.onInitialize?.();
    return this.createAndStore(spec, buffer, 'wasm', reporter.signal);
  }

  async dispose(): Promise<void> {
    const sessions = Array.from(this.entries.values());
    this.entries.clear();
    await Promise.all(sessions.map((entry) => releaseSession(entry.session)));
  }
}

async function createSession(
  buffer: ArrayBuffer,
  spec: PhotoModelSpec,
  backend: ExecutionBackend,
): Promise<ort.InferenceSession> {
  const options: Record<string, unknown> = {
    executionProviders: backend === 'webgpu' ? ['webgpu'] : ['wasm'],
    graphOptimizationLevel: 'all',
  };
  if (spec.id === 'lama') {
    // Required by the int4/int8 LaMa export: constant-fold quantize/dequantize weights.
    options.extra = { session: { disable_quant_qdq: '1' } };
  }
  return ort.InferenceSession.create(
    buffer,
    options as unknown as ort.InferenceSession.SessionOptions,
  );
}

async function releaseSession(session: ort.InferenceSession): Promise<void> {
  try {
    const maybe = session as unknown as { release?: () => Promise<void> | void };
    await maybe.release?.();
  } catch {
    // Already released by ORT.
  }
}

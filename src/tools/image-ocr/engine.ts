import * as ort from 'onnxruntime-web';
import type { PaddleOcrService as PaddleOcrServiceInstance } from 'ppu-paddle-ocr/web';
import { configureOrtRuntime, ensureOrtRuntime, assetUrl } from '@/core/ml/ort-runtime';
import { ModelAssetError } from '@/core/ml/model-assets';
import {
  classifyOcrFailure,
  fitImageWithin,
  OcrError,
  OCR_MAX_IMAGE_SIDE,
  type OcrErrorCode,
  type OcrImageInfo,
} from './core';
import { OCR_ASSET_VERSION, OCR_MODEL_SPECS, type OcrModelTier } from './model-config';
import type { OcrProgress, OcrRecognitionResult } from './protocol';

const CACHE_NAME = `syntools-ocr-assets-v${OCR_ASSET_VERSION}`;

// Must run before `ppu-paddle-ocr/web` is evaluated: its platform module otherwise
// installs a jsDelivr wasmPaths default at import time.
configureOrtRuntime(ort.env);

async function openAssetCache(): Promise<Cache | null> {
  try {
    if (typeof caches === 'undefined') return null;
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

async function readCachedAsset(cache: Cache | null, url: string, expectedBytes: number) {
  if (!cache) return null;
  try {
    const response = await cache.match(url);
    if (!response) return null;
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength !== expectedBytes) {
      await cache.delete(url);
      return null;
    }
    return bytes;
  } catch {
    return null;
  }
}

async function readStream(
  response: Response,
  expectedBytes: number,
  onChunk: (bytes: number) => void,
): Promise<ArrayBuffer> {
  if (!response.body) {
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength !== expectedBytes) throw new OcrError('MODEL_DOWNLOAD_FAILED');
    onChunk(bytes.byteLength);
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    chunks.push(value);
    received += value.byteLength;
    onChunk(value.byteLength);
  }
  if (received !== expectedBytes) throw new OcrError('MODEL_DOWNLOAD_FAILED');
  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

async function fetchModelAsset(
  url: string,
  expectedBytes: number,
  cache: Cache | null,
  onChunk: (bytes: number) => void,
): Promise<ArrayBuffer> {
  const cached = await readCachedAsset(cache, url, expectedBytes);
  if (cached) {
    onChunk(cached.byteLength);
    return cached;
  }

  let response: Response;
  try {
    response = await fetch(url, { credentials: 'same-origin', cache: 'no-cache' });
  } catch {
    throw new OcrError('MODEL_DOWNLOAD_FAILED');
  }
  if (!response.ok) throw new OcrError('MODEL_UNAVAILABLE');

  const bytes = await readStream(response, expectedBytes, onChunk);
  if (cache) {
    try {
      await cache.put(
        url,
        new Response(bytes.slice(0), {
          status: 200,
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
      );
    } catch {
      // Storage quota or private-mode restrictions: the HTTP cache still serves repeated loads.
    }
  }
  return bytes;
}

async function loadModelAssets(
  tier: OcrModelTier,
  onProgress: (progress: OcrProgress) => void,
): Promise<{ detection: ArrayBuffer; recognition: ArrayBuffer; dictionary: ArrayBuffer }> {
  const spec = OCR_MODEL_SPECS[tier];
  const cache = await openAssetCache();
  const total = spec.totalBytes;
  let loaded = 0;
  onProgress({ stage: 'downloading', loaded, total });

  const onChunk = (bytes: number) => {
    loaded += bytes;
    onProgress({ stage: 'downloading', loaded, total });
  };

  const detection = await fetchModelAsset(
    assetUrl(spec.assets.detection.path),
    spec.assets.detection.bytes,
    cache,
    onChunk,
  );
  const recognition = await fetchModelAsset(
    assetUrl(spec.assets.recognition.path),
    spec.assets.recognition.bytes,
    cache,
    onChunk,
  );
  const dictionary = await fetchModelAsset(
    assetUrl(spec.assets.dictionary.path),
    spec.assets.dictionary.bytes,
    cache,
    onChunk,
  );

  return { detection, recognition, dictionary };
}

function createCanvas(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  throw new OcrError('ENGINE_INIT_FAILED');
}

/** Decode, honor EXIF orientation, paint a white ground, and cap the long side. */
async function prepareImage(bytes: ArrayBuffer, mime: string) {
  if (typeof createImageBitmap !== 'function') throw new OcrError('IMAGE_DECODE_FAILED');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(
      new Blob([bytes], { type: mime || 'application/octet-stream' }),
    );
  } catch {
    throw new OcrError('IMAGE_DECODE_FAILED');
  }
  try {
    const originalWidth = bitmap.width;
    const originalHeight = bitmap.height;
    const fitted = fitImageWithin(originalWidth, originalHeight, OCR_MAX_IMAGE_SIDE);
    const canvas = createCanvas(fitted.width, fitted.height);
    const context = canvas.getContext('2d') as
      CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!context) throw new OcrError('ENGINE_INIT_FAILED');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, fitted.width, fitted.height);
    context.drawImage(bitmap, 0, 0, fitted.width, fitted.height);
    const info: OcrImageInfo = {
      width: fitted.width,
      height: fitted.height,
      originalWidth,
      originalHeight,
      downscaled: fitted.downscaled,
    };
    return { canvas, info };
  } finally {
    bitmap.close();
  }
}

export class OcrEngine {
  private tier: OcrModelTier | null = null;
  private service: PaddleOcrServiceInstance | null = null;
  private disposed = false;

  async recognize(
    tier: OcrModelTier,
    bytes: ArrayBuffer,
    mime: string,
    onProgress: (progress: OcrProgress) => void,
  ): Promise<OcrRecognitionResult> {
    if (this.disposed) throw new OcrError('CANCELLED');
    onProgress({ stage: 'preparing' });
    const { canvas, info } = await prepareImage(bytes, mime);
    const service = await this.ensureService(tier, onProgress);
    if (this.disposed) throw new OcrError('CANCELLED');

    onProgress({ stage: 'recognizing' });
    try {
      const result = await service.recognize(canvas);
      return { text: result.text, info };
    } catch (error) {
      throw new OcrError(classifyOcrFailure(error));
    }
  }

  private async ensureService(
    tier: OcrModelTier,
    onProgress: (progress: OcrProgress) => void,
  ): Promise<PaddleOcrServiceInstance> {
    if (this.service && this.tier === tier) return this.service;
    await this.releaseService();
    if (this.disposed) throw new OcrError('CANCELLED');

    let service: PaddleOcrServiceInstance;
    try {
      const assets = await loadModelAssets(tier, onProgress);
      if (this.disposed) throw new OcrError('CANCELLED');
      try {
        await ensureOrtRuntime(ort.env);
      } catch (error) {
        if (error instanceof ModelAssetError) {
          const code: OcrErrorCode =
            error.code === 'UNAVAILABLE'
              ? 'MODEL_UNAVAILABLE'
              : error.code === 'CANCELLED'
                ? 'CANCELLED'
                : 'MODEL_DOWNLOAD_FAILED';
          throw new OcrError(code);
        }
        throw error;
      }
      if (this.disposed) throw new OcrError('CANCELLED');
      onProgress({ stage: 'initializing' });
      // Dynamic import happens after the onnxruntime-web configuration above.
      const { PaddleOcrService } = await import('ppu-paddle-ocr/web');
      service = new PaddleOcrService({
        model: {
          detection: assets.detection,
          recognition: assets.recognition,
          charactersDictionary: assets.dictionary,
        },
        debugging: { verbose: false, debug: false },
        session: { graphOptimizationLevel: 'all' },
      });
      await service.initialize();
    } catch (error) {
      if (error instanceof OcrError) throw error;
      throw new OcrError(classifyOcrFailure(error));
    }

    if (this.disposed) {
      await service.destroy().catch(() => undefined);
      throw new OcrError('CANCELLED');
    }
    this.tier = tier;
    this.service = service;
    return service;
  }

  private async releaseService() {
    const service = this.service;
    this.service = null;
    this.tier = null;
    if (service) await service.destroy().catch(() => undefined);
  }

  async dispose() {
    this.disposed = true;
    await this.releaseService();
  }
}

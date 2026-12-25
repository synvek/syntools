import { assetUrl } from './asset-url';

/**
 * Shared loader for self-hosted ONNX assets. Large models are split into fixed-size
 * chunks (under the static-host per-file limit), cached chunk-by-chunk in Cache Storage,
 * streamed with progress, reassembled in memory and verified against a pinned SHA-256.
 */

export const MODEL_CHUNK_BYTES = 16 * 1024 * 1024;

export type ModelAssetErrorCode =
  'UNAVAILABLE' | 'DOWNLOAD_FAILED' | 'INTEGRITY_FAILED' | 'CANCELLED';

export class ModelAssetError extends Error {
  readonly code: ModelAssetErrorCode;

  constructor(code: ModelAssetErrorCode) {
    super(code);
    this.name = 'ModelAssetError';
    this.code = code;
  }
}

export interface ModelFileAsset {
  /** Same-origin path under public/, without a leading slash. */
  path: string;
  bytes: number;
  sha256: string;
}

export interface ModelProgress {
  loaded: number;
  total: number;
}

export interface ModelFileLoaderOptions {
  cacheName: string;
  chunkBytes?: number;
  onProgress?: (progress: ModelProgress) => void;
  signal?: AbortSignal;
  /** When false, skip Cache Storage (useful where the API is unavailable). */
  useCache?: boolean;
}

export function chunkCount(totalBytes: number, chunkBytes = MODEL_CHUNK_BYTES): number {
  if (totalBytes <= 0 || chunkBytes <= 0) return 0;
  return Math.ceil(totalBytes / chunkBytes);
}

export function chunkSizeAt(
  totalBytes: number,
  index: number,
  chunkBytes = MODEL_CHUNK_BYTES,
): number {
  const count = chunkCount(totalBytes, chunkBytes);
  if (index < 0 || index >= count) return 0;
  return Math.min(chunkBytes, totalBytes - index * chunkBytes);
}

export function chunkPublicPath(
  assetPath: string,
  index: number,
  totalBytes: number,
  chunkBytes = MODEL_CHUNK_BYTES,
): string {
  const width = Math.max(3, String(chunkCount(totalBytes, chunkBytes) - 1).length);
  return `${assetPath}.part${String(index).padStart(width, '0')}`;
}

async function openCache(cacheName: string): Promise<Cache | null> {
  try {
    if (typeof caches === 'undefined') return null;
    return await caches.open(cacheName);
  } catch {
    return null;
  }
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ModelAssetError('CANCELLED');
}

async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const digest = await subtle.digest('SHA-256', bytes as unknown as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function readCachedChunk(
  cache: Cache | null,
  url: string,
  expectedBytes: number,
): Promise<Uint8Array | null> {
  if (!cache) return null;
  try {
    const response = await cache.match(url);
    if (!response) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength !== expectedBytes) {
      await cache.delete(url);
      return null;
    }
    return bytes;
  } catch {
    return null;
  }
}

async function deleteAssetChunks(
  cache: Cache | null,
  asset: ModelFileAsset,
  chunkBytes: number,
): Promise<void> {
  if (!cache) return;
  const count = chunkCount(asset.bytes, chunkBytes);
  for (let i = 0; i < count; i += 1) {
    const url = assetUrl(chunkPublicPath(asset.path, i, asset.bytes, chunkBytes));
    try {
      await cache.delete(url);
    } catch {
      // Best effort; a corrupt chunk is re-checked on every read.
    }
  }
}

async function fetchChunk(
  url: string,
  expectedBytes: number,
  onBytes: (bytes: number) => void,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    checkAborted(signal);
    try {
      const response = await fetch(url, { credentials: 'same-origin', signal });
      if (!response.ok) {
        if (response.status === 404 || response.status === 410) {
          throw new ModelAssetError('UNAVAILABLE');
        }
        throw new ModelAssetError('DOWNLOAD_FAILED');
      }
      if (!response.body) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength !== expectedBytes) throw new ModelAssetError('DOWNLOAD_FAILED');
        onBytes(bytes.byteLength);
        return bytes;
      }
      const reader = response.body.getReader();
      const parts: Uint8Array[] = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        parts.push(value);
        received += value.byteLength;
        onBytes(value.byteLength);
        if (received > expectedBytes) {
          await reader.cancel();
          throw new ModelAssetError('DOWNLOAD_FAILED');
        }
      }
      if (received !== expectedBytes) throw new ModelAssetError('DOWNLOAD_FAILED');
      const merged = new Uint8Array(received);
      let offset = 0;
      for (const part of parts) {
        merged.set(part, offset);
        offset += part.byteLength;
      }
      return merged;
    } catch (error) {
      if (error instanceof ModelAssetError) {
        if (error.code === 'UNAVAILABLE' || error.code === 'CANCELLED') throw error;
      }
      if (signal?.aborted) throw new ModelAssetError('CANCELLED');
      // A failed attempt may have reported partial progress; the caller only commits
      // progress after a chunk is complete, so no rollback is needed here.
      lastError = error;
    }
  }
  throw lastError instanceof ModelAssetError ? lastError : new ModelAssetError('DOWNLOAD_FAILED');
}

function abortError(): ModelAssetError {
  return new ModelAssetError('CANCELLED');
}

/**
 * Load one model file as a contiguous ArrayBuffer. Missing chunks are fetched
 * sequentially so first-run downloads resume from whatever is already cached.
 */
export async function loadModelFile(
  asset: ModelFileAsset,
  options: ModelFileLoaderOptions,
): Promise<ArrayBuffer> {
  const chunkBytes = options.chunkBytes ?? MODEL_CHUNK_BYTES;
  const count = chunkCount(asset.bytes, chunkBytes);
  const cache = options.useCache === false ? null : await openCache(options.cacheName);
  const chunks: Uint8Array[] = [];
  let completed = 0;
  let inFlight = 0;
  const report = () => options.onProgress?.({ loaded: completed + inFlight, total: asset.bytes });
  report();

  for (let i = 0; i < count; i += 1) {
    checkAborted(options.signal);
    const expected = chunkSizeAt(asset.bytes, i, chunkBytes);
    const path = chunkPublicPath(asset.path, i, asset.bytes, chunkBytes);
    const url = assetUrl(path);
    let bytes = await readCachedChunk(cache, url, expected);
    if (bytes) {
      inFlight = 0;
      completed += expected;
      report();
      chunks.push(bytes);
      continue;
    }
    inFlight = 0;
    bytes = await fetchChunk(
      url,
      expected,
      (delta) => {
        inFlight = Math.min(expected, inFlight + delta);
        options.onProgress?.({ loaded: completed + inFlight, total: asset.bytes });
      },
      options.signal,
    );
    if (cache) {
      try {
        const init = {
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(bytes.byteLength),
          },
        };
        // Copy the view to an owned buffer before handing it to Cache Storage.
        await cache.put(url, new Response(bytes.slice(), init));
      } catch {
        // Quota/private mode: HTTP cache still makes repeat loads fast.
      }
    }
    inFlight = 0;
    completed += expected;
    report();
    chunks.push(bytes);
  }

  checkAborted(options.signal);
  if (completed !== asset.bytes) throw new ModelAssetError('INTEGRITY_FAILED');
  const merged = new Uint8Array(asset.bytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const digest = await sha256Hex(merged);
  if (digest !== null && digest !== asset.sha256) {
    await deleteAssetChunks(cache, asset, chunkBytes);
    throw new ModelAssetError('INTEGRITY_FAILED');
  }
  return merged.buffer;
}

/** Number of bytes of this asset already present in Cache Storage. */
export async function getCachedModelBytes(
  asset: ModelFileAsset,
  cacheName: string,
  chunkBytes = MODEL_CHUNK_BYTES,
): Promise<number> {
  const cache = await openCache(cacheName);
  if (!cache) return 0;
  let cached = 0;
  const count = chunkCount(asset.bytes, chunkBytes);
  for (let i = 0; i < count; i += 1) {
    const expected = chunkSizeAt(asset.bytes, i, chunkBytes);
    const url = assetUrl(chunkPublicPath(asset.path, i, asset.bytes, chunkBytes));
    try {
      const response = await cache.match(url);
      if (!response) continue;
      const header = Number(response.headers.get('Content-Length'));
      if (Number.isFinite(header) && header > 0) {
        if (header === expected) cached += expected;
        else await cache.delete(url);
        continue;
      }
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength === expected) cached += expected;
      else await cache.delete(url);
    } catch {
      // Treat unreadable entries as missing.
    }
  }
  return cached;
}

export async function clearModelCache(cacheName: string): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    return await caches.delete(cacheName);
  } catch {
    return false;
  }
}

export function isAbortError(error: unknown): boolean {
  if (error instanceof ModelAssetError && error.code === 'CANCELLED') return true;
  return error instanceof DOMException && error.name === 'AbortError';
}

export { abortError };

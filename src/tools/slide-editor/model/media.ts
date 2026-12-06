import type { ToolResult } from '@/core/types';
import type { MediaAsset } from './types';
import { createId } from './factory';

/**
 * Runtime media management:
 * - Asset itself only stores bytes and metadata (serializable into drafts);
 * - objectURLs are created and cached here on demand, so undo/redo doesn't request them again.
 */

/**
 * objectURL 缓存，按**字节引用**判定新鲜度。
 *
 * 图片压缩（M2-2）会就地替换 `MediaAsset.bytes`（保留 mediaId 让同一素材的引用一起更新），
 * 只按 id 缓存会继续返回旧图的 URL，所以命中时必须同时比对 bytes 引用。
 */
const urlCache = new Map<string, { url: string; bytes: Uint8Array }>();

/** Supported image types (SVG is allowed via type 'image/svg+xml') */
const ALLOWED_IMAGE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/svg+xml',
];

/** 音视频格式（M2-1）：mp4 / webm 视频，mp3 / m4a / ogg / wav 音频 */
const ALLOWED_AV_TYPES = [
  'video/mp4',
  'video/webm',
  'audio/mpeg',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
];

const ALLOWED_MEDIA_TYPES = [...ALLOWED_IMAGE_TYPES, ...ALLOWED_AV_TYPES];

/** pptx media extension → MIME */
const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  wmf: 'image/x-wmf',
  emf: 'image/x-emf',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
};

/** MIME → extension used inside pptx (Content_Types relies on correct extensions) */
export const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
  'image/webp': 'png',
  'image/svg+xml': 'png',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
};

export type MediaKind = 'image' | 'video' | 'audio';

export function mimeFromFilename(filename: string): string | undefined {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  return MIME_BY_EXT[ext];
}

/**
 * 媒体类型：优先用固化在 asset 上的 `kind`，旧文档缺字段时按 `mime` 前缀推断。
 *
 * 所有消费点（渲染 / 导出 / 属性面板）都必须走这里，避免"新文档有 kind、旧文档没有"两套逻辑。
 */
export function mediaKind(asset: Pick<MediaAsset, 'mime' | 'kind'>): MediaKind {
  if (asset.kind) return asset.kind;
  return mediaKindOfMime(asset.mime);
}

export function mediaKindOfMime(mime: string): MediaKind {
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'image';
}

/** Detect the real media type from the byte prefix (so a lying extension can't fool us) */
export function detectMediaMime(bytes: Uint8Array): string | undefined {
  const startsWith = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (startsWith(0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (startsWith(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (startsWith(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (startsWith(0x42, 0x4d)) return 'image/bmp';
  // RIFF 容器：WEBP / WAVE 共用前缀，靠 offset 8 的两个字节区分
  if (startsWith(0x52, 0x49, 0x46, 0x46)) {
    if (bytes[8] === 0x57 && bytes[9] === 0x45) return 'image/webp';
    if (bytes[8] === 0x57 && bytes[9] === 0x41) return 'audio/wav';
  }
  if (startsWith(0x3c, 0x73, 0x76, 0x67) || startsWith(0x3c, 0x3f, 0x78, 0x6d)) {
    return 'image/svg+xml';
  }
  // MP4 / M4A：offset 4 起是 'ftyp'
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(...bytes.slice(8, 12));
    return brand.startsWith('M4A') ? 'audio/mp4' : 'video/mp4';
  }
  // WebM / Matroska：EBML 头
  if (startsWith(0x1a, 0x45, 0xdf, 0xa3)) return 'video/webm';
  // MP3：ID3 标签或帧同步
  if (startsWith(0x49, 0x44, 0x33)) return 'audio/mpeg';
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return 'audio/mpeg';
  // Ogg
  if (startsWith(0x4f, 0x67, 0x67, 0x53)) return 'audio/ogg';
  return undefined;
}

/** 只返回图片类型（`detectMediaMime` 的图片子集，保留原语义给图片相关调用方） */
export function detectImageMime(bytes: Uint8Array): string | undefined {
  const mime = detectMediaMime(bytes);
  return mime?.startsWith('image/') ? mime : undefined;
}

export function extensionForMime(mime: string): string {
  return EXT_BY_MIME[mime] ?? 'png';
}

/**
 * 浏览器能不能解码这个容器。
 *
 * 不支持的编码必须**明确报错**（计划 M2-1 的 DoD），否则用户插入后画布空白、导出后 PowerPoint 也放不了。
 * jsdom 没有实现 `canPlayType`（恒返回 ''），所以没有该 API 时视为可用，避免把整个媒体路径锁死在测试环境。
 */
function canPlayMime(mime: string): boolean {
  if (typeof document === 'undefined') return true;
  const probe =
    mediaKindOfMime(mime) === 'audio'
      ? document.createElement('audio')
      : document.createElement('video');
  if (typeof probe.canPlayType !== 'function') return true;
  return probe.canPlayType(mime) !== '';
}

/** Read a media file → MediaAsset (with real width/height for images and videos) */
export async function createMediaFromFile(file: File): Promise<ToolResult<MediaAsset>> {
  if (!ALLOWED_MEDIA_TYPES.includes(file.type)) return { ok: false, error: 'UNSUPPORTED_MEDIA' };
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const mime = detectMediaMime(bytes) ?? file.type;
  const kind = mediaKindOfMime(mime);
  const asset: MediaAsset = { id: createId('media'), mime, bytes, width: 0, height: 0, kind };
  if (kind === 'image') {
    const size = await measureImageSize(asset);
    if (!size) return { ok: false, error: 'IMAGE_DECODE_FAILED' };
    asset.width = size.width;
    asset.height = size.height;
    return { ok: true, value: asset };
  }
  if (!canPlayMime(mime)) return { ok: false, error: 'UNSUPPORTED_MEDIA_CODEC' };
  if (kind === 'video') {
    const size = await measureVideoSize(asset);
    // 读不到元数据不算失败：容器可播放但浏览器给不出尺寸时，画布用 16:9 兜底
    if (size) {
      asset.width = size.width;
      asset.height = size.height;
    }
  }
  return { ok: true, value: asset };
}

/** Create an Asset from extracted pptx media bytes */
export async function createMediaFromBytes(
  bytes: Uint8Array,
  mime: string,
): Promise<ToolResult<MediaAsset>> {
  const kind = mediaKindOfMime(mime);
  const asset: MediaAsset = { id: createId('media'), mime, bytes, width: 0, height: 0, kind };
  if (kind !== 'image') {
    // 导入侧不探测媒体尺寸：元素自带 `a:ext`（画布框体），探测只会让 jsdom / 无元数据容器卡 5 秒
    return { ok: true, value: asset };
  }
  const size = await measureImageSize(asset);
  if (!size) return { ok: false, error: 'IMAGE_DECODE_FAILED' };
  asset.width = size.width;
  asset.height = size.height;
  return { ok: true, value: asset };
}

/**
 * 单张图解码的硬超时（ms）。
 *
 * `onload` / `onerror` 并不保证成对出现：jsdom 对 `blob:` URL 两个事件都不触发，某些 WebView 遇到
 * 不支持的编码（HEIC、损坏的 PNG）也会静默挂住。没有这个兜底时，一次导入会**永久 await**，
 * 表现为"打开含图片的 pptx 卡死"——`baseline:roundtrip` 的 `slide/image-1px` 样例就是被这个卡死的
 * （表现为整份基线测试 120s 超时，而不是报错）。
 */
const DECODE_TIMEOUT_MS = 5_000;

/**
 * Read an image's intrinsic size; returns null on failure (e.g. WMF/EMF the browser can't decode).
 *
 * Import runs in a Worker (`pptx/import.worker.ts`), where there is no `HTMLImageElement`; without the
 * `createImageBitmap` fallback every picture would fail to measure and be degraded to a placeholder
 * box. `createImageBitmap` decodes the Blob off the main thread with the same timeout guarantee.
 */
export async function measureImageSize(
  asset: MediaAsset,
): Promise<{ width: number; height: number } | null> {
  if (typeof Image === 'undefined') return await measureImageSizeInWorker(asset);
  const url = getMediaUrl(asset);
  if (!url) return null;
  return await new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => finish(null), DECODE_TIMEOUT_MS);
    const finish = (size: { width: number; height: number } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(size);
    };
    const image = new Image();
    image.onload = () => finish({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => finish(null);
    image.src = url;
  });
}

/** Worker fallback for `measureImageSize`: decode the bytes directly, no DOM image element needed */
async function measureImageSizeInWorker(
  asset: MediaAsset,
): Promise<{ width: number; height: number } | null> {
  const bytes = asset.bytes;
  if (typeof createImageBitmap !== 'function' || !bytes) return null;
  return await new Promise((resolve) => {
    let settled = false;
    const finish = (size: { width: number; height: number } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(size);
    };
    const timer = setTimeout(() => finish(null), DECODE_TIMEOUT_MS);
    let decoding: Promise<ImageBitmap>;
    try {
      decoding = createImageBitmap(new Blob([bytes], { type: asset.mime }));
    } catch {
      finish(null);
      return;
    }
    void decoding.then(
      (bitmap) => {
        const size = { width: bitmap.width, height: bitmap.height };
        bitmap.close();
        finish(size);
      },
      () => finish(null),
    );
  });
}

/**
 * 读视频的显示尺寸（`videoWidth` / `videoHeight`）。
 *
 * 与 `measureImageSize` 共用超时口径：`loadedmetadata` 在部分 WebView 上对不支持的容器不触发，
 * 没有兜底会让"插入视频"永久等待。
 */
export async function measureVideoSize(
  asset: MediaAsset,
): Promise<{ width: number; height: number } | null> {
  if (typeof document === 'undefined') return null;
  const url = getMediaUrl(asset);
  if (!url) return null;
  return await new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => finish(null), DECODE_TIMEOUT_MS);
    const finish = (size: { width: number; height: number } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(size);
    };
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.onloadedmetadata = () =>
      finish(video.videoWidth > 0 ? { width: video.videoWidth, height: video.videoHeight } : null);
    video.onerror = () => finish(null);
    video.src = url;
  });
}

/** Get (and cache) a media objectURL; re-creates it when the asset's bytes were replaced */
export function getMediaUrl(asset: MediaAsset): string | undefined {
  if (!asset.bytes) return asset.url;
  const cached = urlCache.get(asset.id);
  if (cached && cached.bytes === asset.bytes) return cached.url;
  if (cached) URL.revokeObjectURL(cached.url);
  const blob = new Blob([asset.bytes], { type: asset.mime });
  const url = URL.createObjectURL(blob);
  urlCache.set(asset.id, { url, bytes: asset.bytes });
  return url;
}

/** Revoke every objectURL created so far (called when the tool unmounts) */
export function revokeAllMediaUrls(): void {
  for (const cached of urlCache.values()) URL.revokeObjectURL(cached.url);
  urlCache.clear();
}

import { getMediaUrl } from '../model/media';
import type { MediaAsset } from '../model/types';

/**
 * Image decode cache: each mediaId is decoded once, and callbacks trigger a redraw when decoding finishes.
 * When rendering element → node, an undecoded image shows an empty placeholder and is swapped via patchImage on load.
 *
 * 条目按**字节引用**判定新鲜度：图片压缩（M2-2）就地替换 `MediaAsset.bytes` 时保留 mediaId，
 * 只按 id 命中会一直画旧图。
 */

type AssetBytes = Uint8Array | undefined;

interface DecodedImage {
  image: HTMLImageElement;
  bytes: AssetBytes;
}

const images = new Map<string, DecodedImage>();
const failed = new Map<string, AssetBytes>();

export function getCachedImage(asset: MediaAsset): HTMLImageElement | undefined {
  const cached = images.get(asset.id);
  if (cached && cached.bytes === asset.bytes) return cached.image;
  if (cached) images.delete(asset.id);
  if (failed.has(asset.id) && failed.get(asset.id) === asset.bytes) return undefined;
  const url = getMediaUrl(asset);
  if (!url) return undefined;
  const image = new Image();
  image.onload = () => {
    images.set(asset.id, { image, bytes: asset.bytes });
  };
  image.onerror = () => {
    failed.set(asset.id, asset.bytes);
  };
  image.src = url;
  if (image.complete && image.naturalWidth > 0) {
    images.set(asset.id, { image, bytes: asset.bytes });
    return image;
  }
  return undefined;
}

/** For Konva.Image: return the decoded image and register a decode-complete callback */
export function acquireImage(asset: MediaAsset, onReady: () => void): HTMLImageElement | undefined {
  const cached = getCachedImage(asset);
  if (cached) return cached;
  const url = getMediaUrl(asset);
  if (!url) return undefined;
  const image = new Image();
  image.onload = () => {
    images.set(asset.id, { image, bytes: asset.bytes });
    onReady();
  };
  image.onerror = () => {
    failed.set(asset.id, asset.bytes);
    onReady();
  };
  image.src = url;
  return undefined;
}

/** 外部已解码的图片（不带字节信息，后续调用按未命中处理并重新解码） */
export function markReady(assetId: string, image: HTMLImageElement): void {
  images.set(assetId, { image, bytes: undefined });
}

export function clearImageCache(): void {
  images.clear();
  failed.clear();
}

import type { ToolResult } from '@/core/types';
import type { CompressionPlan } from '../model/imageCompress';
import { getMediaUrl } from '../model/media';
import type { MediaAsset } from '../model/types';

/**
 * M2-2：图片压缩的浏览器侧实现（canvas 重编码）。
 *
 * 参数计算在 `model/imageCompress.ts`，这里只负责「解码 → 缩放绘制 → 编码」。
 * 结果沿用**原 mediaId**：同一素材被多张图片引用时一起更新（与 PowerPoint 一致），
 * 且历史快照持有旧字节引用，撤销后能恢复原图。
 */

/** 与 `model/media.ts` 的 `measureImageSize` 同口径：解码事件不保证成对出现，必须兜底 */
const DECODE_TIMEOUT_MS = 5_000;

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (image: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(image);
    };
    const timer = setTimeout(() => finish(null), DECODE_TIMEOUT_MS);
    const image = new Image();
    image.onload = () => finish(image);
    image.onerror = () => finish(null);
    image.src = url;
  });
}

function encode(
  canvas: HTMLCanvasElement,
  mime: string,
  quality: number | undefined,
): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), mime, quality));
}

export async function compressImageAsset(
  asset: MediaAsset,
  plan: CompressionPlan,
): Promise<ToolResult<MediaAsset>> {
  if (typeof document === 'undefined') return { ok: false, error: 'CANVAS_UNAVAILABLE' };
  const url = getMediaUrl(asset);
  if (!url) return { ok: false, error: 'IMAGE_DECODE_FAILED' };

  const image = await loadImage(url);
  if (!image) return { ok: false, error: 'IMAGE_DECODE_FAILED' };

  const canvas = document.createElement('canvas');
  canvas.width = plan.width;
  canvas.height = plan.height;
  const context = canvas.getContext('2d');
  if (!context) return { ok: false, error: 'CANVAS_UNAVAILABLE' };

  // JPEG 没有透明通道：不铺底会把透明区域编码成黑色
  if (plan.mime === 'image/jpeg') {
    context.fillStyle = '#FFFFFF';
    context.fillRect(0, 0, plan.width, plan.height);
  }
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, plan.width, plan.height);

  const blob = await encode(canvas, plan.mime, plan.quality);
  if (!blob) return { ok: false, error: 'IMAGE_ENCODE_FAILED' };

  const bytes = new Uint8Array(await blob.arrayBuffer());
  // 浏览器不支持目标编码时会静默回退 PNG，按真实类型写，避免扩展名与内容不一致
  const mime = blob.type || plan.mime;
  return { ok: true, value: { id: asset.id, mime, bytes, width: plan.width, height: plan.height } };
}

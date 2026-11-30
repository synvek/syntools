import type { MediaAsset } from './types';

/**
 * M2-2：图片压缩。
 *
 * 口径与 PowerPoint 的「压缩图片」一致：目标像素 = 图片在页面上的**显示尺寸**（pt）× 目标 PPI，
 * 只缩不放（显示尺寸已经小于原图分辨率时保持原样，放大只会让文件更大）。
 *
 * 这里只算参数；真正的重编码依赖 canvas，放在 `io/imageCompress.ts`。jsdom 没有 canvas，
 * 把参数逻辑单独抽出来才能测清楚「什么时候值得压缩」。
 */

/** 目标输出分辨率（PPI），与 PowerPoint 的「屏幕 / 打印 / 高保真」三档对齐 */
export const COMPRESS_DPI_OPTIONS = [96, 150, 220] as const;
export type CompressDpi = (typeof COMPRESS_DPI_OPTIONS)[number];

/** CSS 与 DrawingML 都把 1pt 定义为 1/72 英寸 */
const POINTS_PER_INCH = 72;

/**
 * 可重编码的位图格式。
 *
 * SVG 是矢量（重编码只会丢清晰度）、GIF 可能带动画（canvas 只留首帧）、
 * TIFF / WMF / EMF 浏览器根本不能编码，一律不参与压缩。
 */
const COMPRESSIBLE_MIMES = new Set(['image/png', 'image/jpeg', 'image/bmp', 'image/webp']);

/** BMP 只能解码不能编码，统一转成 PNG */
const ENCODE_MIME: Record<string, string> = {
  'image/bmp': 'image/png',
};

/** 像素缩减阈值：少于 2% 视为无收益，避免为了几个像素白重编码一次 */
const MIN_PIXEL_GAIN = 0.98;

/** 有损格式的默认质量；PNG 是无损的，传了也会被忽略 */
const LOSSY_QUALITY = 0.85;

export interface CompressionPlan {
  /** 目标像素尺寸（等比缩放到显示尺寸内，不放大） */
  width: number;
  height: number;
  /** 重编码后的 MIME（BMP → PNG，其余保持原格式） */
  mime: string;
  /** 有损格式的编码质量 */
  quality?: number;
  pixels: number;
  /**
   * 重编码是否真的能减小体积。
   *
   * 只看像素数：PNG 同尺寸重编码几乎不会更小，JPEG 的收益又取决于内容，
   * 无法在编码前预测，所以「没有缩小像素」一律按无收益处理，不假装能压。
   */
  worthwhile: boolean;
}

export function isCompressibleMime(mime: string): boolean {
  return COMPRESSIBLE_MIMES.has(mime);
}

function encodeMimeOf(mime: string): string {
  return ENCODE_MIME[mime] ?? mime;
}

/**
 * 计算一次压缩的目标参数；返回 null = 这张图不支持压缩（矢量 / 动画 / 特殊格式 / 尺寸异常）。
 *
 * `frame` 是元素在页面上的显示尺寸，单位与文档坐标一致（pt）。
 */
export function planImageCompression(
  asset: Pick<MediaAsset, 'mime' | 'width' | 'height'>,
  frame: { width: number; height: number },
  dpi: number,
): CompressionPlan | null {
  if (!isCompressibleMime(asset.mime)) return null;
  const sourceWidth = Math.round(asset.width);
  const sourceHeight = Math.round(asset.height);
  if (!(sourceWidth > 0) || !(sourceHeight > 0)) return null;
  if (!(frame.width > 0) || !(frame.height > 0)) return null;
  if (!(dpi > 0)) return null;

  const maxWidth = (frame.width * dpi) / POINTS_PER_INCH;
  const maxHeight = (frame.height * dpi) / POINTS_PER_INCH;
  const scale = Math.min(1, maxWidth / sourceWidth, maxHeight / sourceHeight);
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const pixels = width * height;
  const mime = encodeMimeOf(asset.mime);

  return {
    width,
    height,
    mime,
    quality: mime === 'image/jpeg' ? LOSSY_QUALITY : undefined,
    pixels,
    worthwhile: pixels < sourceWidth * sourceHeight * MIN_PIXEL_GAIN,
  };
}

/** 人类可读的体积，单位与文案无关（B / KB / MB） */
export function formatBytes(bytes: number): string {
  if (!(bytes > 0)) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

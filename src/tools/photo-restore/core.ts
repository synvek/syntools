/**
 * Pure geometry, colour, mask and model-post-processing helpers for the photo-restore
 * tool. No DOM, Worker or ORT APIs live here so every stage can be unit tested in jsdom.
 */

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export type PhotoOp = 'inpaint' | 'upscale' | 'deblur';

export type PhotoErrorCode =
  | 'INVALID_FILE'
  | 'FILE_TOO_LARGE'
  | 'IMAGE_TOO_LARGE'
  | 'DECODE_FAILED'
  | 'OUTPUT_TOO_LARGE'
  | 'NO_MASK'
  | 'MODEL_UNAVAILABLE'
  | 'MODEL_DOWNLOAD_FAILED'
  | 'ENGINE_INIT_FAILED'
  | 'INFERENCE_FAILED'
  | 'OUT_OF_MEMORY'
  | 'CANCELLED'
  | 'ENCODE_FAILED'
  | 'WORKER_UNAVAILABLE';

export class PhotoError extends Error {
  readonly code: PhotoErrorCode;

  constructor(code: PhotoErrorCode) {
    super(code);
    this.name = 'PhotoError';
    this.code = code;
  }
}

export const PHOTO_MAX_FILE_BYTES = 50 * 1024 * 1024;
/** Working copy long side; larger scans are downscaled once at import. */
export const PHOTO_MAX_INPUT_SIDE = 2048;
/** Hard reject before decoding obviously oversized images (decompression-bomb guard). */
export const PHOTO_MAX_SOURCE_PIXELS = 80_000_000;
export const PHOTO_MAX_SOURCE_SIDE = 16_000;
/** Output canvas budget shared across engines (Safari's canvas area limit is 16 MP). */
export const PHOTO_MAX_OUTPUT_PIXELS = 16_000_000;
export const PHOTO_SUPPORTED_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export function isSupportedPhotoMime(mime: string): boolean {
  return (PHOTO_SUPPORTED_MIMES as readonly string[]).includes(mime.toLowerCase());
}

export function classifyEngineFailure(error: unknown): PhotoErrorCode {
  if (error instanceof PhotoError) return error.code;
  const message = String((error as { message?: string } | null)?.message ?? error);
  if (/out of memory|oom|allocation failed|failed to allocate|too large/i.test(message)) {
    return 'OUT_OF_MEMORY';
  }
  return 'INFERENCE_FAILED';
}

// ---------------------------------------------------------------------------
// Image dimensions / sizing
// ---------------------------------------------------------------------------

export function fitWorkingSize(
  width: number,
  height: number,
  maxSide = PHOTO_MAX_INPUT_SIDE,
): { width: number; height: number; downscaled: boolean } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const scale = Math.min(1, maxSide / Math.max(w, h));
  if (scale >= 1) return { width: w, height: h, downscaled: false };
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
    downscaled: true,
  };
}

export function validateSourceDimensions(width: number, height: number): void {
  if (width <= 0 || height <= 0) throw new PhotoError('INVALID_FILE');
  if (
    width > PHOTO_MAX_SOURCE_SIDE ||
    height > PHOTO_MAX_SOURCE_SIDE ||
    width * height > PHOTO_MAX_SOURCE_PIXELS
  ) {
    throw new PhotoError('IMAGE_TOO_LARGE');
  }
}

export function computeOutputSize(
  width: number,
  height: number,
  scale: number,
): { width: number; height: number } {
  const out = { width: Math.round(width * scale), height: Math.round(height * scale) };
  if (out.width <= 0 || out.height <= 0 || out.width * out.height > PHOTO_MAX_OUTPUT_PIXELS) {
    throw new PhotoError('OUTPUT_TOO_LARGE');
  }
  return out;
}

/** Reads dimensions from JPEG/PNG/WebP headers without decoding pixels. */
export function readImageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 12) return null;
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes.length >= 24
  ) {
    const width = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19];
    const height = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23];
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let pos = 2;
    while (pos + 4 <= bytes.length) {
      if (bytes[pos] !== 0xff) {
        pos += 1;
        continue;
      }
      let marker = bytes[pos + 1];
      while (marker === 0xff && pos + 2 < bytes.length) {
        pos += 1;
        marker = bytes[pos + 1];
      }
      pos += 2;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (marker === 0xd9 || marker === 0xda) break;
      if (pos + 2 > bytes.length) break;
      const length = (bytes[pos] << 8) | bytes[pos + 1];
      if (length < 2) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && pos + 7 <= bytes.length) {
        const height = (bytes[pos + 3] << 8) | bytes[pos + 4];
        const width = (bytes[pos + 5] << 8) | bytes[pos + 6];
        return width > 0 && height > 0 ? { width, height } : null;
      }
      pos += length;
    }
    return null;
  }
  const ascii = (start: number, length: number) =>
    String.fromCharCode(...bytes.subarray(start, start + length));
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const chunk = ascii(12, 4);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height };
    }
    if (
      chunk === 'VP8 ' &&
      bytes.length >= 30 &&
      bytes[23] === 0x9d &&
      bytes[24] === 0x01 &&
      bytes[25] === 0x2a
    ) {
      const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
      const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
      const bits = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
      const width = 1 + (bits & 0x3fff);
      const height = 1 + ((bits >> 14) & 0x3fff);
      return { width, height };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Resampling
// ---------------------------------------------------------------------------

export type ResampleMode = 'bilinear' | 'nearest';

export function resizeRgba(
  image: RgbaImage,
  width: number,
  height: number,
  mode: ResampleMode = 'bilinear',
): RgbaImage {
  const dstW = Math.max(1, Math.round(width));
  const dstH = Math.max(1, Math.round(height));
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const src = image.data;
  const srcW = image.width;
  const srcH = image.height;
  if (mode === 'nearest') {
    for (let y = 0; y < dstH; y += 1) {
      const sy = Math.min(srcH - 1, Math.floor(((y + 0.5) * srcH) / dstH));
      for (let x = 0; x < dstW; x += 1) {
        const sx = Math.min(srcW - 1, Math.floor(((x + 0.5) * srcW) / dstW));
        const si = (sy * srcW + sx) * 4;
        const di = (y * dstW + x) * 4;
        out[di] = src[si];
        out[di + 1] = src[si + 1];
        out[di + 2] = src[si + 2];
        out[di + 3] = src[si + 3];
      }
    }
    return { width: dstW, height: dstH, data: out };
  }
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  for (let y = 0; y < dstH; y += 1) {
    const fy = Math.max(0, (y + 0.5) * scaleY - 0.5);
    const y0 = Math.floor(fy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < dstW; x += 1) {
      const fx = Math.max(0, (x + 0.5) * scaleX - 0.5);
      const x0 = Math.floor(fx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const wx = fx - x0;
      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;
      const di = (y * dstW + x) * 4;
      for (let c = 0; c < 4; c += 1) {
        const top = src[i00 + c] + (src[i10 + c] - src[i00 + c]) * wx;
        const bottom = src[i01 + c] + (src[i11 + c] - src[i01 + c]) * wx;
        out[di + c] = top + (bottom - top) * wy;
      }
    }
  }
  return { width: dstW, height: dstH, data: out };
}

export function cropRgba(
  image: RgbaImage,
  x: number,
  y: number,
  width: number,
  height: number,
): RgbaImage {
  const sx = Math.max(0, Math.min(image.width, Math.round(x)));
  const sy = Math.max(0, Math.min(image.height, Math.round(y)));
  const w = Math.max(1, Math.min(image.width - sx, Math.round(width)));
  const h = Math.max(1, Math.min(image.height - sy, Math.round(height)));
  const data = new Uint8ClampedArray(w * h * 4);
  for (let row = 0; row < h; row += 1) {
    const from = ((sy + row) * image.width + sx) * 4;
    data.set(image.data.subarray(from, from + w * 4), row * w * 4);
  }
  return { width: w, height: h, data };
}

export function resizeScalarBilinear(
  src: ArrayLike<number>,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Float32Array {
  const out = new Float32Array(dstW * dstH);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  for (let y = 0; y < dstH; y += 1) {
    const fy = Math.max(0, (y + 0.5) * scaleY - 0.5);
    const y0 = Math.floor(fy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < dstW; x += 1) {
      const fx = Math.max(0, (x + 0.5) * scaleX - 0.5);
      const x0 = Math.floor(fx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const wx = fx - x0;
      const top = src[y0 * srcW + x0] * (1 - wx) + src[y0 * srcW + x1] * wx;
      const bottom = src[y1 * srcW + x0] * (1 - wx) + src[y1 * srcW + x1] * wx;
      out[y * dstW + x] = top * (1 - wy) + bottom * wy;
    }
  }
  return out;
}

export function resampleChannelBilinear(
  src: Uint8ClampedArray | Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  stride = 4,
  offset = 3,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(dstW * dstH);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  for (let y = 0; y < dstH; y += 1) {
    const fy = Math.max(0, (y + 0.5) * scaleY - 0.5);
    const y0 = Math.floor(fy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < dstW; x += 1) {
      const fx = Math.max(0, (x + 0.5) * scaleX - 0.5);
      const x0 = Math.floor(fx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const wx = fx - x0;
      const top =
        src[(y0 * srcW + x0) * stride + offset] * (1 - wx) +
        src[(y0 * srcW + x1) * stride + offset] * wx;
      const bottom =
        src[(y1 * srcW + x0) * stride + offset] * (1 - wx) +
        src[(y1 * srcW + x1) * stride + offset] * wx;
      out[y * dstW + x] = top * (1 - wy) + bottom * wy;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Auto colour cast / levels correction
// ---------------------------------------------------------------------------

export interface AutoColorResult {
  image: RgbaImage;
  changed: boolean;
}

/**
 * Per-channel percentile stretch (0.5%-99.5%), which both restores faded contrast and
 * neutralises a global colour cast. Blended with the original by `strength` (0..1).
 */
export function autoColorCorrect(image: RgbaImage, strength = 1): AutoColorResult {
  const amount = Math.max(0, Math.min(1, strength));
  const { data, width, height } = image;
  if (amount === 0) return { image: cloneImage(image), changed: false };
  const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    hist[0][data[i]] += 1;
    hist[1][data[i + 1]] += 1;
    hist[2][data[i + 2]] += 1;
    count += 1;
  }
  if (count === 0) return { image: cloneImage(image), changed: false };
  const lut: Uint8ClampedArray[] = [];
  let changed = false;
  for (let c = 0; c < 3; c += 1) {
    const lowTarget = Math.floor(count * 0.005);
    const highTarget = Math.floor(count * 0.995);
    let lo = 0;
    let hi = 255;
    let acc = 0;
    for (let v = 0; v < 256; v += 1) {
      acc += hist[c][v];
      if (acc > lowTarget) {
        lo = v;
        break;
      }
    }
    acc = 0;
    for (let v = 255; v >= 0; v -= 1) {
      acc += hist[c][v];
      if (acc > count - highTarget) {
        hi = v;
        break;
      }
    }
    const range = hi - lo;
    const table = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v += 1) {
      if (range < 8) table[v] = v;
      else {
        const stretched = Math.max(0, Math.min(255, Math.round(((v - lo) / range) * 255)));
        table[v] = Math.round(v + (stretched - v) * amount);
      }
      if (table[v] !== v) changed = true;
    }
    lut.push(table);
  }
  if (!changed) return { image: cloneImage(image), changed: false };
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    out[i] = lut[0][data[i]];
    out[i + 1] = lut[1][data[i + 1]];
    out[i + 2] = lut[2][data[i + 2]];
    out[i + 3] = data[i + 3];
  }
  return { image: { width, height, data: out }, changed };
}

// ---------------------------------------------------------------------------
// Masks and inpainting windows
// ---------------------------------------------------------------------------

export function cloneImage(image: RgbaImage): RgbaImage {
  return { width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) };
}

export interface MaskBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  count: number;
}

export function maskBounds(
  mask: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  threshold = 127,
): MaskBounds | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let count = 0;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (mask[row + x] > threshold) {
        count += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (count === 0) return null;
  return { minX, minY, maxX, maxY, count };
}

/** Nearest-neighbour resample of a binary mask (0/255) to another resolution. */
export function scaleBinaryMask(
  mask: Uint8Array | Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(dstW * dstH);
  for (let y = 0; y < dstH; y += 1) {
    const sy = Math.min(srcH - 1, Math.floor(((y + 0.5) * srcH) / dstH));
    for (let x = 0; x < dstW; x += 1) {
      const sx = Math.min(srcW - 1, Math.floor(((x + 0.5) * srcW) / dstW));
      out[y * dstW + x] = mask[sy * srcW + sx] > 127 ? 255 : 0;
    }
  }
  return out;
}

/** Box (separable) dilation by `radius` pixels; keeps 0/255 values. */
export function dilateMask(
  mask: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): Uint8ClampedArray {
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return new Uint8ClampedArray(Array.from(mask, (v) => (v > 127 ? 255 : 0)));
  const temp = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      let on = false;
      const from = Math.max(0, x - r);
      const to = Math.min(width - 1, x + r);
      for (let xx = from; xx <= to; xx += 1) {
        if (mask[row + xx] > 127) {
          on = true;
          break;
        }
      }
      temp[row + x] = on ? 255 : 0;
    }
  }
  const out = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let on = false;
      const from = Math.max(0, y - r);
      const to = Math.min(height - 1, y + r);
      for (let yy = from; yy <= to; yy += 1) {
        if (temp[yy * width + x] > 127) {
          on = true;
          break;
        }
      }
      out[y * width + x] = on ? 255 : 0;
    }
  }
  return out;
}

/** Sliding-window box blur of a 0/255 mask, returning alpha in 0..1. */
export function boxBlurMask(
  mask: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): Float32Array {
  const r = Math.max(0, Math.round(radius));
  const horizontal = new Float32Array(width * height);
  const out = new Float32Array(width * height);
  const window = r * 2 + 1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    for (let x = -r; x <= r; x += 1) {
      if (x >= 0 && x < width) sum += mask[row + x] > 127 ? 1 : 0;
    }
    for (let x = 0; x < width; x += 1) {
      horizontal[row + x] = sum / window;
      const leaving = x - r;
      const entering = x + r + 1;
      if (leaving >= 0 && leaving < width) sum -= mask[row + leaving] > 127 ? 1 : 0;
      if (entering >= 0 && entering < width) sum += mask[row + entering] > 127 ? 1 : 0;
    }
  }
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let y = -r; y <= r; y += 1) {
      if (y >= 0 && y < height) sum += horizontal[y * width + x];
    }
    for (let y = 0; y < height; y += 1) {
      out[y * width + x] = sum / window;
      const leaving = y - r;
      const entering = y + r + 1;
      if (leaving >= 0 && leaving < height) sum -= horizontal[leaving * width + x];
      if (entering >= 0 && entering < height) sum += horizontal[entering * width + x];
    }
  }
  return out;
}

/**
 * Composite alpha: solid inside the original mask, solid through a small dilation margin,
 * then a feathered falloff. This guarantees every painted pixel is replaced while hiding
 * the model boundary.
 */
export function buildCompositeAlpha(
  mask: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  margin: number,
  feather = 2,
): Float32Array {
  const dilated = dilateMask(mask, width, height, margin);
  const blurred = boxBlurMask(dilated, width, height, feather);
  const alpha = new Float32Array(width * height);
  for (let i = 0; i < alpha.length; i += 1) {
    const painted = mask[i] > 127 ? 1 : 0;
    alpha[i] = Math.max(painted, Math.min(1, blurred[i]));
  }
  return alpha;
}

export interface InpaintWindow {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Model input is always 512x512; the crop is resized to fit it. */
  modelSize: 512;
}

export function computeInpaintWindow(
  imageWidth: number,
  imageHeight: number,
  bounds: MaskBounds,
  minSize = 512,
  padFactor = 1.6,
): InpaintWindow {
  const boxW = bounds.maxX - bounds.minX + 1;
  const boxH = bounds.maxY - bounds.minY + 1;
  const desired = Math.max(minSize, Math.ceil(Math.max(boxW, boxH) * padFactor));
  const width = Math.min(imageWidth, desired);
  const height = Math.min(imageHeight, desired);
  const centerX = (bounds.minX + bounds.maxX + 1) / 2;
  const centerY = (bounds.minY + bounds.maxY + 1) / 2;
  const x = Math.max(0, Math.min(imageWidth - width, Math.round(centerX - width / 2)));
  const y = Math.max(0, Math.min(imageHeight - height, Math.round(centerY - height / 2)));
  return { x, y, width, height, modelSize: 512 };
}

/** Blend a model window result back into the base image through the composite alpha. */
export function compositeInpaint(
  base: RgbaImage,
  window: InpaintWindow,
  patch: RgbaImage,
  alpha: Float32Array,
): RgbaImage {
  if (patch.width !== window.width || patch.height !== window.height) {
    throw new Error('patch size must match the inpaint window');
  }
  const out = cloneImage(base);
  for (let y = 0; y < window.height; y += 1) {
    const gy = window.y + y;
    if (gy < 0 || gy >= base.height) continue;
    for (let x = 0; x < window.width; x += 1) {
      const gx = window.x + x;
      if (gx < 0 || gx >= base.width) continue;
      const wi = y * window.width + x;
      const a = alpha[wi];
      if (a <= 0) continue;
      const gi = (gy * base.width + gx) * 4;
      const pi = wi * 4;
      out.data[gi] = base.data[gi] + (patch.data[pi] - base.data[gi]) * a;
      out.data[gi + 1] = base.data[gi + 1] + (patch.data[pi + 1] - base.data[gi + 1]) * a;
      out.data[gi + 2] = base.data[gi + 2] + (patch.data[pi + 2] - base.data[gi + 2]) * a;
      out.data[gi + 3] = base.data[gi + 3] + (patch.data[pi + 3] - base.data[gi + 3]) * a;
    }
  }
  return out;
}

/**
 * "Auto" inpaint model choice: long/thick masks or large painted areas go to LaMa,
 * small specks and thin scratches to the fast CPU-friendly MI-GAN.
 */
export function chooseInpaintModel(
  bounds: MaskBounds,
  imageWidth: number,
  imageHeight: number,
): 'migan' | 'lama' {
  const boxW = bounds.maxX - bounds.minX + 1;
  const boxH = bounds.maxY - bounds.minY + 1;
  const maxSide = Math.max(boxW, boxH);
  const areaRatio = bounds.count / (imageWidth * imageHeight);
  return maxSide >= 192 || areaRatio >= 0.015 ? 'lama' : 'migan';
}

// ---------------------------------------------------------------------------
// Swin2SR tiling
// ---------------------------------------------------------------------------

export const SWIN_TILE_SIZE = 192;
export const SWIN_TILE_OVERLAP = 16;

export interface AxisTile {
  start: number;
  end: number;
  coreStart: number;
  coreEnd: number;
}

export interface SwinTile {
  x: number;
  y: number;
  width: number;
  height: number;
  coreX: number;
  coreY: number;
  coreWidth: number;
  coreHeight: number;
}

export function planAxisTiles(length: number, tileSize: number, overlap: number): AxisTile[] {
  const len = Math.max(1, Math.round(length));
  const tile = Math.max(1, Math.round(tileSize));
  const ov = Math.max(0, Math.min(tile - 1, Math.round(overlap)));
  if (len <= tile) return [{ start: 0, end: len, coreStart: 0, coreEnd: len }];
  const starts: number[] = [0];
  for (;;) {
    const last = starts[starts.length - 1];
    if (last + tile >= len) break;
    const next = last + tile - ov;
    if (next + tile >= len) {
      const finalStart = len - tile;
      if (finalStart !== last) starts.push(finalStart);
      break;
    }
    starts.push(next);
  }
  const tiles: AxisTile[] = starts.map((start) => ({
    start,
    end: Math.min(len, start + tile),
    coreStart: 0,
    coreEnd: len,
  }));
  for (let i = 0; i < tiles.length - 1; i += 1) {
    const boundary = Math.round((tiles[i].end + tiles[i + 1].start) / 2);
    tiles[i].coreEnd = boundary;
    tiles[i + 1].coreStart = boundary;
  }
  return tiles;
}

export function planSwinTiles(
  width: number,
  height: number,
  tileSize = SWIN_TILE_SIZE,
  overlap = SWIN_TILE_OVERLAP,
): SwinTile[] {
  const xs = planAxisTiles(width, tileSize, overlap);
  const ys = planAxisTiles(height, tileSize, overlap);
  const tiles: SwinTile[] = [];
  for (const ty of ys) {
    for (const tx of xs) {
      tiles.push({
        x: tx.start,
        y: ty.start,
        width: tx.end - tx.start,
        height: ty.end - ty.start,
        coreX: tx.coreStart,
        coreY: ty.coreStart,
        coreWidth: tx.coreEnd - tx.coreStart,
        coreHeight: ty.coreEnd - ty.coreStart,
      });
    }
  }
  return tiles;
}

export function padToMultiple(value: number, multiple: number): number {
  return Math.ceil(value / multiple) * multiple;
}

// ---------------------------------------------------------------------------
// NAFNet deblurring tiling
// ---------------------------------------------------------------------------

/**
 * NAFNet's internal edge-pad nodes fail when either side is below ~376 px, so tiles
 * shorter than that are edge-padded up to 384 (itself a multiple of 32).
 */
export const DEBLUR_TILE_SIZE = 384;
export const DEBLUR_TILE_OVERLAP = 48;
export const DEBLUR_TILE_MULTIPLE = 32;
export const DEBLUR_MIN_TILE = 384;

export function deblurInputSize(width: number, height: number): { width: number; height: number } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  return {
    width: Math.max(DEBLUR_MIN_TILE, padToMultiple(w, DEBLUR_TILE_MULTIPLE)),
    height: Math.max(DEBLUR_MIN_TILE, padToMultiple(h, DEBLUR_TILE_MULTIPLE)),
  };
}

/**
 * Blend an NAFNet restoration with the original pixels by `strength` (0..1). The
 * restored image must have the same dimensions; alpha always comes from the original.
 */
export function blendDeblur(original: RgbaImage, restored: RgbaImage, strength: number): RgbaImage {
  if (
    original.width !== restored.width ||
    original.height !== restored.height ||
    original.data.length !== restored.data.length
  ) {
    throw new Error('restored image must match the original dimensions');
  }
  const amount = Math.max(0, Math.min(1, strength));
  if (amount === 0) return cloneImage(original);
  const out = cloneImage(original);
  const src = original.data;
  const dst = restored.data;
  for (let i = 0; i < out.data.length; i += 4) {
    out.data[i] = src[i] + (dst[i] - src[i]) * amount;
    out.data[i + 1] = src[i + 1] + (dst[i + 1] - src[i + 1]) * amount;
    out.data[i + 2] = src[i + 2] + (dst[i + 2] - src[i + 2]) * amount;
    out.data[i + 3] = src[i + 3];
  }
  return out;
}

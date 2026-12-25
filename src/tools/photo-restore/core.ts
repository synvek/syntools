/**
 * Pure geometry, colour, mask and model-post-processing helpers for the photo-restore
 * tool. No DOM, Worker or ORT APIs live here so every stage can be unit tested in jsdom.
 */

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export type PhotoOp = 'inpaint' | 'colorize' | 'upscale' | 'face' | 'deblur';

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

function clampCoord(value: number, max: number): number {
  return value < 0 ? 0 : value > max ? max : value;
}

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
// Colour: Lab, auto levels, grayscale detection
// ---------------------------------------------------------------------------

const LAB_EPSILON = 216 / 24389;
const LAB_KAPPA = 24389 / 27;
const D65_X = 0.95047;
const D65_Y = 1;
const D65_Z = 1.08883;

function srgbToLinear(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgbByte(value: number): number {
  const c = value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(c * 255)));
}

function labF(t: number): number {
  return t > LAB_EPSILON ? Math.cbrt(t) : (LAB_KAPPA * t + 16) / 116;
}

function labFInv(t: number): number {
  const cube = t * t * t;
  return cube > LAB_EPSILON ? cube : (116 * t - 16) / LAB_KAPPA;
}

/** sRGB bytes -> CIE Lab (D65). */
export function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);
  const x = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / D65_X;
  const y = (0.2126729 * rl + 0.7151522 * gl + 0.072175 * bl) / D65_Y;
  const z = (0.0193339 * rl + 0.119192 * gl + 0.9503041 * bl) / D65_Z;
  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** CIE Lab (D65) -> sRGB bytes, clamped to the display gamut. */
export function labToRgb(L: number, a: number, b: number): [number, number, number] {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const x = D65_X * labFInv(fx);
  const y = D65_Y * labFInv(fy);
  const z = D65_Z * labFInv(fz);
  const r = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const g = -0.969266 * x + 1.8760108 * y + 0.041556 * z;
  const bl = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
  return [linearToSrgbByte(r), linearToSrgbByte(g), linearToSrgbByte(bl)];
}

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

/** True when the picture is (almost) black-and-white, so colorisation can be suggested. */
export function isNearGrayscale(image: RgbaImage): boolean {
  const { data } = image;
  const step = Math.max(1, Math.floor(data.length / 4 / 20000)) * 4;
  let samples = 0;
  let chromaSum = 0;
  for (let i = 0; i < data.length; i += step) {
    if (data[i + 3] === 0) continue;
    const max = Math.max(data[i], data[i + 1], data[i + 2]);
    const min = Math.min(data[i], data[i + 1], data[i + 2]);
    chromaSum += max - min;
    samples += 1;
  }
  return samples > 0 && chromaSum / samples < 8;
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

// ---------------------------------------------------------------------------
// YuNet face detection post-processing
// ---------------------------------------------------------------------------

export interface Point {
  x: number;
  y: number;
}

export interface FaceDetection {
  score: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Five landmarks in the same coordinate space as the box. */
  landmarks: Point[];
}

export interface YunetTensor {
  data: Float32Array;
  dims: readonly number[];
}

export function iou(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): number {
  const ax2 = a.x + a.width;
  const ay2 = a.y + a.height;
  const bx2 = b.x + b.width;
  const by2 = b.y + b.height;
  const ix = Math.max(0, Math.min(ax2, bx2) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(ay2, by2) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
}

export function nmsFaces<
  T extends { x: number; y: number; width: number; height: number; score: number },
>(faces: T[], threshold: number): T[] {
  const sorted = [...faces].sort((a, b) => b.score - a.score);
  const kept: T[] = [];
  for (const face of sorted) {
    if (kept.every((other) => iou(face, other) <= threshold)) kept.push(face);
  }
  return kept;
}

/** Decode YuNet's 12 heads (strides 8/16/32) into boxes and 5 landmarks in 640-space. */
export function decodeYunet(
  outputs: Record<string, YunetTensor>,
  inputWidth: number,
  inputHeight: number,
  confThreshold = 0.6,
  nmsThreshold = 0.3,
): FaceDetection[] {
  const detections: FaceDetection[] = [];
  for (const stride of [8, 16, 32]) {
    const cls = outputs[`cls_${stride}`];
    const obj = outputs[`obj_${stride}`];
    const bbox = outputs[`bbox_${stride}`];
    const kps = outputs[`kps_${stride}`];
    if (!cls || !obj || !bbox || !kps) continue;
    const cols = Math.ceil(inputWidth / stride);
    const rows = Math.ceil(inputHeight / stride);
    const anchors = Math.min(
      cols * rows,
      cls.data.length,
      obj.data.length,
      Math.floor(bbox.data.length / 4),
      Math.floor(kps.data.length / 10),
    );
    for (let i = 0; i < anchors; i += 1) {
      const clsScore = Math.max(0, Math.min(1, cls.data[i]));
      const objScore = Math.max(0, Math.min(1, obj.data[i]));
      const score = Math.sqrt(clsScore * objScore);
      if (score < confThreshold) continue;
      const col = i % cols;
      const row = Math.floor(i / cols);
      const b = i * 4;
      const cx = (col + bbox.data[b]) * stride;
      const cy = (row + bbox.data[b + 1]) * stride;
      const w = Math.exp(bbox.data[b + 2]) * stride;
      const h = Math.exp(bbox.data[b + 3]) * stride;
      if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) continue;
      const landmarks: Point[] = [];
      const k = i * 10;
      for (let n = 0; n < 5; n += 1) {
        landmarks.push({
          x: (col + kps.data[k + n * 2]) * stride,
          y: (row + kps.data[k + n * 2 + 1]) * stride,
        });
      }
      detections.push({
        score,
        x: cx - w / 2,
        y: cy - h / 2,
        width: w,
        height: h,
        landmarks,
      });
    }
  }
  return nmsFaces(detections, nmsThreshold);
}

export function scaleFaceDetection(face: FaceDetection, sx: number, sy: number): FaceDetection {
  return {
    score: face.score,
    x: face.x * sx,
    y: face.y * sy,
    width: face.width * sx,
    height: face.height * sy,
    landmarks: face.landmarks.map((p) => ({ x: p.x * sx, y: p.y * sy })),
  };
}

// ---------------------------------------------------------------------------
// Face alignment / blending (FFHQ 512 template)
// ---------------------------------------------------------------------------

export const FFHQ_SIZE = 512;

/** FFHQ 512 alignment template (left eye, right eye, nose, left mouth, right mouth). */
export const FFHQ_TEMPLATE: readonly Point[] = [
  { x: 192.98138, y: 239.94708 },
  { x: 318.90277, y: 240.1936 },
  { x: 256.63416, y: 314.01935 },
  { x: 201.26117, y: 371.41043 },
  { x: 313.08905, y: 371.15118 },
];

/** 2x3 affine matrix [a, b, c, d, e, f] mapping x' = a*x + b*y + c, y' = d*x + e*y + f. */
export type AffineMatrix = [number, number, number, number, number, number];

/** Least-squares 2D similarity transform mapping `src` landmarks onto `dst`. */
export function solveSimilarity(src: readonly Point[], dst: readonly Point[]): AffineMatrix {
  const n = Math.min(src.length, dst.length);
  if (n < 2) throw new Error('at least two points are required');
  let smx = 0;
  let smy = 0;
  let dmx = 0;
  let dmy = 0;
  for (let i = 0; i < n; i += 1) {
    smx += src[i].x;
    smy += src[i].y;
    dmx += dst[i].x;
    dmy += dst[i].y;
  }
  smx /= n;
  smy /= n;
  dmx /= n;
  dmy /= n;
  let sumSq = 0;
  let A = 0;
  let B = 0;
  for (let i = 0; i < n; i += 1) {
    const X = src[i].x - smx;
    const Y = src[i].y - smy;
    const P = dst[i].x - dmx;
    const Q = dst[i].y - dmy;
    sumSq += X * X + Y * Y;
    A += X * P + Y * Q;
    B += X * Q - Y * P;
  }
  if (sumSq <= 0) throw new Error('degenerate landmarks');
  const a = A / sumSq;
  const b = B / sumSq;
  const c = dmx - (a * smx - b * smy);
  const f = dmy - (b * smx + a * smy);
  return [a, -b, c, b, a, f];
}

export function invertAffine(m: AffineMatrix): AffineMatrix {
  const [a, b, c, d, e, f] = m;
  const det = a * e - b * d;
  if (Math.abs(det) < 1e-12) throw new Error('singular affine matrix');
  const ia = e / det;
  const ib = -b / det;
  const id = -d / det;
  const ie = a / det;
  return [ia, ib, -(ia * c + ib * f), id, ie, -(id * c + ie * f)];
}

export function applyAffine(m: AffineMatrix, point: Point): Point {
  return { x: m[0] * point.x + m[1] * point.y + m[2], y: m[3] * point.x + m[4] * point.y + m[5] };
}

function sampleRgbBilinear(
  data: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  out: Float32Array,
  offset = 0,
  stride = 4,
): void {
  if (x < 0 || y < 0 || x > width - 1 || y > height - 1) {
    out[offset] = 0;
    out[offset + 1] = 0;
    out[offset + 2] = 0;
    return;
  }
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const wx = x - x0;
  const wy = y - y0;
  const i00 = (y0 * width + x0) * stride;
  const i10 = (y0 * width + x1) * stride;
  const i01 = (y1 * width + x0) * stride;
  const i11 = (y1 * width + x1) * stride;
  for (let c = 0; c < 3; c += 1) {
    const top = data[i00 + c] * (1 - wx) + data[i10 + c] * wx;
    const bottom = data[i01 + c] * (1 - wx) + data[i11 + c] * wx;
    out[offset + c] = top * (1 - wy) + bottom * wy;
  }
}

/** Warp the face into an aligned 512x512 RGB buffer using the inverse transform. */
export function warpAlignedFace(
  image: RgbaImage,
  forward: AffineMatrix,
  size = FFHQ_SIZE,
): Uint8Array {
  const inverse = invertAffine(forward);
  const out = new Uint8Array(size * size * 3);
  const rgb = new Float32Array(3);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const sx = inverse[0] * x + inverse[1] * y + inverse[2];
      const sy = inverse[3] * x + inverse[4] * y + inverse[5];
      sampleRgbBilinear(image.data, image.width, image.height, sx, sy, rgb, 0, 4);
      const oi = (y * size + x) * 3;
      out[oi] = Math.round(rgb[0]);
      out[oi + 1] = Math.round(rgb[1]);
      out[oi + 2] = Math.round(rgb[2]);
    }
  }
  return out;
}

const FACE_ELLIPSE = {
  cx: 256,
  cy: 300,
  rx: 178,
  ry: 218,
  inner: 0.82,
} as const;

/** Feathered elliptical alpha in aligned-512 coordinates (0 outside the face oval). */
export function faceBlendAlpha(alignedX: number, alignedY: number): number {
  const nx = (alignedX - FACE_ELLIPSE.cx) / FACE_ELLIPSE.rx;
  const ny = (alignedY - FACE_ELLIPSE.cy) / FACE_ELLIPSE.ry;
  const d = Math.sqrt(nx * nx + ny * ny);
  if (d >= 1) return 0;
  if (d <= FACE_ELLIPSE.inner) return 1;
  const t = (d - FACE_ELLIPSE.inner) / (1 - FACE_ELLIPSE.inner);
  return 1 - t * t * (3 - 2 * t);
}

/**
 * Paste an aligned 512x512 restored face back into the image. Only pixels inside the
 * feathered face oval are changed; `strength` blends against the untouched original.
 */
export function blendRestoredFace(
  image: RgbaImage,
  restoredAlignedRgb: Uint8Array,
  forward: AffineMatrix,
  strength: number,
): RgbaImage {
  const amount = Math.max(0, Math.min(1, strength));
  const out = cloneImage(image);
  if (amount === 0) return out;
  const inverse = invertAffine(forward);
  const corners = [
    applyAffine(inverse, { x: 0, y: 0 }),
    applyAffine(inverse, { x: FFHQ_SIZE, y: 0 }),
    applyAffine(inverse, { x: 0, y: FFHQ_SIZE }),
    applyAffine(inverse, { x: FFHQ_SIZE, y: FFHQ_SIZE }),
  ];
  const minX = Math.max(0, Math.floor(Math.min(...corners.map((c) => c.x))));
  const maxX = Math.min(image.width - 1, Math.ceil(Math.max(...corners.map((c) => c.x))));
  const minY = Math.max(0, Math.floor(Math.min(...corners.map((c) => c.y))));
  const maxY = Math.min(image.height - 1, Math.ceil(Math.max(...corners.map((c) => c.y))));
  const rgb = new Float32Array(3);
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const ax = forward[0] * x + forward[1] * y + forward[2];
      const ay = forward[3] * x + forward[4] * y + forward[5];
      if (ax < 0 || ay < 0 || ax > FFHQ_SIZE - 1 || ay > FFHQ_SIZE - 1) continue;
      const oval = faceBlendAlpha(ax, ay);
      if (oval <= 0) continue;
      sampleAlignedRgb(restoredAlignedRgb, ax, ay, rgb);
      const alpha = oval * amount;
      const gi = (y * image.width + x) * 4;
      out.data[gi] = image.data[gi] + (rgb[0] - image.data[gi]) * alpha;
      out.data[gi + 1] = image.data[gi + 1] + (rgb[1] - image.data[gi + 1]) * alpha;
      out.data[gi + 2] = image.data[gi + 2] + (rgb[2] - image.data[gi + 2]) * alpha;
    }
  }
  return out;
}

function sampleAlignedRgb(source: Uint8Array, x: number, y: number, out: Float32Array): void {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(FFHQ_SIZE - 1, x0 + 1);
  const y1 = Math.min(FFHQ_SIZE - 1, y0 + 1);
  const wx = x - x0;
  const wy = y - y0;
  const i00 = (y0 * FFHQ_SIZE + x0) * 3;
  const i10 = (y0 * FFHQ_SIZE + x1) * 3;
  const i01 = (y1 * FFHQ_SIZE + x0) * 3;
  const i11 = (y1 * FFHQ_SIZE + x1) * 3;
  for (let c = 0; c < 3; c += 1) {
    const top = source[i00 + c] * (1 - wx) + source[i10 + c] * wx;
    const bottom = source[i01 + c] * (1 - wx) + source[i11 + c] * wx;
    out[c] = top * (1 - wy) + bottom * wy;
  }
}

// ---------------------------------------------------------------------------
// Colorization compositing
// ---------------------------------------------------------------------------

/**
 * Recombine predicted Lab a/b chroma (512-square, interleaved) with the original
 * full-resolution luminance. `strength` 0 returns the original pixels unchanged.
 */
export function colorizeWithChroma(
  image: RgbaImage,
  abData: Float32Array,
  abWidth: number,
  abHeight: number,
  strength: number,
): RgbaImage {
  const amount = Math.max(0, Math.min(1, strength));
  const out = cloneImage(image);
  if (amount === 0) return out;
  const { width, height, data } = image;
  const scaleX = abWidth / width;
  const scaleY = abHeight / height;
  for (let y = 0; y < height; y += 1) {
    const fy = Math.max(0, (y + 0.5) * scaleY - 0.5);
    const y0 = Math.floor(fy);
    const y1 = Math.min(abHeight - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < width; x += 1) {
      const gi = (y * width + x) * 4;
      if (data[gi + 3] === 0) continue;
      const fx = Math.max(0, (x + 0.5) * scaleX - 0.5);
      const x0 = Math.floor(fx);
      const x1 = Math.min(abWidth - 1, x0 + 1);
      const wx = fx - x0;
      const at = y0 * abWidth + x0;
      const ar = y0 * abWidth + x1;
      const al = y1 * abWidth + x0;
      const abr = y1 * abWidth + x1;
      const predA =
        (abData[at * 2] * (1 - wx) + abData[ar * 2] * wx) * (1 - wy) +
        (abData[al * 2] * (1 - wx) + abData[abr * 2] * wx) * wy;
      const predB =
        (abData[at * 2 + 1] * (1 - wx) + abData[ar * 2 + 1] * wx) * (1 - wy) +
        (abData[al * 2 + 1] * (1 - wx) + abData[abr * 2 + 1] * wx) * wy;
      const [L, origA, origB] = rgbToLab(data[gi], data[gi + 1], data[gi + 2]);
      const a = origA + (predA - origA) * amount;
      const b = origB + (predB - origB) * amount;
      const [r, g, bl] = labToRgb(L, a, b);
      out.data[gi] = r;
      out.data[gi + 1] = g;
      out.data[gi + 2] = bl;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

export function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export { clampCoord };

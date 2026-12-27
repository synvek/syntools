import { describe, expect, it } from 'vitest';
import {
  MODEL_CHUNK_BYTES,
  chunkCount,
  chunkPublicPath,
  chunkSizeAt,
} from '@/core/ml/model-assets';
import {
  autoColorCorrect,
  blendDeblur,
  buildCompositeAlpha,
  chooseInpaintModel,
  compositeInpaint,
  computeInpaintWindow,
  computeOutputSize,
  cropRgba,
  DEBLUR_MIN_TILE,
  DEBLUR_TILE_MULTIPLE,
  DEBLUR_TILE_OVERLAP,
  DEBLUR_TILE_SIZE,
  deblurInputSize,
  fitWorkingSize,
  isSupportedPhotoMime,
  maskBounds,
  PHOTO_MAX_OUTPUT_PIXELS,
  PhotoError,
  planAxisTiles,
  planSwinTiles,
  readImageDimensions,
  resizeRgba,
  scaleBinaryMask,
  SWIN_TILE_OVERLAP,
  SWIN_TILE_SIZE,
  validateSourceDimensions,
  type RgbaImage,
} from './core';
import {
  PHOTO_MODEL_IDS,
  PHOTO_MODEL_SPECS,
  PHOTO_OPERATION_MODELS,
  modelBytes,
  type PhotoModelId,
} from './model-config';

function solid(width: number, height: number, r: number, g: number, b: number, a = 255): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return { width, height, data };
}

function pixel(image: RgbaImage, x: number, y: number): [number, number, number, number] {
  const i = (y * image.width + x) * 4;
  return [image.data[i], image.data[i + 1], image.data[i + 2], image.data[i + 3]];
}

describe('size limits and metadata', () => {
  it('caps the working image at the long-side limit', () => {
    expect(fitWorkingSize(1000, 500, 2048)).toEqual({
      width: 1000,
      height: 500,
      downscaled: false,
    });
    expect(fitWorkingSize(4096, 2048, 2048)).toEqual({
      width: 2048,
      height: 1024,
      downscaled: true,
    });
    expect(fitWorkingSize(1, 1, 2048)).toEqual({ width: 1, height: 1, downscaled: false });
  });

  it('rejects absurd source images and output blowups', () => {
    expect(() => validateSourceDimensions(4000, 3000)).not.toThrow();
    expect(() => validateSourceDimensions(20000, 100)).toThrowError(PhotoError);
    try {
      validateSourceDimensions(0, 1);
    } catch (error) {
      expect((error as PhotoError).code).toBe('INVALID_FILE');
    }
    expect(computeOutputSize(500, 400, 4)).toEqual({ width: 2000, height: 1600 });
    expect(() => computeOutputSize(PHOTO_MAX_OUTPUT_PIXELS, 1, 4)).toThrowError(PhotoError);
  });

  it('reads PNG, JPEG and WebP dimensions from headers', () => {
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    png[16] = 0;
    png[17] = 0;
    png[18] = 0x02;
    png[19] = 0x00;
    png[20] = 0;
    png[21] = 0;
    png[22] = 0x01;
    png[23] = 0x2c;
    expect(readImageDimensions(png)).toEqual({ width: 512, height: 300 });

    const jpeg = new Uint8Array(24);
    jpeg.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x00, 0x02, 0x00], 0);
    expect(readImageDimensions(jpeg)).toEqual({ width: 512, height: 256 });

    const webp = new Uint8Array(30);
    const text = (offset: number, value: string) => {
      for (let i = 0; i < value.length; i += 1) webp[offset + i] = value.charCodeAt(i);
    };
    text(0, 'RIFF');
    text(8, 'WEBP');
    text(12, 'VP8X');
    webp.set([0x1f, 0x03, 0x00, 0x57, 0x02, 0x00], 24);
    expect(readImageDimensions(webp)).toEqual({ width: 800, height: 600 });
    expect(readImageDimensions(new Uint8Array(4))).toBeNull();
  });

  it('accepts only JPEG, PNG and WebP uploads', () => {
    expect(isSupportedPhotoMime('image/jpeg')).toBe(true);
    expect(isSupportedPhotoMime('IMAGE/PNG')).toBe(true);
    expect(isSupportedPhotoMime('image/webp')).toBe(true);
    expect(isSupportedPhotoMime('image/gif')).toBe(false);
    expect(isSupportedPhotoMime('application/pdf')).toBe(false);
  });
});

describe('resampling and cropping', () => {
  it('resamples nearest and bilinear to the requested size', () => {
    const image = solid(4, 2, 10, 20, 30);
    const nearest = resizeRgba(image, 2, 1, 'nearest');
    expect(nearest.width).toBe(2);
    expect(nearest.height).toBe(1);
    expect(pixel(nearest, 1, 0)).toEqual([10, 20, 30, 255]);
    const bilinear = resizeRgba(image, 8, 4, 'bilinear');
    expect(pixel(bilinear, 7, 3)).toEqual([10, 20, 30, 255]);
    const restored = resizeRgba(bilinear, 4, 2, 'bilinear');
    expect(restored.width).toBe(4);
  });

  it('crops within bounds', () => {
    const image = solid(10, 10, 1, 2, 3);
    const crop = cropRgba(image, 8, 8, 5, 5);
    expect(crop.width).toBe(2);
    expect(crop.height).toBe(2);
    expect(pixel(crop, 0, 0)).toEqual([1, 2, 3, 255]);
  });
});

describe('colour', () => {
  it('stretches faded, colour-cast images and leaves balanced images alone', () => {
    const w = 64;
    const h = 32;
    const faded = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const t = (x + y) / (w + h - 2);
        const i = (y * w + x) * 4;
        faded[i] = 40 + t * 160;
        faded[i + 1] = 40 + t * 140;
        faded[i + 2] = 20 + t * 100;
        faded[i + 3] = 255;
      }
    }
    const original = { width: w, height: h, data: faded };
    const neutral = autoColorCorrect(original, 0);
    expect(neutral.changed).toBe(false);
    expect(neutral.image.data).toEqual(original.data);

    const corrected = autoColorCorrect(original, 1);
    expect(corrected.changed).toBe(true);
    expect(corrected.image.data).not.toEqual(original.data);
    let min = 255;
    let max = 0;
    for (let i = 0; i < corrected.image.data.length; i += 4) {
      min = Math.min(min, corrected.image.data[i]);
      max = Math.max(max, corrected.image.data[i]);
    }
    expect(min).toBeLessThanOrEqual(5);
    expect(max).toBeGreaterThanOrEqual(250);

    const full = new Uint8ClampedArray(16 * 4);
    for (let i = 0; i < 16; i += 1) {
      const v = i % 2 === 0 ? 0 : 255;
      full[i * 4] = v;
      full[i * 4 + 1] = v;
      full[i * 4 + 2] = v;
      full[i * 4 + 3] = 255;
    }
    expect(autoColorCorrect({ width: 4, height: 4, data: full }, 1).changed).toBe(false);
  });
});

describe('masks and inpainting helpers', () => {
  it('computes mask bounds and returns null for empty masks', () => {
    expect(maskBounds(new Uint8ClampedArray(16), 4, 4)).toBeNull();
    const mask = new Uint8ClampedArray(16);
    mask[5] = 255;
    mask[10] = 255;
    expect(maskBounds(mask, 4, 4)).toEqual({ minX: 1, minY: 1, maxX: 2, maxY: 2, count: 2 });
  });

  it('rescales binary masks with nearest-neighbour', () => {
    const mask = new Uint8ClampedArray([0, 255, 0, 0]);
    const scaled = scaleBinaryMask(mask, 2, 2, 4, 4);
    expect(scaled[0]).toBe(0);
    expect(scaled[1]).toBe(0);
    expect(scaled[2]).toBe(255);
    expect(scaled[3]).toBe(255);
    expect(scaled[4]).toBe(0);
    expect(scaled[6]).toBe(255);
  });

  it('builds a solid, dilated and feathered composite alpha', () => {
    const size = 9;
    const mask = new Uint8ClampedArray(size * size);
    mask[4 * size + 4] = 255;
    const alpha = buildCompositeAlpha(mask, size, size, 1, 1);
    expect(alpha[4 * size + 4]).toBe(1);
    expect(alpha[4 * size + 3]).toBeGreaterThan(0);
    expect(alpha[4 * size + 3]).toBeLessThanOrEqual(1);
    expect(alpha[4 * size + 2]).toBeGreaterThan(0);
    expect(alpha[4 * size + 2]).toBeLessThan(1);
    expect(alpha[0]).toBe(0);
    for (const value of alpha) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });

  it('centres and clamps the 512 inpaint window', () => {
    const bounds = { minX: 1000, minY: 750, maxX: 1000, maxY: 750, count: 1 };
    const window = computeInpaintWindow(2000, 1500, bounds);
    expect(window.modelSize).toBe(512);
    expect(window.width).toBe(512);
    expect(window.height).toBe(512);
    expect(window.x).toBeLessThanOrEqual(bounds.minX);
    expect(window.x + window.width - 1).toBeGreaterThanOrEqual(bounds.maxX);
    expect(window.y).toBeLessThanOrEqual(bounds.minY);
    expect(window.y + window.height - 1).toBeGreaterThanOrEqual(bounds.maxY);

    const corner = computeInpaintWindow(2000, 1500, {
      minX: 0,
      minY: 0,
      maxX: 2,
      maxY: 2,
      count: 3,
    });
    expect(corner.x).toBe(0);
    expect(corner.y).toBe(0);

    const small = computeInpaintWindow(100, 80, {
      minX: 50,
      minY: 40,
      maxX: 50,
      maxY: 40,
      count: 1,
    });
    expect(small.width).toBe(100);
    expect(small.height).toBe(80);
    expect(small.x).toBe(0);
    expect(small.y).toBe(0);
  });

  it('only composites where alpha is positive', () => {
    const base = solid(4, 4, 10, 10, 10);
    const window = { x: 1, y: 1, width: 2, height: 2, modelSize: 512 as const };
    const patch = solid(2, 2, 200, 100, 50);
    const alpha = new Float32Array([0, 0, 0, 1]);
    const out = compositeInpaint(base, window, patch, alpha);
    expect(pixel(out, 1, 1)).toEqual([10, 10, 10, 255]);
    expect(pixel(out, 2, 1)).toEqual([10, 10, 10, 255]);
    expect(pixel(out, 2, 2)).toEqual([200, 100, 50, 255]);
    expect(pixel(out, 0, 0)).toEqual([10, 10, 10, 255]);
    expect(base.data[(1 * 4 + 2) * 4]).toBe(10);
  });

  it('routes large/thick masks to LaMa and small specks to MI-GAN', () => {
    expect(
      chooseInpaintModel({ minX: 10, minY: 10, maxX: 12, maxY: 12, count: 9 }, 1000, 1000),
    ).toBe('migan');
    expect(
      chooseInpaintModel({ minX: 10, minY: 10, maxX: 220, maxY: 12, count: 400 }, 1000, 1000),
    ).toBe('lama');
    const dense = { minX: 0, minY: 0, maxX: 99, maxY: 99, count: 2000 };
    expect(chooseInpaintModel(dense, 100, 100)).toBe('lama');
  });
});

describe('Swin2SR tiling', () => {
  it('tiles overlapping windows whose cores cover every pixel exactly once', () => {
    const lengths = [1, 37, SWIN_TILE_SIZE, SWIN_TILE_SIZE + 1, 376, 384, 385, 500, 777];
    for (const length of lengths) {
      const tiles = planAxisTiles(length, SWIN_TILE_SIZE, SWIN_TILE_OVERLAP);
      const cover = new Array<number>(length).fill(0);
      let overlapSeen = false;
      for (let i = 0; i < tiles.length; i += 1) {
        const tile = tiles[i];
        expect(tile.start).toBeGreaterThanOrEqual(0);
        expect(tile.end).toBeLessThanOrEqual(length);
        expect(tile.end - tile.start).toBeLessThanOrEqual(SWIN_TILE_SIZE);
        expect(tile.end).toBeGreaterThan(tile.start);
        expect(tile.coreStart).toBeGreaterThanOrEqual(tile.start);
        expect(tile.coreEnd).toBeLessThanOrEqual(tile.end);
        expect(tile.coreEnd).toBeGreaterThan(tile.coreStart);
        for (let x = tile.coreStart; x < tile.coreEnd; x += 1) cover[x] += 1;
        if (tile.start < tiles[i - 1]?.end) overlapSeen = true;
      }
      expect(cover.every((count) => count === 1)).toBe(true);
      if (length > SWIN_TILE_SIZE) expect(overlapSeen).toBe(true);
    }
  });

  it('plans 2D tiles within the image bounds', () => {
    const width = 450;
    const height = 300;
    const tiles = planSwinTiles(width, height);
    expect(tiles.length).toBeGreaterThan(1);
    const cover = new Uint16Array(width * height);
    for (const tile of tiles) {
      expect(tile.x).toBeGreaterThanOrEqual(0);
      expect(tile.y).toBeGreaterThanOrEqual(0);
      expect(tile.x + tile.width).toBeLessThanOrEqual(width);
      expect(tile.y + tile.height).toBeLessThanOrEqual(height);
      expect(tile.coreX).toBeGreaterThanOrEqual(tile.x);
      expect(tile.coreY).toBeGreaterThanOrEqual(tile.y);
      expect(tile.coreX + tile.coreWidth).toBeLessThanOrEqual(tile.x + tile.width);
      expect(tile.coreY + tile.coreHeight).toBeLessThanOrEqual(tile.y + tile.height);
      for (let y = tile.coreY; y < tile.coreY + tile.coreHeight; y += 1) {
        for (let x = tile.coreX; x < tile.coreX + tile.coreWidth; x += 1) {
          cover[y * width + x] += 1;
        }
      }
    }
    expect(Array.from(cover).every((count) => count === 1)).toBe(true);
  });
});

describe('deblurring helpers', () => {
  it('blends the restoration by strength and keeps the original alpha', () => {
    const original = solid(2, 1, 100, 150, 200, 128);
    const restored = solid(2, 1, 140, 210, 240, 255);
    const full = blendDeblur(original, restored, 1);
    expect(pixel(full, 0, 0)).toEqual([140, 210, 240, 128]);
    const half = blendDeblur(original, restored, 0.5);
    expect(pixel(half, 1, 0)).toEqual([120, 180, 220, 128]);
    const none = blendDeblur(original, restored, 0);
    expect(none.data).toEqual(original.data);
    expect(none.data).not.toBe(original.data);
    expect(() => blendDeblur(original, solid(3, 1, 0, 0, 0), 1)).toThrow();
  });

  it('pads tiles to at least 384 px and a multiple of 32', () => {
    expect(deblurInputSize(96, 64)).toEqual({ width: 384, height: 384 });
    expect(deblurInputSize(384, 384)).toEqual({ width: 384, height: 384 });
    expect(deblurInputSize(400, 500)).toEqual({ width: 416, height: 512 });
    for (const [w, h] of [
      [1, 1],
      [375, 377],
      [767, 1025],
    ]) {
      const size = deblurInputSize(w, h);
      expect(size.width).toBeGreaterThanOrEqual(DEBLUR_MIN_TILE);
      expect(size.height).toBeGreaterThanOrEqual(DEBLUR_MIN_TILE);
      expect(size.width % DEBLUR_TILE_MULTIPLE).toBe(0);
      expect(size.height % DEBLUR_TILE_MULTIPLE).toBe(0);
      expect(size.width).toBeGreaterThanOrEqual(w);
      expect(size.height).toBeGreaterThanOrEqual(h);
    }
  });

  it('plans tiles whose cores cover every pixel exactly once', () => {
    for (const [w, h] of [
      [64, 48],
      [384, 384],
      [500, 700],
      [1024, 512],
    ]) {
      const tiles = planSwinTiles(w, h, DEBLUR_TILE_SIZE, DEBLUR_TILE_OVERLAP);
      const cover = new Uint8Array(w * h);
      for (const tile of tiles) {
        expect(tile.width).toBeLessThanOrEqual(DEBLUR_TILE_SIZE);
        expect(tile.height).toBeLessThanOrEqual(DEBLUR_TILE_SIZE);
        const input = deblurInputSize(tile.width, tile.height);
        expect(input.width).toBeGreaterThanOrEqual(DEBLUR_MIN_TILE);
        expect(input.height).toBeGreaterThanOrEqual(DEBLUR_MIN_TILE);
        expect(input.width % DEBLUR_TILE_MULTIPLE).toBe(0);
        expect(input.height % DEBLUR_TILE_MULTIPLE).toBe(0);
        for (let y = tile.coreY; y < tile.coreY + tile.coreHeight; y += 1) {
          for (let x = tile.coreX; x < tile.coreX + tile.coreWidth; x += 1) {
            cover[y * w + x] += 1;
          }
        }
      }
      expect(cover.every((count) => count === 1)).toBe(true);
    }
  });
});

describe('model manifest', () => {
  it('pins every self-hosted model with size and SHA-256', () => {
    expect(PHOTO_MODEL_IDS).toHaveLength(5);
    for (const id of PHOTO_MODEL_IDS) {
      const spec = PHOTO_MODEL_SPECS[id as PhotoModelId];
      expect(spec.id).toBe(id);
      expect(spec.asset.path).toMatch(new RegExp(`^photo-restore/v1/models/${id}/model\\.onnx$`));
      expect(spec.asset.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(Number.isInteger(spec.asset.bytes)).toBe(true);
      expect(spec.asset.bytes).toBeGreaterThan(0);
      expect(modelBytes(id)).toBe(spec.asset.bytes);
      expect(spec.source).toMatch(/^[^/]+\/.+\/resolve\/main\/.+\.onnx$/);
      expect(spec.license.length).toBeGreaterThan(0);
      expect(chunkSizeAt(spec.asset.bytes, 0)).toBeLessThanOrEqual(MODEL_CHUNK_BYTES);
      if (spec.kind === 'upscale') expect([2, 4]).toContain(spec.scale);
    }
  });

  it('maps operations to known models', () => {
    for (const ids of Object.values(PHOTO_OPERATION_MODELS)) {
      for (const id of ids) expect(PHOTO_MODEL_IDS).toContain(id);
    }
    expect(PHOTO_OPERATION_MODELS.deblur).toEqual(['nafnet-deblur']);
  });

  it('splits large files into numbered chunks under the per-file cap', () => {
    expect(chunkCount(0)).toBe(0);
    expect(chunkCount(MODEL_CHUNK_BYTES)).toBe(1);
    expect(chunkCount(MODEL_CHUNK_BYTES + 1)).toBe(2);
    const total = 33 * 1024 * 1024 + 5;
    expect(chunkCount(total)).toBe(3);
    expect(chunkSizeAt(total, 2)).toBe(1024 * 1024 + 5);
    expect(chunkSizeAt(total, 3)).toBe(0);
    expect(chunkPublicPath('photo-restore/v1/models/x/model.onnx', 0, total)).toBe(
      'photo-restore/v1/models/x/model.onnx.part000',
    );
    expect(chunkPublicPath('photo-restore/v1/models/x/model.onnx', 2, total)).toBe(
      'photo-restore/v1/models/x/model.onnx.part002',
    );
    expect(chunkPublicPath('a', 10, 11 * MODEL_CHUNK_BYTES)).toBe('a.part010');
  });
});

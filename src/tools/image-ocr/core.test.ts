import { describe, expect, it } from 'vitest';
import {
  classifyOcrFailure,
  completeItem,
  countBatch,
  createBatchItem,
  editItemText,
  failItem,
  fitImageWithin,
  isFatalBatchError,
  isSupportedImageMime,
  mergeBatchTexts,
  nextPendingItem,
  OcrError,
  OCR_MAX_IMAGE_BYTES,
  OCR_MAX_IMAGE_SIDE,
  resetBatchItems,
  setItemStatus,
  splitImageFiles,
  successTexts,
  summarizeBatch,
  type OcrBatchItem,
  type OcrImageInfo,
} from './core';
import { ORT_RUNTIME_FILES, ORT_RUNTIME_VERSION } from '@/core/ml/ort-runtime';
import {
  OCR_ASSET_ROOT,
  OCR_MAX_ASSET_BYTES,
  OCR_MODEL_SPECS,
  OCR_MODEL_TIERS,
  isOcrModelTier,
} from './model-config';

const info: OcrImageInfo = {
  width: 1000,
  height: 500,
  originalWidth: 1000,
  originalHeight: 500,
  downscaled: false,
};

const png = (name: string, size = 1000, type = 'image/png') => ({ name, size, type });

function split<T extends ReturnType<typeof png>>(files: T[], existingCount: number) {
  const result = splitImageFiles(files, existingCount);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

describe('image sizing', () => {
  it('keeps small images unchanged and never upscales', () => {
    expect(fitImageWithin(1000, 500, 4096)).toEqual({
      width: 1000,
      height: 500,
      downscaled: false,
    });
    expect(fitImageWithin(1, 1, 4096)).toEqual({ width: 1, height: 1, downscaled: false });
  });

  it('caps the long side while preserving aspect ratio', () => {
    expect(fitImageWithin(8192, 4096, OCR_MAX_IMAGE_SIDE)).toEqual({
      width: 4096,
      height: 2048,
      downscaled: true,
    });
    expect(fitImageWithin(3000, 6000, 4096)).toEqual({
      width: 2048,
      height: 4096,
      downscaled: true,
    });
  });

  it('rounds dimensions to whole pixels and never produces zero', () => {
    const sized = fitImageWithin(9000, 2, 4096);
    expect(sized.width).toBe(4096);
    expect(sized.height).toBe(1);
    expect(sized.downscaled).toBe(true);
  });
});

describe('image file validation', () => {
  it('accepts the supported raster formats only', () => {
    expect(isSupportedImageMime('image/png')).toBe(true);
    expect(isSupportedImageMime('IMAGE/JPEG')).toBe(true);
    expect(isSupportedImageMime('image/avif')).toBe(true);
    expect(isSupportedImageMime('image/svg+xml')).toBe(false);
    expect(isSupportedImageMime('image/heic')).toBe(false);
    expect(isSupportedImageMime('application/pdf')).toBe(false);
  });

  it('rejects empty, oversized and unsupported files before upload', () => {
    const { accepted, rejected } = split(
      [
        png('ok.png'),
        png('huge.png', OCR_MAX_IMAGE_BYTES + 1),
        png('empty.png', 0),
        png('vector.svg', 1000, 'image/svg+xml'),
      ],
      0,
    );
    expect(accepted.map((file) => file.name)).toEqual(['ok.png']);
    expect(rejected.map(({ file, error }) => [file.name, error])).toEqual([
      ['huge.png', 'FILE_TOO_LARGE'],
      ['empty.png', 'IMAGE_DECODE_FAILED'],
      ['vector.svg', 'UNSUPPORTED_IMAGE'],
    ]);
  });

  it('keeps file order and enforces the batch capacity', () => {
    const { accepted, rejected } = split([png('a.png'), png('b.png'), png('c.png')], 19);
    expect(accepted.map((file) => file.name)).toEqual(['a.png']);
    expect(rejected.map(({ file, error }) => [file.name, error])).toEqual([
      ['b.png', 'TOO_MANY_FILES'],
      ['c.png', 'TOO_MANY_FILES'],
    ]);
  });

  it('treats a full queue as zero capacity', () => {
    const { accepted, rejected } = split([png('a.png')], 20);
    expect(accepted).toEqual([]);
    expect(rejected[0]?.error).toBe('TOO_MANY_FILES');
  });
});

describe('batch queue state', () => {
  const build = (): OcrBatchItem[] => [
    createBatchItem('a', png('a.png')),
    createBatchItem('b', png('b.png')),
    createBatchItem('c', png('c.png')),
  ];

  it('creates pending items and picks the first pending one', () => {
    const items = build();
    expect(items.every((item) => item.status === 'pending')).toBe(true);
    expect(nextPendingItem(items)?.id).toBe('a');
  });

  it('completes one item without touching its neighbours', () => {
    const items = completeItem(setItemStatus(build(), 'a', 'processing'), 'a', 'text', info);
    expect(items[0]).toMatchObject({ status: 'success', text: 'text', info });
    expect(items[1]?.status).toBe('pending');
    expect(items[1]?.text).toBeUndefined();
  });

  it('failure clears stale output and allows editing only on the target item', () => {
    let items = completeItem(build(), 'a', 'old', info);
    items = failItem(items, 'a', 'RECOGNITION_FAILED');
    expect(items[0]).toMatchObject({ status: 'error', error: 'RECOGNITION_FAILED' });
    expect(items[0]?.text).toBeUndefined();
    expect(items[0]?.info).toBeUndefined();

    items = editItemText(completeItem(items, 'b', 'b-text', info), 'b', 'corrected');
    expect(items[1]?.text).toBe('corrected');
    expect(items[0]?.text).toBeUndefined();
  });

  it('resets finished items for a full rerun and preserves their order', () => {
    let items = completeItem(build(), 'a', 'one', info);
    items = failItem(items, 'b', 'RECOGNITION_FAILED');
    const reset = resetBatchItems(items);
    expect(reset.map((item) => item.id)).toEqual(['a', 'b', 'c']);
    expect(reset.every((item) => item.status === 'pending')).toBe(true);
    expect(reset.every((item) => item.text === undefined && item.error === undefined)).toBe(true);
    expect(nextPendingItem(reset)?.id).toBe('a');
  });

  it('skips completed and failed items and returns null when the queue is done', () => {
    let items = completeItem(build(), 'a', 'one', info);
    items = failItem(items, 'b', 'UNSUPPORTED_IMAGE');
    expect(nextPendingItem(items)?.id).toBe('c');
    items = setItemStatus(items, 'c', 'processing');
    expect(nextPendingItem(items)).toBeNull();
  });

  it('counts and summarizes each status', () => {
    let items = completeItem(build(), 'a', 'one', info);
    items = completeItem(items, 'b', '   ', info);
    items = failItem(items, 'c', 'RECOGNITION_FAILED');
    expect(countBatch(items)).toEqual({ pending: 0, processing: 0, success: 2, error: 1 });
    expect(summarizeBatch(items)).toEqual({ total: 3, succeeded: 2, failed: 1, empty: 1 });
  });
});

describe('batch text export', () => {
  let items = completeItem(
    [
      createBatchItem('a', png('first.png')),
      createBatchItem('b', png('empty.png')),
      createBatchItem('c', png('failed.png')),
      createBatchItem('d', png('last.png')),
    ],
    'a',
    'Hello\nworld  \n\n',
    info,
  );
  items = completeItem(items, 'b', '   \n', info);
  items = failItem(items, 'c', 'RECOGNITION_FAILED');
  items = completeItem(items, 'd', '最终结果', info);

  it('merges only non-empty successes, in queue order, with filename headers', () => {
    expect(mergeBatchTexts(items)).toBe(
      '===== first.png =====\nHello\nworld\n\n===== last.png =====\n最终结果',
    );
  });

  it('copies only the text bodies', () => {
    expect(successTexts(items)).toBe('Hello\nworld\n\n最终结果');
  });

  it('returns an empty document when nothing was recognized', () => {
    const empty = resetBatchItems(items);
    expect(mergeBatchTexts(empty)).toBe('');
    expect(successTexts(empty)).toBe('');
  });
});

describe('error mapping', () => {
  it('preserves explicit OCR error codes', () => {
    expect(classifyOcrFailure(new OcrError('MODEL_UNAVAILABLE'))).toBe('MODEL_UNAVAILABLE');
    expect(classifyOcrFailure(new OcrError('CANCELLED'))).toBe('CANCELLED');
  });

  it('maps allocation failures to OUT_OF_MEMORY and unknown failures to recognition', () => {
    expect(classifyOcrFailure(new RangeError('Array buffer allocation failed'))).toBe(
      'OUT_OF_MEMORY',
    );
    expect(classifyOcrFailure(new Error('unexpected tensor shape'))).toBe('RECOGNITION_FAILED');
    expect(classifyOcrFailure('something odd')).toBe('RECOGNITION_FAILED');
  });

  it('pauses only for engine/model errors', () => {
    expect(isFatalBatchError('MODEL_UNAVAILABLE')).toBe(true);
    expect(isFatalBatchError('MODEL_DOWNLOAD_FAILED')).toBe(true);
    expect(isFatalBatchError('ENGINE_INIT_FAILED')).toBe(true);
    expect(isFatalBatchError('OUT_OF_MEMORY')).toBe(true);
    expect(isFatalBatchError('IMAGE_DECODE_FAILED')).toBe(false);
    expect(isFatalBatchError('RECOGNITION_FAILED')).toBe(false);
    expect(isFatalBatchError('UNSUPPORTED_IMAGE')).toBe(false);
  });
});

describe('self-hosted asset manifest', () => {
  it('ships both model tiers with complete, versioned assets', () => {
    expect(OCR_MODEL_TIERS).toEqual(['tiny', 'small']);
    expect(isOcrModelTier('tiny')).toBe(true);
    expect(isOcrModelTier('medium')).toBe(false);
    for (const tier of OCR_MODEL_TIERS) {
      const spec = OCR_MODEL_SPECS[tier];
      expect(Object.keys(spec.assets).sort()).toEqual(['detection', 'dictionary', 'recognition']);
      const sizes = Object.values(spec.assets).map((asset) => asset.bytes);
      expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(spec.totalBytes);
      for (const asset of Object.values(spec.assets)) {
        expect(asset.path.startsWith(`${OCR_ASSET_ROOT}/`)).toBe(true);
        expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(asset.bytes).toBeGreaterThan(0);
        expect(asset.bytes).toBeLessThanOrEqual(OCR_MAX_ASSET_BYTES);
      }
    }
  });

  it('pins the runtime to the packaged version and keeps each file deployable', () => {
    expect(ORT_RUNTIME_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(ORT_RUNTIME_FILES).toContain('ort-wasm-simd-threaded.jsep.wasm');
    expect(ORT_RUNTIME_FILES).not.toContain('coi-serviceworker.js');
  });
});

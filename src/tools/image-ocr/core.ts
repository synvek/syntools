import type { ToolResult } from '@/core/types';

export const OCR_MAX_IMAGES = 20;
export const OCR_MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const OCR_MAX_IMAGE_SIDE = 4096;

const SUPPORTED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/bmp',
  'image/avif',
]);

export type OcrErrorCode =
  | 'UNSUPPORTED_IMAGE'
  | 'FILE_TOO_LARGE'
  | 'TOO_MANY_FILES'
  | 'IMAGE_DECODE_FAILED'
  | 'MODEL_UNAVAILABLE'
  | 'MODEL_DOWNLOAD_FAILED'
  | 'ENGINE_INIT_FAILED'
  | 'RECOGNITION_FAILED'
  | 'OUT_OF_MEMORY'
  | 'CANCELLED';

export class OcrError extends Error {
  readonly code: OcrErrorCode;

  constructor(code: OcrErrorCode) {
    super(code);
    this.name = 'OcrError';
    this.code = code;
  }
}

export function classifyOcrFailure(error: unknown): OcrErrorCode {
  if (error instanceof OcrError) return error.code;
  const message = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  if (/out of memory|allocation failed|array buffer allocation|memory/i.test(message)) {
    return 'OUT_OF_MEMORY';
  }
  return 'RECOGNITION_FAILED';
}

const FATAL_BATCH_ERRORS = new Set<OcrErrorCode>([
  'MODEL_UNAVAILABLE',
  'MODEL_DOWNLOAD_FAILED',
  'ENGINE_INIT_FAILED',
  'OUT_OF_MEMORY',
]);

/** Engine/model failures pause the queue; per-image failures do not. */
export function isFatalBatchError(code: OcrErrorCode): boolean {
  return FATAL_BATCH_ERRORS.has(code);
}

export interface OcrImageInfo {
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  downscaled: boolean;
}

/** Scale an image down to fit the inference side limit; never upscale. */
export function fitImageWithin(
  width: number,
  height: number,
  maxSide = OCR_MAX_IMAGE_SIDE,
): { width: number; height: number; downscaled: boolean } {
  const safeWidth = Math.max(1, Math.round(width));
  const safeHeight = Math.max(1, Math.round(height));
  const longest = Math.max(safeWidth, safeHeight);
  if (!Number.isFinite(longest) || longest <= maxSide) {
    return { width: safeWidth, height: safeHeight, downscaled: false };
  }
  const scale = maxSide / longest;
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale)),
    downscaled: true,
  };
}

export function isSupportedImageMime(mime: string): boolean {
  return SUPPORTED_IMAGE_MIMES.has(mime.toLowerCase());
}

export interface OcrFileMeta {
  name: string;
  size: number;
  type: string;
}

export function checkImageFile(file: OcrFileMeta): OcrErrorCode | null {
  if (!isSupportedImageMime(file.type)) return 'UNSUPPORTED_IMAGE';
  if (file.size <= 0) return 'IMAGE_DECODE_FAILED';
  if (file.size > OCR_MAX_IMAGE_BYTES) return 'FILE_TOO_LARGE';
  return null;
}

export interface RejectedOcrFile<T extends OcrFileMeta> {
  file: T;
  error: OcrErrorCode;
}

/** Split a new selection into accepted files and per-file rejections, keeping order. */
export function splitImageFiles<T extends OcrFileMeta>(
  files: readonly T[],
  existingCount: number,
): ToolResult<{ accepted: T[]; rejected: RejectedOcrFile<T>[] }> {
  const capacity = Math.max(0, OCR_MAX_IMAGES - existingCount);
  const accepted: T[] = [];
  const rejected: RejectedOcrFile<T>[] = [];
  for (const file of files) {
    const error = checkImageFile(file);
    if (error) {
      rejected.push({ file, error });
    } else if (accepted.length >= capacity) {
      rejected.push({ file, error: 'TOO_MANY_FILES' });
    } else {
      accepted.push(file);
    }
  }
  return { ok: true, value: { accepted, rejected } };
}

export type OcrItemStatus = 'pending' | 'processing' | 'success' | 'error';

export interface OcrBatchItem {
  id: string;
  name: string;
  size: number;
  type: string;
  status: OcrItemStatus;
  text?: string;
  error?: OcrErrorCode;
  info?: OcrImageInfo;
}

export function createBatchItem(id: string, file: OcrFileMeta): OcrBatchItem {
  return { id, name: file.name, size: file.size, type: file.type, status: 'pending' };
}

export function setItemStatus(
  items: readonly OcrBatchItem[],
  id: string,
  status: OcrItemStatus,
): OcrBatchItem[] {
  return items.map((item) => (item.id === id ? { ...item, status } : item));
}

export function completeItem(
  items: readonly OcrBatchItem[],
  id: string,
  text: string,
  info: OcrImageInfo,
): OcrBatchItem[] {
  return items.map((item) =>
    item.id === id ? { ...item, status: 'success', text, info, error: undefined } : item,
  );
}

export function failItem(
  items: readonly OcrBatchItem[],
  id: string,
  error: OcrErrorCode,
): OcrBatchItem[] {
  return items.map((item) =>
    item.id === id ? { ...item, status: 'error', error, text: undefined, info: undefined } : item,
  );
}

export function editItemText(
  items: readonly OcrBatchItem[],
  id: string,
  text: string,
): OcrBatchItem[] {
  return items.map((item) => (item.id === id ? { ...item, text } : item));
}

/** Reset successful/failed items to pending while leaving uploads and selection order intact. */
export function resetBatchItems(items: readonly OcrBatchItem[]): OcrBatchItem[] {
  return items.map((item) => ({
    ...item,
    status: 'pending',
    text: undefined,
    error: undefined,
    info: undefined,
  }));
}

export function nextPendingItem(items: readonly OcrBatchItem[]): OcrBatchItem | null {
  return items.find((item) => item.status === 'pending') ?? null;
}

export function countBatch(items: readonly OcrBatchItem[]) {
  return items.reduce(
    (counts, item) => {
      counts[item.status] += 1;
      return counts;
    },
    { pending: 0, processing: 0, success: 0, error: 0 },
  );
}

export interface OcrBatchResultSummary {
  total: number;
  succeeded: number;
  failed: number;
  empty: number;
}

export function summarizeBatch(items: readonly OcrBatchItem[]): OcrBatchResultSummary {
  const successes = items.filter((item) => item.status === 'success');
  return {
    total: items.length,
    succeeded: successes.length,
    failed: items.filter((item) => item.status === 'error').length,
    empty: successes.filter((item) => (item.text ?? '').trim() === '').length,
  };
}

/** Plain-text export for the whole batch, in upload order, with filename section headers. */
export function mergeBatchTexts(items: readonly OcrBatchItem[]): string {
  return items
    .filter((item) => item.status === 'success' && (item.text ?? '').trim() !== '')
    .map((item) => `===== ${item.name} =====\n${(item.text ?? '').trimEnd()}`)
    .join('\n\n');
}

export function successTexts(items: readonly OcrBatchItem[]): string {
  return items
    .filter((item) => item.status === 'success' && (item.text ?? '').trim() !== '')
    .map((item) => (item.text ?? '').trimEnd())
    .join('\n\n');
}

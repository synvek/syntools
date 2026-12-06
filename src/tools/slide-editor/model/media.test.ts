import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  detectImageMime,
  detectMediaMime,
  extensionForMime,
  measureImageSize,
  mediaKind,
  mediaKindOfMime,
  mimeFromFilename,
} from './media';
import type { MediaAsset } from './types';

/**
 * `measureImageSize` 的失败语义（曾经挂死过一次，值得单独钉住）。
 *
 * `onload` / `onerror` 不保证二选一触发：jsdom 对 `blob:` URL 两个都不触发，部分 WebView 遇到不支持
 * 的编码也会静默挂住。历史上这条路径没有超时兜底，含图片的 pptx 在导入时**永久 await**，
 * `baseline:roundtrip` 的 `slide/image-1px` 因此把整份基线测试拖到 120s 超时。
 */

function asset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id: 'media-1',
    mime: 'image/png',
    bytes: Uint8Array.from([0x89, 0x50, 0x4e, 0x47]),
    width: 0,
    height: 0,
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('measureImageSize', () => {
  it('reads the intrinsic size once the image loads', async () => {
    class LoadingImage {
      naturalWidth = 40;
      naturalHeight = 20;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', LoadingImage);

    await expect(measureImageSize(asset())).resolves.toEqual({ width: 40, height: 20 });
  });

  it('resolves null when the image reports an error', async () => {
    class BrokenImage {
      naturalWidth = 0;
      naturalHeight = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onerror?.());
      }
    }
    vi.stubGlobal('Image', BrokenImage);

    await expect(measureImageSize(asset())).resolves.toBeNull();
  });

  it('gives up instead of awaiting forever when neither handler ever fires', async () => {
    // 两个事件都不触发：jsdom 的 blob: 行为，也是"导入卡死"的现场
    class NeverSettles {
      naturalWidth = 0;
      naturalHeight = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        /* 什么都不做 */
      }
    }
    vi.stubGlobal('Image', NeverSettles);
    vi.useFakeTimers();

    const pending = measureImageSize(asset());
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(pending).resolves.toBeNull();
  });

  it('skips decoding entirely when there is no url to decode', async () => {
    await expect(measureImageSize(asset({ bytes: undefined, url: undefined }))).resolves.toBeNull();
  });

  it('decodes with createImageBitmap where HTMLImageElement is missing (import worker)', async () => {
    // Worker：没有 `Image`，只能靠 createImageBitmap；否则每张图都会被降级成占位框
    vi.stubGlobal('Image', undefined);
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', async () => ({ width: 64, height: 32, close }));

    await expect(measureImageSize(asset())).resolves.toEqual({ width: 64, height: 32 });
    expect(close).toHaveBeenCalled();
  });

  it('resolves null in the worker when createImageBitmap cannot decode the bytes', async () => {
    vi.stubGlobal('Image', undefined);
    vi.stubGlobal('createImageBitmap', async () => {
      throw new Error('unsupported');
    });

    await expect(measureImageSize(asset())).resolves.toBeNull();
  });

  it('resolves null in the worker when neither decoder exists', async () => {
    vi.stubGlobal('Image', undefined);
    vi.stubGlobal('createImageBitmap', undefined);

    await expect(measureImageSize(asset())).resolves.toBeNull();
  });
});

describe('media type detection', () => {
  it('trusts the byte signature over the file extension', () => {
    expect(mimeFromFilename('photo.jpeg')).toBe('image/jpeg');
    expect(mimeFromFilename('photo.heic')).toBeUndefined();
    // 扩展名撒谎时以字节签名为准
    expect(detectImageMime(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectImageMime(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toBe('image/png');
    expect(detectImageMime(Uint8Array.from([0x00, 0x01, 0x02]))).toBeUndefined();
  });

  it('maps unsupported mimes to a safe extension', () => {
    expect(extensionForMime('image/jpeg')).toBe('jpeg');
    expect(extensionForMime('image/webp')).toBe('png');
    expect(extensionForMime('image/heic')).toBe('png');
  });
});

/** M2-1：音视频与图片共用一条媒体链路，但 kind / 扩展名 / 字节签名必须区分清楚 */
describe('media kind and A/V signatures', () => {
  it('prefers the persisted kind and falls back to the mime prefix', () => {
    expect(mediaKind({ mime: 'video/mp4', kind: 'video' })).toBe('video');
    expect(mediaKind({ mime: 'image/png' })).toBe('image');
    expect(mediaKind({ mime: 'audio/mpeg' })).toBe('audio');
    expect(mediaKindOfMime('video/webm')).toBe('video');
    expect(mediaKindOfMime('application/octet-stream')).toBe('image');
  });

  it('detects mp4 / m4a / webm / mp3 / wav / ogg by signature', () => {
    const mp4 = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    expect(detectMediaMime(mp4)).toBe('video/mp4');
    const m4a = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
    expect(detectMediaMime(m4a)).toBe('audio/mp4');
    expect(detectMediaMime(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x01]))).toBe('video/webm');
    expect(detectMediaMime(Uint8Array.from([0x49, 0x44, 0x33, 0x04]))).toBe('audio/mpeg');
    expect(
      detectMediaMime(
        Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]),
      ),
    ).toBe('audio/wav');
    expect(detectMediaMime(Uint8Array.from([0x4f, 0x67, 0x67, 0x53, 0]))).toBe('audio/ogg');
  });

  it('never reports an A/V container as an image', () => {
    const mp4 = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    expect(detectImageMime(mp4)).toBeUndefined();
    expect(detectMediaMime(mp4)).toBe('video/mp4');
  });

  it('maps A/V mimes to their container extensions', () => {
    expect(extensionForMime('video/mp4')).toBe('mp4');
    expect(extensionForMime('video/webm')).toBe('webm');
    expect(extensionForMime('audio/mpeg')).toBe('mp3');
    expect(extensionForMime('audio/mp4')).toBe('m4a');
    expect(mimeFromFilename('clip.MP4')).toBe('video/mp4');
    expect(mimeFromFilename('voice.mp3')).toBe('audio/mpeg');
  });
});

import { describe, expect, it } from 'vitest';
import {
  COMPRESS_DPI_OPTIONS,
  formatBytes,
  isCompressibleMime,
  planImageCompression,
} from './imageCompress';

/** M2-2：图片压缩的目标像素计算 */

describe('planImageCompression', () => {
  it('按显示尺寸 × PPI 等比缩放（96 PPI）', () => {
    const plan = planImageCompression(
      { mime: 'image/png', width: 1200, height: 800 },
      { width: 600, height: 400 },
      96,
    );
    expect(plan).not.toBeNull();
    // 600pt × 96 / 72 = 800px，等比后 800×533
    expect([plan?.width, plan?.height]).toEqual([800, 533]);
    expect(plan?.pixels).toBe(800 * 533);
    expect(plan?.worthwhile).toBe(true);
  });

  it('不放大：显示尺寸大于原图分辨率时保持原像素并判定无收益', () => {
    const plan = planImageCompression(
      { mime: 'image/png', width: 100, height: 50 },
      { width: 600, height: 400 },
      96,
    );
    expect([plan?.width, plan?.height]).toEqual([100, 50]);
    expect(plan?.worthwhile).toBe(false);
  });

  it('高 PPI 档位可能不需要压缩', () => {
    const frame = { width: 600, height: 400 };
    const asset = { mime: 'image/png', width: 1200, height: 800 };
    expect(planImageCompression(asset, frame, 96)?.worthwhile).toBe(true);
    // 220 PPI：600pt → 1833px，已经超过原图，只缩到原图尺寸
    expect(planImageCompression(asset, frame, 220)?.worthwhile).toBe(false);
  });

  it('保持长宽比，取两个方向的较小缩放系数', () => {
    const plan = planImageCompression(
      { mime: 'image/jpeg', width: 1200, height: 400 },
      { width: 600, height: 600 },
      96,
    );
    // 宽先触底：800/1200 = 0.667 → 800×267
    expect([plan?.width, plan?.height]).toEqual([800, 267]);
  });

  it('JPEG 带质量参数，PNG 不带', () => {
    const frame = { width: 300, height: 200 };
    expect(
      planImageCompression({ mime: 'image/jpeg', width: 1600, height: 1200 }, frame, 96)?.quality,
    ).toBe(0.85);
    expect(
      planImageCompression({ mime: 'image/png', width: 1600, height: 1200 }, frame, 96)?.quality,
    ).toBeUndefined();
  });

  it('BMP 重编码为 PNG（canvas 不能编码 BMP）', () => {
    const plan = planImageCompression(
      { mime: 'image/bmp', width: 1600, height: 1200 },
      { width: 300, height: 200 },
      96,
    );
    expect(plan?.mime).toBe('image/png');
    expect(plan?.quality).toBeUndefined();
  });

  it('矢量与动画格式不参与压缩', () => {
    for (const mime of ['image/svg+xml', 'image/gif', 'image/tiff', 'image/x-wmf']) {
      expect(
        planImageCompression({ mime, width: 800, height: 600 }, { width: 300, height: 200 }, 96),
      ).toBeNull();
      expect(isCompressibleMime(mime)).toBe(false);
    }
  });

  it('尺寸或 DPI 非法时返回 null', () => {
    const frame = { width: 300, height: 200 };
    expect(planImageCompression({ mime: 'image/png', width: 0, height: 0 }, frame, 96)).toBeNull();
    expect(
      planImageCompression({ mime: 'image/png', width: 800, height: 600 }, frame, 0),
    ).toBeNull();
    expect(
      planImageCompression(
        { mime: 'image/png', width: 800, height: 600 },
        { width: 0, height: 0 },
        96,
      ),
    ).toBeNull();
  });

  it('档位常量与 PowerPoint 三档一致', () => {
    expect(COMPRESS_DPI_OPTIONS).toEqual([96, 150, 220]);
  });
});

describe('formatBytes', () => {
  it('按量级选择单位', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB');
  });
});

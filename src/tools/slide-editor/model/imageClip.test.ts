import { describe, expect, it } from 'vitest';
import { IMAGE_CLIP_SHAPES, clipPolygonOf, isImageClipShape } from './imageClip';
import type { ImageClipShape } from './types';

/** M2-2：裁剪为形状的轮廓计算 */

const W = 200;
const H = 100;

describe('clipPolygonOf', () => {
  it('每种形状都能给出足够多的顶点，且全部落在元素框内', () => {
    for (const shape of IMAGE_CLIP_SHAPES) {
      const points = clipPolygonOf(shape, W, H);
      expect(points).not.toBeNull();
      expect(points!.length).toBeGreaterThanOrEqual(3);
      for (const [x, y] of points!) {
        expect(x).toBeGreaterThanOrEqual(-0.001);
        expect(y).toBeGreaterThanOrEqual(-0.001);
        expect(x).toBeLessThanOrEqual(W + 0.001);
        expect(y).toBeLessThanOrEqual(H + 0.001);
      }
    }
  });

  it('椭圆用 48 段折线近似，首点在 (w, h/2) 附近', () => {
    const points = clipPolygonOf('ellipse', W, H)!;
    expect(points).toHaveLength(48);
    expect(points[0][0]).toBeCloseTo(W, 3);
    expect(points[0][1]).toBeCloseTo(H / 2, 3);
  });

  it('圆角矩形每角 6 段，共 28 个顶点', () => {
    const points = clipPolygonOf('roundRect', W, H)!;
    expect(points).toHaveLength(28);
  });

  it('三角形 / 菱形 / 六边形的顶点数与 prst 几何一致', () => {
    expect(clipPolygonOf('triangle', W, H)).toHaveLength(3);
    expect(clipPolygonOf('diamond', W, H)).toHaveLength(4);
    expect(clipPolygonOf('hexagon', W, H)).toHaveLength(6);
    expect(clipPolygonOf('triangle', W, H)![0]).toEqual([W / 2, 0]);
    expect(clipPolygonOf('diamond', W, H)![2]).toEqual([W / 2, H]);
  });

  it('宽高为 0 时按 1px 兜底，不会产出 NaN 顶点', () => {
    const points = clipPolygonOf('hexagon', 0, 0)!;
    for (const [x, y] of points) {
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
    }
  });

  it('未知形状返回 null（调用方按矩形处理）', () => {
    expect(clipPolygonOf('star5' as ImageClipShape, W, H)).toBeNull();
  });
});

describe('isImageClipShape', () => {
  it('只认收录的 5 种 prst', () => {
    expect(isImageClipShape('ellipse')).toBe(true);
    expect(isImageClipShape('hexagon')).toBe(true);
    expect(isImageClipShape('star5')).toBe(false);
    expect(isImageClipShape(undefined)).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { wheelPixels, wheelStep } from './wheel';

/**
 * 滚轮语义：整页可见 → 翻页；放大超出视口 → 先页内滚动，到页边再翻页。
 * 只跑纯函数，不碰画布 / store。
 */

const page = (contentHeight: number, viewHeight: number, panY: number) => ({
  contentHeight,
  viewHeight,
  panY,
});

describe('画布滚轮：滚页还是翻页', () => {
  it('整页可见时滚轮直接翻页，不产生平移', () => {
    expect(wheelStep(page(400, 600, 0), 100)).toEqual({ kind: 'slide', direction: 1 });
    expect(wheelStep(page(400, 600, 0), -100)).toEqual({ kind: 'slide', direction: -1 });
  });

  it('适配后高度带小数、几乎铺满视口时仍算放得下', () => {
    expect(wheelStep(page(599.4, 600, 0), 100)).toEqual({ kind: 'slide', direction: 1 });
  });

  it('放大超出视口时先在页内滚动', () => {
    expect(wheelStep(page(1200, 600, 0), 100)).toEqual({ kind: 'pan', panY: -100 });
    expect(wheelStep(page(1200, 600, -300), -100)).toEqual({ kind: 'pan', panY: -200 });
  });

  it('页内滚动不会越过页边：余量不足时只滚到边缘', () => {
    expect(wheelStep(page(1200, 600, -550), 100)).toEqual({ kind: 'pan', panY: -600 });
    expect(wheelStep(page(1200, 600, -50), -100)).toEqual({ kind: 'pan', panY: 0 });
  });

  it('已经滚到页边，继续同向滚动才翻页', () => {
    // 页面高 1200、视口 600 → 底部是 panY = -600
    expect(wheelStep(page(1200, 600, -600), 100)).toEqual({ kind: 'slide', direction: 1 });
    expect(wheelStep(page(1200, 600, 0), -100)).toEqual({ kind: 'slide', direction: -1 });
  });
});

describe('滚轮增量换算', () => {
  it('像素 / 行 / 页三种 deltaMode 统一成像素', () => {
    expect(wheelPixels(3, 0, 600)).toBe(3);
    expect(wheelPixels(3, 1, 600)).toBe(48);
    expect(wheelPixels(1, 2, 600)).toBe(600);
    // 视口还没测量（0）时按页换算也不能得到 0，否则滚轮完全失效
    expect(wheelPixels(1, 2, 0)).toBe(1);
  });
});

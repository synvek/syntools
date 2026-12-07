/**
 * 画布滚轮语义（PowerPoint 式）。
 *
 * 原来的普通滚轮 = 平移画布：整页已经完整可见时，滚动没有任何"有用"的去处，只会把页面推出视口。
 * 现在按 PowerPoint 的直觉分两种情况：
 *
 * 1. 页面在某一轴放得下 → 滚轮没有可滚的余地，直接翻到下一页 / 上一页；
 * 2. 放大到超出视口 → 先在页内滚动，滚到页边后继续滚才翻页。
 *
 * 这里只做"该滚还是该翻"的纯判定，手势节流（一次连续滚动只翻一页）留在画布组件里。
 */

/** 判断"放得下"时的容差：适配比例常带小数，别把刚好铺满误判成有溢出 */
const OVERFLOW_TOLERANCE = 1;

/** 滚轮事件的像素增量：按行 / 按页上报的单位换算成像素，否则 Firefox 的一格滚轮几乎不动 */
export function wheelPixels(deltaY: number, deltaMode: number, viewHeight: number): number {
  if (deltaMode === 1) return deltaY * 16;
  if (deltaMode === 2) return deltaY * Math.max(1, viewHeight);
  return deltaY;
}

export type WheelStep =
  /** 页内滚动：把竖轴平移设为 panY */
  | { kind: 'pan'; panY: number }
  /** 翻页：1 = 下一页，-1 = 上一页 */
  | { kind: 'slide'; direction: 1 | -1 };

/**
 * 一次滚轮事件在竖轴上该做什么。
 *
 * `panY` 相对"页面居中"位置：0 是顶部对齐（或居中），负值向下滚。
 * 页面放得下时直接翻页；放大时先滚，滚不动（已到页边）才翻页。
 */
export function wheelStep(
  page: { contentHeight: number; viewHeight: number; panY: number },
  deltaY: number,
): WheelStep {
  const direction: 1 | -1 = deltaY > 0 ? 1 : -1;
  const overflow = page.contentHeight - page.viewHeight;
  if (overflow <= OVERFLOW_TOLERANCE) return { kind: 'slide', direction };

  const next = Math.min(0, Math.max(-overflow, page.panY - deltaY));
  if (next !== page.panY) return { kind: 'pan', panY: next };
  return { kind: 'slide', direction };
}

import { describe, expect, it } from 'vitest';
import type { Slide } from './types';
import {
  firstVisibleIndex,
  nextVisibleIndex,
  visibleSlideIndexes,
  visibleSlidePosition,
} from './slides';

function deck(hidden: boolean[]): Slide[] {
  return hidden.map((isHidden, index) => ({
    id: `slide-${index}`,
    elements: [],
    ...(isHidden ? { hidden: true } : {}),
  }));
}

describe('隐藏页导航', () => {
  it('列出可见页，跳过隐藏页', () => {
    expect(visibleSlideIndexes(deck([false, true, false, false]))).toEqual([0, 2, 3]);
    expect(visibleSlideIndexes(deck([false, false]))).toEqual([0, 1]);
  });

  it('向后跳过连续隐藏页，到尾页后回卷', () => {
    const slides = deck([false, true, true, false]);
    expect(nextVisibleIndex(slides, 0, 1)).toBe(3);
    // 回卷是函数语义；放映时调用方用 `target > current` 判断停在尾页
    expect(nextVisibleIndex(slides, 3, 1)).toBe(0);
  });

  it('向前跳过隐藏页，到首页后回卷', () => {
    const slides = deck([false, true, false]);
    expect(nextVisibleIndex(slides, 2, -1)).toBe(0);
    expect(nextVisibleIndex(slides, 0, -1)).toBe(2);
  });

  it('全部隐藏时返回 -1', () => {
    expect(nextVisibleIndex(deck([true, true]), 0, 1)).toBe(-1);
    expect(firstVisibleIndex(deck([true]))).toBe(-1);
  });

  it('从隐藏页出发时找行进方向上的第一个可见页', () => {
    const slides = deck([false, true, false]);
    expect(nextVisibleIndex(slides, 1, 1)).toBe(2);
    expect(nextVisibleIndex(slides, 1, -1)).toBe(0);
  });

  it('末尾隐藏时向前回退到最后一个可见页', () => {
    const slides = deck([false, false, true]);
    expect(nextVisibleIndex(slides, 2, -1)).toBe(1);
  });

  it('可见序号用于放映计数器', () => {
    const slides = deck([false, true, false]);
    expect(visibleSlidePosition(slides, 0)).toBe(1);
    expect(visibleSlidePosition(slides, 2)).toBe(2);
    expect(visibleSlidePosition(slides, 1)).toBe(0);
  });

  it('空文档不崩', () => {
    expect(visibleSlideIndexes([])).toEqual([]);
    expect(firstVisibleIndex([])).toBe(-1);
    expect(nextVisibleIndex([], 0, 1)).toBe(-1);
  });
});

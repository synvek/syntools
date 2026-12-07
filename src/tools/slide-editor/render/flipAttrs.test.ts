import { describe, expect, it } from 'vitest';
import { createDoc, createShapeElement } from '../model/factory';
import type { ShapeElement } from '../model/types';
import { flipAttrs } from './flip';

/**
 * `a:xfrm@flipH/flipV` 的渲染实现。
 *
 * Konva 的 `scaleX: -1` 绕节点原点镜像，元素会画到自己框体的**左侧**（与邻居重叠）；
 * PowerPoint 保持包围盒、只在框内翻转，所以必须配 `offsetX/offsetY`。
 */

function shape(): ShapeElement {
  return createShapeElement(createDoc(), { kind: 'rect', prst: 'rect' }) as ShapeElement;
}

describe('flipAttrs', () => {
  it('未翻转时是恒等变换', () => {
    expect(flipAttrs(shape())).toEqual({ scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 });
  });

  it('水平翻转把镜像点移到框体右边缘（内容留在框内）', () => {
    const element = shape();
    element.width = 320;
    element.height = 180;
    element.flipX = true;

    const attrs = flipAttrs(element);
    expect(attrs.scaleX).toBe(-1);
    expect(attrs.offsetX).toBe(320);
    expect(attrs.scaleY).toBe(1);
    expect(attrs.offsetY).toBe(0);
  });

  it('双向翻转同时移动两个偏移', () => {
    const element = shape();
    element.width = 320;
    element.height = 180;
    element.flipX = true;
    element.flipY = true;

    expect(flipAttrs(element)).toEqual({ scaleX: -1, scaleY: -1, offsetX: 320, offsetY: 180 });
  });
});

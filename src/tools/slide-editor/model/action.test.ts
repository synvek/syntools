import { describe, expect, it } from 'vitest';
import {
  actionOf,
  actionPatch,
  actionTypeOf,
  countElementActions,
  ELEMENT_ACTION_TYPES,
} from './action';
import { createDoc, createShapeElement } from './factory';
import type { GroupElement, SlideElement } from './types';

/** M2-6：动作的统一解析与旧字段兼容 */

describe('actionOf', () => {
  it('新字段优先于两个旧字段', () => {
    expect(
      actionOf({
        action: { type: 'next' },
        linkToSlideId: 'slide-2',
        hyperlink: 'https://old.example',
      }),
    ).toEqual({ type: 'next' });
  });

  it('没有 action 时按 linkToSlideId → hyperlink 兜底', () => {
    expect(actionOf({ linkToSlideId: 'slide-3', hyperlink: 'https://x' })).toEqual({
      type: 'slide',
      slideId: 'slide-3',
    });
    expect(actionOf({ hyperlink: ' https://x ' })).toEqual({ type: 'url', url: 'https://x' });
    expect(actionOf({ hyperlink: '   ' })).toBeUndefined();
    expect(actionOf(undefined)).toBeUndefined();
  });

  it('actionTypeOf 把"无动作"表示为 none', () => {
    expect(actionTypeOf({})).toBe('none');
    expect(actionTypeOf({ action: { type: 'playMedia', mediaId: 'm1' } })).toBe('playMedia');
  });
});

describe('actionPatch', () => {
  it('写动作时清掉旧字段，避免"改成无"又被旧值生效回来', () => {
    const patch = actionPatch(undefined);
    expect(patch.action).toBeUndefined();
    expect(patch).toHaveProperty('hyperlink', undefined);
    expect(patch).toHaveProperty('linkToSlideId', undefined);
  });
});

describe('countElementActions', () => {
  it('统计含组内元素的指定动作', () => {
    const doc = createDoc('action');
    const a = createShapeElement(doc, { kind: 'rect', prst: 'rect' });
    const b = createShapeElement(doc, { kind: 'rect', prst: 'rect' });
    const c = createShapeElement(doc, { kind: 'rect', prst: 'rect' });
    a.action = { type: 'playMedia', mediaId: 'm1' };
    b.action = { type: 'playMedia', mediaId: 'm2' };
    c.action = { type: 'next' };

    const group: GroupElement = {
      id: 'group-1',
      type: 'group',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      children: [b],
    };
    const elements = [a, group, c] as SlideElement[];

    expect(countElementActions(elements, 'playMedia')).toBe(2);
    expect(countElementActions(elements, 'next')).toBe(1);
    expect(countElementActions(elements, 'slide')).toBe(0);
  });
});

describe('ELEMENT_ACTION_TYPES', () => {
  it('包含"无动作"与所有可导出/可放映的类型', () => {
    expect([...ELEMENT_ACTION_TYPES]).toEqual([
      'none',
      'url',
      'slide',
      'first',
      'prev',
      'next',
      'last',
      'playMedia',
    ]);
  });
});

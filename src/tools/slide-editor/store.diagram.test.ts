import { beforeEach, describe, expect, it } from 'vitest';
import { createDoc, createShapeElement } from './model/factory';
import type { AnimationStep, SlideElement } from './model/types';
import { useSlideStore } from './store';

/** M2-7：占位框 → 图示组合（替换 / 撤销 / 报告计数 / 动画改指） */

function reset(): void {
  useSlideStore.setState({
    doc: createDoc('diagram'),
    slideIndex: 0,
    selection: [],
    past: [],
    future: [],
    report: null,
    pathEditId: null,
    activePathNode: null,
    groupPath: [],
    viewMode: 'normal',
    masterKind: 'master',
    masterIndex: 0,
  });
}

function placeholder(x = 100, y = 60, width = 400, height = 200): SlideElement {
  return {
    id: 'ph_1',
    type: 'placeholder',
    x,
    y,
    width,
    height,
    sourceKind: 'diagram',
    label: 'SmartArt',
  };
}

function elements(): SlideElement[] {
  return useSlideStore.getState().doc.slides[0].elements;
}

function addPlaceholder(): string {
  const element = placeholder();
  useSlideStore.getState().addElement(element);
  return element.id;
}

describe('占位框转图示', () => {
  beforeEach(reset);

  it('替换成组合，位置尺寸沿用占位框并选中新组合', () => {
    const id = addPlaceholder();
    const ok = useSlideStore.getState().replacePlaceholderWithDiagram(id, 'cycle');

    expect(ok).toBe(true);
    const list = elements();
    expect(list).toHaveLength(1);
    const group = list[0];
    expect(group.type).toBe('group');
    expect(group.id).not.toBe(id);
    expect([group.x, group.y, group.width, group.height]).toEqual([100, 60, 400, 200]);
    expect(useSlideStore.getState().selection).toEqual([group.id]);
  });

  it('一步撤销就能拿回原占位框', () => {
    const id = addPlaceholder();
    useSlideStore.getState().replacePlaceholderWithDiagram(id, 'matrix');
    expect(elements()[0].type).toBe('group');

    useSlideStore.getState().undo();

    expect(elements()).toHaveLength(1);
    expect(elements()[0].type).toBe('placeholder');
    expect(elements()[0].id).toBe(id);
  });

  it('导入报告里的占位计数同步减一（不会减成负数）', () => {
    const id = addPlaceholder();
    useSlideStore.setState({ report: { placeholders: 2, skipped: [] } });

    useSlideStore.getState().replacePlaceholderWithDiagram(id, 'process');
    expect(useSlideStore.getState().report?.placeholders).toBe(1);

    // 计数已经是 0 时再替换一次，不能变成 -1
    useSlideStore.setState({ report: { placeholders: 0, skipped: [] } });
    useSlideStore.getState().addElement({ ...placeholder(), id: 'ph_2' });
    useSlideStore.getState().replacePlaceholderWithDiagram('ph_2', 'list');
    expect(useSlideStore.getState().report?.placeholders).toBe(0);
  });

  it('非占位框返回 false 且不改动文档', () => {
    const shape = createShapeElement(useSlideStore.getState().doc, { kind: 'rect', prst: 'rect' });
    useSlideStore.getState().addElement(shape);
    const before = elements();

    const ok = useSlideStore.getState().replacePlaceholderWithDiagram(shape.id, 'process');

    expect(ok).toBe(false);
    expect(elements()).toBe(before);
  });

  it('原先锚在占位框上的动画步骤改指新组合', () => {
    const id = addPlaceholder();
    const steps: AnimationStep[] = [
      { id: 'a1', elementId: id, effect: 'fadeIn', duration: 500, delay: 0, trigger: 'onClick' },
    ];
    useSlideStore.getState().updateSlide({ animations: steps });

    useSlideStore.getState().replacePlaceholderWithDiagram(id, 'hierarchy');

    const groupId = elements()[0].id;
    const animations = useSlideStore.getState().doc.slides[0].animations ?? [];
    expect(animations).toHaveLength(1);
    expect(animations[0].elementId).toBe(groupId);
  });
});

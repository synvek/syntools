import { describe, expect, it } from 'vitest';
import { buildDiagram, DIAGRAM_TEMPLATES, type DiagramTemplateId } from './diagram';
import { createDoc } from './factory';
import type { SlideElement } from './types';

/** M2-7: 占位框 → 图示组合模板 */

const doc = createDoc('diagram');
const box = { x: 120, y: 80, width: 480, height: 240 };

function walk(elements: SlideElement[]): SlideElement[] {
  return elements.flatMap((element) =>
    element.type === 'group' ? [element, ...walk(element.children)] : [element],
  );
}

function textOf(element: SlideElement): string {
  if (element.type !== 'shape' && element.type !== 'text') return '';
  return (element.body?.paragraphs ?? [])
    .flatMap((paragraph) => paragraph.runs.map((run) => run.text))
    .join('');
}

describe('图示模板', () => {
  it('6 套模板的 id 与文案键都唯一', () => {
    expect(DIAGRAM_TEMPLATES).toHaveLength(6);
    expect(new Set(DIAGRAM_TEMPLATES.map((item) => item.id)).size).toBe(6);
    expect(new Set(DIAGRAM_TEMPLATES.map((item) => item.labelKey)).size).toBe(6);
  });

  it('每套模板都生成组合，且沿用占位框的位置与尺寸', () => {
    for (const template of DIAGRAM_TEMPLATES) {
      const group = buildDiagram(doc, template.id, box);
      expect(group.type).toBe('group');
      expect(group.x).toBe(box.x);
      expect(group.y).toBe(box.y);
      expect(group.width).toBe(box.width);
      expect(group.height).toBe(box.height);
      expect(group.children.length).toBeGreaterThanOrEqual(3);
    }
  });

  it('子元素全部落在组合边界内，不越界也不为负', () => {
    for (const template of DIAGRAM_TEMPLATES) {
      const group = buildDiagram(doc, template.id, box);
      for (const child of group.children) {
        expect(child.x).toBeGreaterThanOrEqual(0);
        expect(child.y).toBeGreaterThanOrEqual(0);
        expect(child.x + child.width).toBeLessThanOrEqual(group.width);
        expect(child.y + child.height).toBeLessThanOrEqual(group.height);
        expect(child.width).toBeGreaterThan(0);
        expect(child.height).toBeGreaterThan(0);
      }
    }
  });

  it('子元素 id 全局唯一（组合/取消组合后不会撞 id）', () => {
    const ids = DIAGRAM_TEMPLATES.flatMap((template) =>
      walk(buildDiagram(doc, template.id, box).children).map((element) => element.id),
    );
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('只生成可导出的类型，且每套都带可编辑文字', () => {
    for (const template of DIAGRAM_TEMPLATES) {
      const children = walk(buildDiagram(doc, template.id, box).children);
      for (const child of children) {
        expect(['shape', 'text', 'icon']).toContain(child.type);
      }
      expect(children.some((child) => textOf(child).length > 0)).toBe(true);
    }
  });

  it('极小占位框也有下限尺寸，不会产出 0 宽高', () => {
    const tiny: DiagramTemplateId[] = DIAGRAM_TEMPLATES.map((item) => item.id);
    for (const id of tiny) {
      const group = buildDiagram(doc, id, { x: 0, y: 0, width: 4, height: 3 });
      expect(group.width).toBeGreaterThan(0);
      expect(group.height).toBeGreaterThan(0);
      for (const child of group.children) expect(child.width).toBeGreaterThan(0);
    }
  });
});

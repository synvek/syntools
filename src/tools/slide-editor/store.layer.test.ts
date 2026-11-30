import { beforeEach, describe, expect, it } from 'vitest';
import { createDoc, createShapeElement } from './model/factory';
import { elementLabel } from './ui/elementLabel';
import { useSlideStore } from './store';

/** M1-3 ⌘-drag copy and M1-4 selection-pane bulk operations */

function reset(): void {
  useSlideStore.setState({
    doc: createDoc('layers'),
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

function addRect(x: number, y: number): string {
  const element = createShapeElement(useSlideStore.getState().doc, {
    kind: 'rect',
    prst: 'rect',
  });
  element.x = x;
  element.y = y;
  element.width = 50;
  element.height = 40;
  useSlideStore.getState().addElement(element);
  return element.id;
}

function elements() {
  return useSlideStore.getState().doc.slides[0].elements;
}

const t = (key: string) => key;

describe('⌘ 拖动复制', () => {
  beforeEach(reset);

  it('副本回到拖动起点，原件留在落点', () => {
    const id = addRect(10, 10);
    // The original has already been dropped at its new position by onDragEnd
    useSlideStore.getState().patchElement(id, { x: 300, y: 200 });

    useSlideStore.getState().duplicateAtPositions([{ id, x: 10, y: 10 }]);

    expect(elements()).toHaveLength(2);
    const [original, copy] = elements();
    expect(original.id).toBe(id);
    expect(original.x).toBe(300);
    expect(copy.id).not.toBe(id);
    expect(copy.x).toBe(10);
    expect(copy.y).toBe(10);
  });

  it('整次复制只占一步撤销', () => {
    const id = addRect(10, 10);
    const before = useSlideStore.getState().past.length;

    useSlideStore.getState().duplicateAtPositions([{ id, x: 10, y: 10 }]);
    expect(useSlideStore.getState().past.length).toBe(before + 1);

    useSlideStore.getState().undo();
    expect(elements()).toHaveLength(1);
  });

  it('源元素已不存在时跳过而不是抛错', () => {
    addRect(0, 0);
    useSlideStore.getState().duplicateAtPositions([{ id: 'gone', x: 1, y: 1 }]);
    expect(elements()).toHaveLength(1);
  });
});

describe('选择窗格批量操作', () => {
  beforeEach(reset);

  it('全部显示 / 锁定，且不改动当前选中', () => {
    const first = addRect(0, 0);
    addRect(120, 0);
    useSlideStore.getState().select([first]);

    useSlideStore.getState().patchAllElements({ visible: true, locked: true });

    expect(elements().every((element) => element.locked)).toBe(true);
    expect(elements().every((element) => element.visible !== false)).toBe(true);
    expect(useSlideStore.getState().selection).toEqual([first]);
  });

  it('批量操作只占一步撤销', () => {
    addRect(0, 0);
    addRect(120, 0);
    const before = useSlideStore.getState().past.length;

    useSlideStore.getState().patchAllElements({ locked: true });
    expect(useSlideStore.getState().past.length).toBe(before + 1);

    useSlideStore.getState().undo();
    expect(elements().every((element) => !element.locked)).toBe(true);
  });

  it('空幻灯片不产生撤销步', () => {
    const before = useSlideStore.getState().past.length;
    useSlideStore.getState().patchAllElements({ locked: true });
    expect(useSlideStore.getState().past.length).toBe(before);
  });
});

describe('元素命名', () => {
  beforeEach(reset);

  it('自定义名字优先于内容与类型名', () => {
    const id = addRect(0, 0);
    const fallback = elementLabel(
      elements().find((element) => element.id === id)!,
      t,
    );

    useSlideStore.getState().patchElement(id, { name: 'Hero shape' });

    expect(
      elementLabel(
        elements().find((element) => element.id === id)!,
        t,
      ),
    ).toBe('Hero shape');
    expect(fallback).not.toBe('Hero shape');
  });

  it('清空名字后回到类型名', () => {
    const id = addRect(0, 0);
    useSlideStore.getState().patchElement(id, { name: 'Temp' });
    useSlideStore.getState().patchElement(id, { name: undefined });

    expect(
      elementLabel(
        elements().find((element) => element.id === id)!,
        t,
      ),
    ).not.toBe('Temp');
  });
});

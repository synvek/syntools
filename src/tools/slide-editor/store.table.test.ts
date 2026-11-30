import { beforeEach, describe, expect, it } from 'vitest';
import { createDoc, createTableElement } from './model/factory';
import type { TableElement } from './model/types';
import { useSlideStore } from './store';

/** Table merge / split, including the vertical merge added in M2-3 */

function reset(): void {
  useSlideStore.setState({
    doc: createDoc('table'),
    slideIndex: 0,
    selection: [],
    past: [],
    future: [],
    report: null,
    pathEditId: null,
    activePathNode: null,
    groupPath: [],
    activeCell: null,
    viewMode: 'normal',
    masterKind: 'master',
    masterIndex: 0,
  });
}

function setup(): string {
  const store = useSlideStore.getState();
  const table = createTableElement(store.doc, 3, 3);
  store.addElement(table);
  useSlideStore.getState().select([table.id]);
  return table.id;
}

function tableOf(id: string): TableElement {
  const elements = useSlideStore.getState().doc.slides[0].elements;
  return elements.find((element) => element.id === id) as TableElement;
}

describe('表格纵向合并', () => {
  beforeEach(reset);

  it('增加 rowSpan 并覆盖下方格', () => {
    const id = setup();
    useSlideStore.getState().setActiveCell({ row: 0, col: 0 });

    useSlideStore.getState().mergeCellDown();

    const table = tableOf(id);
    expect(table.rows[0][0].rowSpan).toBe(2);
    expect(table.rows[1][0].covered).toBe(true);
    expect(table.rows[1][0].coveredBy).toBe('v');
  });

  it('拆分还原纵向合并', () => {
    const id = setup();
    useSlideStore.getState().setActiveCell({ row: 0, col: 0 });
    useSlideStore.getState().mergeCellDown();

    useSlideStore.getState().splitCell();

    const table = tableOf(id);
    expect(table.rows[0][0].rowSpan).toBeUndefined();
    expect(table.rows[1][0].covered).toBeUndefined();
  });

  it('最后一行不能向下合并，也不产生撤销步', () => {
    const id = setup();
    useSlideStore.getState().setActiveCell({ row: 2, col: 0 });
    const before = useSlideStore.getState().past.length;

    useSlideStore.getState().mergeCellDown();

    expect(tableOf(id).rows[2][0].rowSpan).toBeUndefined();
    expect(useSlideStore.getState().past.length).toBe(before);
  });

  it('已横向合并的块向下合并时覆盖整块宽度', () => {
    const id = setup();
    useSlideStore.getState().setActiveCell({ row: 0, col: 0 });
    useSlideStore.getState().mergeCellRight();

    useSlideStore.getState().mergeCellDown();

    const table = tableOf(id);
    expect(table.rows[0][0].colSpan).toBe(2);
    expect(table.rows[0][0].rowSpan).toBe(2);
    expect(table.rows[1][0].covered).toBe(true);
    expect(table.rows[1][1].covered).toBe(true);
  });

  it('拆分同时解除横向与纵向覆盖', () => {
    const id = setup();
    useSlideStore.getState().setActiveCell({ row: 0, col: 0 });
    useSlideStore.getState().mergeCellRight();
    useSlideStore.getState().mergeCellDown();

    useSlideStore.getState().splitCell();

    const table = tableOf(id);
    expect(table.rows[0][0].colSpan).toBeUndefined();
    expect(table.rows[0][0].rowSpan).toBeUndefined();
    expect(table.rows[0][1].covered).toBeUndefined();
    expect(table.rows[1][0].covered).toBeUndefined();
    expect(table.rows[1][1].covered).toBeUndefined();
  });

  it('下方格已被覆盖时不再合并', () => {
    const id = setup();
    useSlideStore.getState().setActiveCell({ row: 0, col: 0 });
    useSlideStore.getState().mergeCellDown();
    // Merging the covered cell below would produce an invalid block
    useSlideStore.getState().setActiveCell({ row: 1, col: 0 });

    useSlideStore.getState().mergeCellDown();

    expect(tableOf(id).rows[3]?.[0]).toBeUndefined();
    expect(tableOf(id).rows[0][0].rowSpan).toBe(2);
  });
});

describe('表格样式与逐边边框（M2-3）', () => {
  beforeEach(reset);

  it('套用样式：写入 style / 边框色，并清掉单元格上的显式填充', () => {
    const id = setup();
    useSlideStore.getState().patchTableCell(0, 0, { fill: '#FF0000' });

    useSlideStore.getState().setTableStyle('accent');

    const table = tableOf(id);
    expect(table.style).toBe('accent');
    expect(table.borderColor).toBe('#8EA9DB');
    expect(table.rows[0][0].fill).toBeUndefined();
  });

  it('套用样式一步撤销就回到原样', () => {
    const id = setup();
    useSlideStore.getState().setTableStyle('dark');
    expect(tableOf(id).style).toBe('dark');

    useSlideStore.getState().undo();

    expect(tableOf(id).style).toBeUndefined();
  });

  it('切换边框：默认 → 无 → 默认', () => {
    const id = setup();
    useSlideStore.getState().setActiveCell({ row: 1, col: 1 });

    useSlideStore.getState().toggleCellBorder('left');
    expect(tableOf(id).rows[1][1].borders?.left).toBeNull();

    useSlideStore.getState().toggleCellBorder('left');
    expect(tableOf(id).rows[1][1].borders?.left).toBeUndefined();
  });

  it('没有活动单元格时不产生改动', () => {
    const id = setup();
    const before = tableOf(id);

    useSlideStore.getState().toggleCellBorder('top');

    expect(tableOf(id)).toBe(before);
  });

  it('样式对整个表格生效，不影响其它元素', () => {
    const id = setup();
    const store = useSlideStore.getState();
    const other = createTableElement(store.doc, 2, 2);
    store.addElement(other);
    useSlideStore.getState().select([id]);

    useSlideStore.getState().setTableStyle('grid');

    expect(tableOf(id).style).toBe('grid');
    expect(tableOf(other.id).style).toBeUndefined();
  });
});

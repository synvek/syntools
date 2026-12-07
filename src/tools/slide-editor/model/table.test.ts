import { describe, expect, it } from 'vitest';
import {
  TABLE_MIN_SIZE,
  columnOffsets,
  resizeTableColumns,
  resizeTableRows,
  rowOffsets,
  tableGridColumns,
} from './table';

/** M2-3：拖拽行列边界的计算（Konva 手柄只负责喂 delta） */

const table = { colWidths: [100, 120, 80], rowHeights: [40, 60, 50] };

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

describe('resizeTableColumns', () => {
  it('拖第 1 条边界：左列变宽、右列变窄，总宽不变', () => {
    const next = resizeTableColumns(table, 1, 20);
    expect(next).toEqual([120, 100, 80]);
    expect(sum(next!)).toBe(sum(table.colWidths));
  });

  it('反方向拖动同样受约束', () => {
    expect(resizeTableColumns(table, 2, -30)).toEqual([100, 90, 110]);
  });

  it('右列被压到最小尺寸时停住（不会出现负数宽度）', () => {
    const next = resizeTableColumns(table, 1, 1000);
    expect(next).toEqual([100 + (120 - TABLE_MIN_SIZE), TABLE_MIN_SIZE, 80]);
    expect(next![1]).toBe(TABLE_MIN_SIZE);
  });

  it('左列到最小尺寸时也停住', () => {
    const next = resizeTableColumns(table, 1, -1000);
    expect(next![0]).toBe(TABLE_MIN_SIZE);
  });

  it('越界或零位移返回 null（手柄据此回弹）', () => {
    expect(resizeTableColumns(table, 0, 10)).toBeNull();
    expect(resizeTableColumns(table, 3, 10)).toBeNull();
    expect(resizeTableColumns(table, 1, 0)).toBeNull();
    expect(resizeTableColumns(table, 1, Number.NaN)).toBeNull();
  });

  it('不改动入参数组', () => {
    const widths = [100, 120];
    resizeTableColumns({ colWidths: widths }, 1, 10);
    expect(widths).toEqual([100, 120]);
  });
});

describe('resizeTableRows', () => {
  it('行方向与列方向共用同一套约束', () => {
    expect(resizeTableRows(table, 1, 10)).toEqual([50, 50, 50]);
    expect(resizeTableRows(table, 1, 1000)![1]).toBe(TABLE_MIN_SIZE);
  });
});

describe('边界偏移', () => {
  it('返回每列/每行的起点，首项为 0', () => {
    expect(columnOffsets([100, 120, 80])).toEqual([0, 100, 220]);
    expect(rowOffsets([40, 60, 50])).toEqual([0, 40, 100]);
  });
});

describe('tableGridColumns：合并格的网格列', () => {
  it('hMerge 占位格不再占新列，右侧列紧贴合并区', () => {
    // 样本 pptx-04-table-chart 第 1 页：3 列，左上 2x2 合并
    const rows = [
      [
        { text: 'Merged', colSpan: 2, rowSpan: 2 },
        { text: '', covered: true, coveredBy: 'h' },
        { text: 'Top right' },
      ],
      [
        { text: '', colSpan: 2, covered: true, coveredBy: 'v' },
        { text: '', covered: true, coveredBy: 'h' },
        { text: 'Two rows down' },
      ],
    ] as const;
    expect(tableGridColumns(rows)).toEqual([
      [0, 2, 2],
      [0, 2, 2],
    ]);
  });

  it('vMerge 占位格照常占列，普通跨列累加', () => {
    const rows = [
      [{ text: 'a' }, { text: 'b', colSpan: 2 }],
      [{ text: 'c' }, { text: '', covered: true, coveredBy: 'v' }, { text: 'd' }],
    ] as const;
    expect(tableGridColumns(rows)).toEqual([
      [0, 1],
      [0, 1, 2],
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import { createDoc, createTableElement } from './factory';
import { TABLE_STYLES, applyTableStyle, edgeColorOf, tableStyleOf } from './tableStyle';

/** M2-3：表格配色方案与逐边边框 */

const doc = createDoc('table-style');

describe('表格样式表', () => {
  it('6 套样式的 id 与文案键都唯一', () => {
    expect(TABLE_STYLES).toHaveLength(6);
    expect(new Set(TABLE_STYLES.map((item) => item.id)).size).toBe(6);
    expect(new Set(TABLE_STYLES.map((item) => item.labelKey)).size).toBe(6);
  });

  it('缺省与未知 id 都落到默认样式（导入的旧文档没有 style 字段）', () => {
    expect(tableStyleOf(undefined).id).toBe('office');
    expect(tableStyleOf('bogus' as never).id).toBe('office');
  });

  it('每套样式都有完整色值，不会渲染出 undefined 颜色', () => {
    for (const style of TABLE_STYLES) {
      for (const value of [
        style.headerFill,
        style.bandFill,
        style.bodyFill,
        style.borderColor,
        style.headerColor,
        style.bodyColor,
      ]) {
        expect(value).toMatch(/^#[0-9A-Fa-f]{6}$/);
      }
    }
  });
});

describe('applyTableStyle', () => {
  it('写入 style / 边框色 / 斑马纹，并清掉单元格上的显式覆盖', () => {
    const table = createTableElement(doc, 3, 3);
    table.rows[0][0].fill = '#FF0000';
    table.rows[1][1].color = '#00FF00';
    table.rows[2][2].bold = false;
    table.rows[1][1].text = '甲';

    const next = applyTableStyle(table, 'dark');
    const style = tableStyleOf('dark');

    expect(next.style).toBe('dark');
    expect(next.headerRow).toBe(true);
    expect(next.bandRow).toBe(style.band);
    expect(next.borderColor).toBe(style.borderColor);
    expect(next.rows[0][0].fill).toBeUndefined();
    expect(next.rows[1][1].color).toBeUndefined();
    expect(next.rows[2][2].bold).toBeUndefined();
    // 文字与合并信息不能被样式清掉
    expect(next.rows[1][1].text).toBe('甲');
  });

  it('不改动原对象（撤销栈里存的是旧引用）', () => {
    const table = createTableElement(doc, 2, 2);
    applyTableStyle(table, 'accent');
    expect(table.style).toBeUndefined();
  });

  it('minimal / grid 不带斑马纹，其余带', () => {
    const table = createTableElement(doc, 3, 3);
    expect(applyTableStyle(table, 'minimal').bandRow).toBe(false);
    expect(applyTableStyle(table, 'grid').bandRow).toBe(false);
    expect(applyTableStyle(table, 'office').bandRow).toBe(true);
    expect(applyTableStyle(table, 'sand').bandRow).toBe(true);
  });
});

describe('edgeColorOf', () => {
  const table = createTableElement(doc, 2, 2);

  it('未设置时沿用表格边框色', () => {
    expect(edgeColorOf(table, {}, 'top')).toBe(table.borderColor);
  });

  it('显式 null 表示不画这条边', () => {
    expect(edgeColorOf(table, { borders: { left: null } }, 'left')).toBeNull();
  });

  it('显式颜色覆盖表格边框色', () => {
    expect(edgeColorOf(table, { borders: { right: '#FF0000' } }, 'right')).toBe('#FF0000');
  });

  it('空字符串视为未设置，回落到表格边框色', () => {
    expect(edgeColorOf(table, { borders: { bottom: '' } }, 'bottom')).toBe(table.borderColor);
  });
});

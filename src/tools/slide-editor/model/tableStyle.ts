import type { TableElement, TableStyleId } from './types';

/**
 * M2-3：表格配色方案。
 *
 * 模型里只存一个 `style` id，色值集中在下面这张表：
 * - 渲染（`render/nodes`）、导出（`pptx/write`）都从这里取色，屏幕与文件不会各写一套；
 * - 单元格上的 `fill` / `color` / `bold` 优先级更高，用于"只改这一格"；
 * - 导入的 pptx 没有这个概念，落到 `office`，此时每格都有显式 fill，样式字段只是兜底。
 *
 * 不做 `a:tblStyleId` 主题表引用：PowerPoint 的内置表样式 id 与主题绑定，跨主题打开会变色，
 * 而本工具的主题是自带的固定调色板，写死色值反而能让往返稳定。
 */

export interface TableStyleSpec {
  id: TableStyleId;
  /** `tools.slide.*` 下的文案键 */
  labelKey: string;
  headerFill: string;
  bandFill: string;
  bodyFill: string;
  borderColor: string;
  headerColor: string;
  bodyColor: string;
  /** 首行是否默认加粗 */
  headerBold: boolean;
  /** 样式是否默认开启斑马纹 */
  band: boolean;
}

export const TABLE_STYLES: readonly TableStyleSpec[] = [
  {
    id: 'office',
    labelKey: 'tableStyleOffice',
    headerFill: '#E7E6E6',
    bandFill: '#F2F2F2',
    bodyFill: '#FFFFFF',
    borderColor: '#BFBFBF',
    headerColor: '#000000',
    bodyColor: '#000000',
    headerBold: true,
    band: true,
  },
  {
    id: 'accent',
    labelKey: 'tableStyleAccent',
    headerFill: '#4472C4',
    bandFill: '#EAF1FB',
    bodyFill: '#FFFFFF',
    borderColor: '#8EA9DB',
    headerColor: '#FFFFFF',
    bodyColor: '#000000',
    headerBold: true,
    band: true,
  },
  {
    id: 'grid',
    labelKey: 'tableStyleGrid',
    headerFill: '#FFFFFF',
    bandFill: '#FFFFFF',
    bodyFill: '#FFFFFF',
    borderColor: '#404040',
    headerColor: '#000000',
    bodyColor: '#000000',
    headerBold: true,
    band: false,
  },
  {
    id: 'minimal',
    labelKey: 'tableStyleMinimal',
    headerFill: '#FFFFFF',
    bandFill: '#FFFFFF',
    bodyFill: '#FFFFFF',
    borderColor: '#D9D9D9',
    headerColor: '#000000',
    bodyColor: '#000000',
    headerBold: true,
    band: false,
  },
  {
    id: 'sand',
    labelKey: 'tableStyleSand',
    headerFill: '#E8D5C4',
    bandFill: '#F7F1EA',
    bodyFill: '#FFFFFF',
    borderColor: '#C9B39E',
    headerColor: '#4A3427',
    bodyColor: '#000000',
    headerBold: true,
    band: true,
  },
  {
    id: 'dark',
    labelKey: 'tableStyleDark',
    headerFill: '#111827',
    bandFill: '#273244',
    bodyFill: '#1F2937',
    borderColor: '#4B5563',
    headerColor: '#FFFFFF',
    bodyColor: '#F9FAFB',
    headerBold: true,
    band: true,
  },
];

const DEFAULT_STYLE = TABLE_STYLES[0];

/** 未知 / 缺省的 id 一律按默认样式处理（导入的旧文档没有 `style` 字段） */
export function tableStyleOf(id?: TableStyleId): TableStyleSpec {
  return TABLE_STYLES.find((item) => item.id === id) ?? DEFAULT_STYLE;
}

/**
 * 套用样式：清掉单元格上的显式填充 / 字色 / 加粗，否则用户之前手动改过的格子会"不跟着样式走"，
 * 看起来像样式没生效。文字、合并信息、逐边边框保留下来。
 */
export function applyTableStyle(element: TableElement, id: TableStyleId): TableElement {
  const style = tableStyleOf(id);
  return {
    ...element,
    style: style.id,
    headerRow: true,
    bandRow: style.band,
    borderColor: style.borderColor,
    rows: element.rows.map((row) =>
      row.map((cell) => ({ ...cell, fill: undefined, color: undefined, bold: undefined })),
    ),
  };
}

/** 单元格某条边的最终颜色；`null` = 不画 */
export function edgeColorOf(
  element: TableElement,
  cell: { borders?: Partial<Record<'top' | 'right' | 'bottom' | 'left', string | null>> },
  side: 'top' | 'right' | 'bottom' | 'left',
): string | null {
  const explicit = cell.borders?.[side];
  if (explicit === null) return null;
  if (typeof explicit === 'string' && explicit !== '') return explicit;
  return element.borderColor ?? tableStyleOf(element.style).borderColor;
}

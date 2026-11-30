import type { TableElement } from './types';

/**
 * M2-3（剩余）：拖拽调整行高 / 列宽的计算。
 *
 * 只做纯计算，Konva 手柄在 `render/adjustHandles.ts` 里当薄壳调用：
 * 拖动第 `boundary` 条边界时，把 delta 平分给左右两格（左加右减），整表总宽保持不变。
 * 任何一侧到最小尺寸就停住，返回 `null` 表示这次拖动无效（手柄据此回弹）。
 */

/** 拉伸时允许压到的最小行高 / 列宽（px），再小文字就完全放不下了 */
export const TABLE_MIN_SIZE = 24;

function resizeAxis(
  sizes: readonly number[],
  boundary: number,
  delta: number,
  min: number,
): number[] | null {
  // boundary = 1 表示"第 0 列与第 1 列之间"，所以必须在 [1, length-1] 内
  if (!Number.isFinite(delta) || boundary < 1 || boundary > sizes.length - 1) return null;
  const left = sizes[boundary - 1];
  const right = sizes[boundary];
  if (left === undefined || right === undefined) return null;
  // 左列不能小于 min，右列也不能小于 min，delta 因此被夹在两侧约束之间
  const clamped = Math.min(right - min, Math.max(min - left, delta));
  if (clamped === 0) return null;
  const next = [...sizes];
  next[boundary - 1] = left + clamped;
  next[boundary] = right - clamped;
  return next;
}

/** 拖动第 `boundary` 条列边界，返回新的 colWidths；无效拖动返回 null */
export function resizeTableColumns(
  element: Pick<TableElement, 'colWidths'>,
  boundary: number,
  delta: number,
  min = TABLE_MIN_SIZE,
): number[] | null {
  return resizeAxis(element.colWidths, boundary, delta, min);
}

/** 拖动第 `boundary` 条行边界，返回新的 rowHeights；无效拖动返回 null */
export function resizeTableRows(
  element: Pick<TableElement, 'rowHeights'>,
  boundary: number,
  delta: number,
  min = TABLE_MIN_SIZE,
): number[] | null {
  return resizeAxis(element.rowHeights, boundary, delta, min);
}

/** 列的左边界累加位置（相对表格原点），用于摆放手柄 */
export function columnOffsets(colWidths: readonly number[]): number[] {
  const offsets: number[] = [];
  let sum = 0;
  for (const width of colWidths) {
    offsets.push(sum);
    sum += width;
  }
  return offsets;
}

/** 行的上边界累加位置（相对表格原点），用于摆放手柄 */
export function rowOffsets(rowHeights: readonly number[]): number[] {
  const offsets: number[] = [];
  let sum = 0;
  for (const height of rowHeights) {
    offsets.push(sum);
    sum += height;
  }
  return offsets;
}

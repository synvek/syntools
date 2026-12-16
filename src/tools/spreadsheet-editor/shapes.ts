import { resolvePresetGeometry, shapeAdjustValues } from '../../core/drawing/shapeDefs';
import { shapePathD } from '../../core/drawing/svgPath';
import {
  applyStyleToAllRuns,
  normalizeRichTextRuns,
  runsFromText,
  type RichTextRun,
  type RichTextStyle,
} from '../../core/richText/runs';

/**
 * Floating shapes on a sheet (SHEET-02 / P4-SH0).
 *
 * Two coordinate systems exist and only one of them is the truth:
 * - **cell anchor** (`from`: row/col + pixel offsets) — what the file stores, what survives a
 *   reopen, and what Excel actually understands (`xdr:oneCellAnchor`);
 * - **pixels** — derived for the overlay renderer from the sheet's real column widths / row
 *   heights, because defaulting to a single column width (what the chart layer does) drifts as soon
 *   as the user resizes a column.
 */

export type SheetShapeTextAlign = 'left' | 'center' | 'right';

export interface SheetShapeConfig {
  id: string;
  /** DrawingML preset geometry name, shared with `core/drawing/SHAPE_DEFS` */
  prst: string;
  sheetId?: string;
  /** Top-left anchor: cell + pixel offset inside that cell — the persisted source of truth */
  from: { col: number; row: number; colOff: number; rowOff: number };
  width: number;
  height: number;
  rotation?: number;
  /** Adjustment handle values, 0~1 normalized (same contract as the slide/RTE shape layers) */
  adj?: Record<string, number>;
  fill: string;
  stroke: string;
  strokeWidth: number;
  /** Text inside the shape (one paragraph, one run style — the documented scope) */
  text?: string;
  /** Shape text run style; absent fields fall back to the defaults below */
  textSize?: number;
  textColor?: string;
  textBold?: boolean;
  textItalic?: boolean;
  textUnderline?: boolean;
  textStrike?: boolean;
  /** Rich text runs; when present they override the single-style text fields above */
  textRuns?: RichTextRun[];
  textAlign?: SheetShapeTextAlign;
  /** Stacking order, smaller is lower */
  z: number;
}

/** Only the geometry half of a sheet snapshot: enough to convert anchors and pixels */
export interface SheetLayout {
  defaultColumnWidth: number;
  defaultRowHeight: number;
  columnWidths: Record<string, number>;
  rowHeights: Record<string, number>;
}

export interface SheetLayoutSource {
  defaultColumnWidth?: number;
  defaultRowHeight?: number;
  columnData?: Record<string, { w?: number }>;
  rowData?: Record<string, { h?: number }>;
}

export const DEFAULT_COLUMN_WIDTH = 93;
export const DEFAULT_ROW_HEIGHT = 27;
export const DEFAULT_SHAPE_WIDTH = 180;
export const DEFAULT_SHAPE_HEIGHT = 100;

/** Colors offered to a freshly inserted shape (accent palette, not a theme reference) */
export const SHAPE_DEFAULT_FILL = '#4472C4';
export const SHAPE_DEFAULT_STROKE = '#2F5597';
export const DEFAULT_SHAPE_TEXT_SIZE = 14;
export const DEFAULT_SHAPE_TEXT_COLOR = '#FFFFFF';
export const DEFAULT_SHAPE_TEXT_ALIGN: SheetShapeTextAlign = 'center';

/** Base (whole-shape) text style; individual rich runs override fields on top of this */
export function shapeTextBaseStyle(shape: SheetShapeConfig): RichTextStyle {
  return {
    bold: shape.textBold ?? false,
    italic: shape.textItalic ?? false,
    underline: shape.textUnderline ?? false,
    strike: shape.textStrike ?? false,
    size: shape.textSize ?? DEFAULT_SHAPE_TEXT_SIZE,
    color: shape.textColor ?? DEFAULT_SHAPE_TEXT_COLOR,
  };
}

/** Materialize effective runs: rich runs when stored, otherwise the legacy single style */
export function shapeTextRuns(shape: SheetShapeConfig): RichTextRun[] {
  if (shape.textRuns && shape.textRuns.length > 0) {
    return normalizeRichTextRuns(shape.textRuns);
  }
  return runsFromText(shape.text ?? '', shapeTextBaseStyle(shape));
}

/**
 * Whole-shape text style patch (ribbon / panel controls): updates the base fields and, when the
 * shape already carries rich runs, applies the patch to every run so partial formatting isn't lost.
 */
export function shapeTextStylePatch(
  shape: SheetShapeConfig,
  patch: RichTextStyle,
): Partial<SheetShapeConfig> {
  const next: Partial<SheetShapeConfig> = {};
  if (patch.bold !== undefined) next.textBold = patch.bold;
  if (patch.italic !== undefined) next.textItalic = patch.italic;
  if (patch.underline !== undefined) next.textUnderline = patch.underline;
  if (patch.strike !== undefined) next.textStrike = patch.strike;
  if (patch.size !== undefined) next.textSize = patch.size;
  if (patch.color !== undefined) next.textColor = patch.color;
  if (shape.textRuns && shape.textRuns.length > 0) {
    next.textRuns = applyStyleToAllRuns(shapeTextRuns(shape), patch);
  }
  return next;
}

const clampInt = (value: number, min: number): number =>
  Number.isFinite(value) ? Math.max(min, Math.round(value)) : min;

const clampSize = (value: number, fallback: number): number =>
  Number.isFinite(value) ? Math.max(8, Math.round(value)) : fallback;

/** Snapshot sheet → the layout used for both rendering and export (one source, no drift) */
export function buildSheetLayout(sheet: SheetLayoutSource | undefined): SheetLayout {
  const columnWidths: Record<string, number> = {};
  const rowHeights: Record<string, number> = {};
  for (const [key, column] of Object.entries(sheet?.columnData ?? {})) {
    if (column?.w && column.w > 0) columnWidths[key] = column.w;
  }
  for (const [key, row] of Object.entries(sheet?.rowData ?? {})) {
    if (row?.h && row.h > 0) rowHeights[key] = row.h;
  }
  return {
    defaultColumnWidth: sheet?.defaultColumnWidth || DEFAULT_COLUMN_WIDTH,
    defaultRowHeight: sheet?.defaultRowHeight || DEFAULT_ROW_HEIGHT,
    columnWidths,
    rowHeights,
  };
}

export function columnWidthPx(layout: SheetLayout, column: number): number {
  return Math.max(1, layout.columnWidths[String(column)] ?? layout.defaultColumnWidth);
}

export function rowHeightPx(layout: SheetLayout, row: number): number {
  return Math.max(1, layout.rowHeights[String(row)] ?? layout.defaultRowHeight);
}

/** Left edge of a column in sheet content coordinates (px) */
export function columnLeftPx(layout: SheetLayout, column: number): number {
  let left = 0;
  for (let index = 0; index < column; index += 1) left += columnWidthPx(layout, index);
  return left;
}

/** Top edge of a row in sheet content coordinates (px) */
export function rowTopPx(layout: SheetLayout, row: number): number {
  let top = 0;
  for (let index = 0; index < row; index += 1) top += rowHeightPx(layout, index);
  return top;
}

/** Anchor → content pixels (top-left corner of the shape) */
export function anchorToPx(
  from: SheetShapeConfig['from'],
  layout: SheetLayout,
): { x: number; y: number } {
  const column = clampInt(from.col, 0);
  const row = clampInt(from.row, 0);
  return {
    x: columnLeftPx(layout, column) + Math.max(0, from.colOff),
    y: rowTopPx(layout, row) + Math.max(0, from.rowOff),
  };
}

/**
 * Content pixels → anchor.
 *
 * Walks rows/columns instead of dividing by a default size, so a shape dropped past a resized
 * column lands on the cell that is actually under the pointer. `limit` bounds the walk for
 * pathological coordinates (a click far outside the used range).
 */
export function pxToAnchor(
  x: number,
  y: number,
  layout: SheetLayout,
  limit = 4096,
): SheetShapeConfig['from'] {
  const targetX = Math.max(0, x);
  const targetY = Math.max(0, y);
  let col = 0;
  let left = 0;
  while (col < limit && left + columnWidthPx(layout, col) <= targetX) {
    left += columnWidthPx(layout, col);
    col += 1;
  }
  let row = 0;
  let top = 0;
  while (row < limit && top + rowHeightPx(layout, row) <= targetY) {
    top += rowHeightPx(layout, row);
    row += 1;
  }
  return {
    col,
    row,
    colOff: Math.round(targetX - left),
    rowOff: Math.round(targetY - top),
  };
}

/** Shape → content-space box, ready for an absolutely positioned overlay */
/**
 * 浮动对象的最小几何：形状与图片都只需要"锚点 + 像素尺寸"就能定位。
 * 手势计算因此可以共用一套纯函数，拖动/缩放两层不会各算一套而漂移。
 */
export interface FloatingBox {
  from: SheetShapeConfig['from'];
  width: number;
  height: number;
}

export type BoxHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export const BOX_HANDLES: readonly BoxHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export function shapeRect(
  shape: FloatingBox,
  layout: SheetLayout,
): { x: number; y: number; width: number; height: number } {
  const { x, y } = anchorToPx(shape.from, layout);
  return {
    x,
    y,
    width: clampSize(shape.width, DEFAULT_SHAPE_WIDTH),
    height: clampSize(shape.height, DEFAULT_SHAPE_HEIGHT),
  };
}

/**
 * Where the grid content sits inside the tool container (P4-SH6).
 *
 * The overlay is a sibling of Univer's canvas, but the grid's content origin is *not* the container's
 * top-left: the ribbon, the formula bar, the row header and the column header all sit above/left of
 * cell A1. `originX` / `originY` carry that offset (already multiplied by `zoom`), and
 * `scrollX` / `scrollY` are the content pixels the viewport has scrolled away, so
 *
 * `screen = origin + (content - scroll) * zoom`
 *
 * A shape keeps its **content** position (the cell anchor); only this projection changes on scroll.
 */
export interface SheetViewport {
  originX: number;
  originY: number;
  scrollX: number;
  scrollY: number;
  zoom: number;
  /** Grid area size in container px; 0 when it cannot be measured (clipping is then skipped) */
  width: number;
  height: number;
}

/** Used until Univer reports its viewport (and as the fallback when the internals are unavailable) */
export const DEFAULT_SHEET_VIEWPORT: SheetViewport = {
  originX: 0,
  originY: 0,
  scrollX: 0,
  scrollY: 0,
  zoom: 1,
  width: 0,
  height: 0,
};

/** Bad zoom (0 / NaN) would collapse every shape onto the origin, so it degrades to 1 */
export function viewportZoom(viewport: SheetViewport): number {
  return Number.isFinite(viewport.zoom) && viewport.zoom > 0 ? viewport.zoom : 1;
}

/** Content-space box → overlay-space box (left/top/width/height in container CSS px) */
export function shapeScreenRect(
  shape: FloatingBox,
  layout: SheetLayout,
  viewport: SheetViewport,
): { left: number; top: number; width: number; height: number } {
  const rect = shapeRect(shape, layout);
  const zoom = viewportZoom(viewport);
  return {
    left: viewport.originX + (rect.x - viewport.scrollX) * zoom,
    top: viewport.originY + (rect.y - viewport.scrollY) * zoom,
    width: rect.width * zoom,
    height: rect.height * zoom,
  };
}

/**
 * 轮廓坐标 → 内容坐标（`shapeScreenRect` 的逆运算）。
 * 拖拽绘制要用它把鼠标落点换算成单元格锚点，否则画出来的形状会随滚动/缩放漂移。
 */
export function screenPointToContent(
  x: number,
  y: number,
  viewport: SheetViewport,
): { x: number; y: number } {
  const zoom = viewportZoom(viewport);
  return {
    x: (x - viewport.originX) / zoom + viewport.scrollX,
    y: (y - viewport.originY) / zoom + viewport.scrollY,
  };
}

/** Screen (pointer) delta → content delta: zoom scales everything the user drags */
export function screenDeltaToContent(
  deltaX: number,
  deltaY: number,
  viewport: SheetViewport,
): { x: number; y: number } {
  const zoom = viewportZoom(viewport);
  return { x: deltaX / zoom, y: deltaY / zoom };
}

/**
 * Content-space area currently visible in the overlay.
 *
 * Clamping a drag against this keeps the shape reachable: the previous bounds ignored the scroll
 * offset, so on a scrolled sheet the limit sat somewhere off-screen.
 */
export function contentVisibleBox(
  viewport: SheetViewport,
  bounds: { width: number; height: number },
): { minX: number; minY: number; maxX: number; maxY: number } {
  const zoom = viewportZoom(viewport);
  return {
    minX: viewport.scrollX - viewport.originX / zoom,
    minY: viewport.scrollY - viewport.originY / zoom,
    maxX: viewport.scrollX + (bounds.width - viewport.originX) / zoom,
    maxY: viewport.scrollY + (bounds.height - viewport.originY) / zoom,
  };
}

/* ------------------------- 浮动对象的手势计算（形状 / 图片共用） ------------------------- */

/** 拖动：目标左上角（内容坐标）夹在可见区里，再换算回单元格锚点 */
export function dragBoxAnchor(
  box: FloatingBox,
  targetLeft: number,
  targetTop: number,
  layout: SheetLayout,
  viewport: SheetViewport,
  bounds: { width: number; height: number },
): SheetShapeConfig['from'] {
  const visible = contentVisibleBox(viewport, bounds);
  const minX = Math.max(0, visible.minX);
  const minY = Math.max(0, visible.minY);
  const maxX = Math.max(minX, visible.maxX - box.width);
  const maxY = Math.max(minY, visible.maxY - box.height);
  const x = Math.min(Math.max(targetLeft, minX), Math.max(minX, maxX));
  const y = Math.min(Math.max(targetTop, minY), Math.max(minY, maxY));
  return pxToAnchor(Math.round(x), Math.round(y), layout);
}

/**
 * 缩放：只动被拖的方向；拖 w/n 手柄时左上角跟着移动，所以锚点也要重算。
 * `originLeft/Top` 是手势开始时的内容坐标，`delta` 是累计内容位移。
 */
export function resizeBoxPatch(
  box: FloatingBox,
  handle: BoxHandle,
  originLeft: number,
  originTop: number,
  delta: { x: number; y: number },
  layout: SheetLayout,
  minSize = 24,
): { width: number; height: number; from: SheetShapeConfig['from'] } {
  const west = handle.includes('w');
  const east = handle.includes('e');
  const north = handle.includes('n');
  const south = handle.includes('s');

  const width = east
    ? Math.max(minSize, Math.round(box.width + delta.x))
    : west
      ? Math.max(minSize, Math.round(box.width - delta.x))
      : box.width;
  const height = south
    ? Math.max(minSize, Math.round(box.height + delta.y))
    : north
      ? Math.max(minSize, Math.round(box.height - delta.y))
      : box.height;

  const nextLeft = west ? originLeft + (box.width - width) : originLeft;
  const nextTop = north ? originTop + (box.height - height) : originTop;
  const from =
    west || north
      ? pxToAnchor(Math.max(0, Math.round(nextLeft)), Math.max(0, Math.round(nextTop)), layout)
      : box.from;
  return { width, height, from };
}

/**
 * CSS clip for the shape layer, so a scrolled shape cannot paint over the ribbon / formula bar.
 *
 * `null` when the grid area has not been measured yet — an empty clip would hide every shape, which
 * is a much worse failure than a few frames of overdraw.
 */
export function shapeLayerClip(
  viewport: SheetViewport,
  bounds: { width: number; height: number },
): string | null {
  if (viewport.width <= 0 || viewport.height <= 0) return null;
  const right = Math.max(0, bounds.width - (viewport.originX + viewport.width));
  const bottom = Math.max(0, bounds.height - (viewport.originY + viewport.height));
  return `inset(${Math.max(0, viewport.originY)}px ${right}px ${bottom}px ${Math.max(0, viewport.originX)}px)`;
}

/** SVG path for the shape at its own size (rotation is applied by the caller) */
export function shapePath(
  shape: Pick<SheetShapeConfig, 'prst' | 'adj' | 'width' | 'height'>,
): string {
  const geometry = resolvePresetGeometry(shape.prst, shape.adj);
  return shapePathD(geometry, shape.width, shape.height);
}

/** Adjustment handles this preset exposes (empty for most shapes) */
export function shapeAdjustHandles(prst: string): { name: string; defaultValue: number }[] {
  const values = shapeAdjustValues({ prst });
  return Object.entries(values).map(([name, defaultValue]) => ({ name, defaultValue }));
}

let shapeSeq = 0;

/** Fresh shape with defaults; `id` stays unique per document session */
export function createSheetShape(options: {
  prst: string;
  from: SheetShapeConfig['from'];
  sheetId?: string;
  width?: number;
  height?: number;
  z?: number;
}): SheetShapeConfig {
  shapeSeq += 1;
  return {
    id: `shape-${Date.now().toString(36)}-${shapeSeq}`,
    prst: options.prst || 'rect',
    ...(options.sheetId ? { sheetId: options.sheetId } : {}),
    from: options.from,
    width: clampSize(options.width ?? DEFAULT_SHAPE_WIDTH, DEFAULT_SHAPE_WIDTH),
    height: clampSize(options.height ?? DEFAULT_SHAPE_HEIGHT, DEFAULT_SHAPE_HEIGHT),
    fill: SHAPE_DEFAULT_FILL,
    stroke: SHAPE_DEFAULT_STROKE,
    strokeWidth: 1,
    z: options.z ?? 0,
  };
}

/** Palette entry: `labelKey` resolves under `tools.sheet.*` in `shapeStrings.ts` */
export interface SheetShapePreset {
  prst: string;
  labelKey: string;
}

/**
 * 23 presets in four groups. Deliberately a curated subset: the sheet palette is a quick annotation
 * tool, not a full shape library (that lives in the slide editor).
 */
export const SHEET_SHAPE_PRESETS: SheetShapePreset[][] = [
  [
    { prst: 'rect', labelKey: 'shapeRect' },
    { prst: 'roundRect', labelKey: 'shapeRoundRect' },
    { prst: 'ellipse', labelKey: 'shapeEllipse' },
    { prst: 'triangle', labelKey: 'shapeTriangle' },
    { prst: 'rtTriangle', labelKey: 'shapeRtTriangle' },
    { prst: 'diamond', labelKey: 'shapeDiamond' },
    { prst: 'pentagon', labelKey: 'shapePentagon' },
    { prst: 'hexagon', labelKey: 'shapeHexagon' },
    { prst: 'parallelogram', labelKey: 'shapeParallelogram' },
    { prst: 'trapezoid', labelKey: 'shapeTrapezoid' },
  ],
  [
    { prst: 'rightArrow', labelKey: 'shapeRightArrow' },
    { prst: 'leftArrow', labelKey: 'shapeLeftArrow' },
    { prst: 'upArrow', labelKey: 'shapeUpArrow' },
    { prst: 'downArrow', labelKey: 'shapeDownArrow' },
    { prst: 'leftRightArrow', labelKey: 'shapeLeftRightArrow' },
    { prst: 'chevron', labelKey: 'shapeChevron' },
  ],
  [
    { prst: 'star4', labelKey: 'shapeStar4' },
    { prst: 'star6', labelKey: 'shapeStar6' },
    { prst: 'star8', labelKey: 'shapeStar8' },
  ],
  [
    { prst: 'flowChartProcess', labelKey: 'shapeProcess' },
    { prst: 'flowChartDecision', labelKey: 'shapeDecision' },
    { prst: 'flowChartTerminator', labelKey: 'shapeTerminator' },
    { prst: 'flowChartDocument', labelKey: 'shapeDocument' },
  ],
];

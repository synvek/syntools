import type { ToolResult } from '@/core/types';
import { pxToPt } from '../../../core/drawing/geometry';
import { backgroundToColor, normalizeBackground } from '../core';
import { actionOf } from '../model/action';
import { isSingleSeriesChart } from '../model/chart';
import { findIcon, iconSvg } from '../model/icons';
import { iconRasterSize, rasterizeIconPng } from './iconRaster';
import { extensionForMime } from '../model/media';
import type {
  ChartElement,
  Fill,
  ImageElement,
  LineElement,
  Paragraph,
  RunStyle,
  ShadowStyle,
  ShapeElement,
  Slide,
  SlideBackground,
  SlideDoc,
  SlideElement,
  Stroke,
  TableElement,
  TextBody,
  TextElement,
} from '../model/types';
import { elementDisplayNames, elementMarker, restoreElementNames, textBoxMarker } from './markers';
import { pruneOrphanOverrides, reorderPresentationParts } from './opc';
import { THEME_TYPE } from './templates';
import { patchPartBackground, patchSlidePaint, type PptxExportDiagnostics } from './paintPatch';
import { HYPERLINK_REL_TYPE, setRunHyperlinks } from './write';
import {
  pictureFillMediaIds,
  planPictureFillMedia,
  withMediaContentTypes,
  type InjectedMedia,
} from './mediaPatch';
import type {
  PptxChartOptions,
  PptxFill,
  PptxMasterObject,
  PptxPresentation,
  PptxShadow,
  PptxShapeOptions,
  PptxSlide,
  PptxTableOptions,
  PptxTableCell,
  PptxTextOptions,
  PptxTextProps,
} from './pptxgenTypes';

/**
 * SlideDoc → pptxgenjs export channel.
 *
 * Why it exists: the hand-written DrawingML writer (pptx/write.ts) is zero-tolerance about element
 * order — every new capability means hand-writing XML again and still can't cover everything; pptxgenjs
 * already wraps **natively editable charts**, masters, table merges and run-level spacing/baseline/highlight/hyperlinks.
 *
 * Size budget: pptxgenjs is ~350KB+ gzipped, so it is imported dynamically **only when actually exporting**,
 * letting Vite split it into its own chunk that never reaches the first screen.
 *
 * Known degradations (what pptxgenjs cannot express):
 * - gradient fills (ShapeFillProps.type is only 'none' | 'solid') → use the first stop as a solid color;
 * - groups (no native grouping) → flattened into independent elements with absolute coordinates on export;
 * - element-level opacity → folded into fill / line / picture transparency (DrawingML has no element alpha);
 * - vertical text vert → ignored, exported horizontally;
 * - custom paths custGeom → degrade to the closest prstGeom;
 * - formulas → persisted for now as a "LaTeX source" text box (see addFormula).
 */

export type PptxGenExportErrorCode = 'EMPTY' | 'EXPORT_FAILED' | 'UNSUPPORTED';

/**
 * pptxgenjs 3.12 doesn't export its namespace types, so a local minimal contract
 * (`pptxgenTypes.ts`) stands in; the instance is built by `new PptxGenJS()` and asserted to it.
 */
type PptxPres = PptxPresentation;
type PresSlide = PptxSlide;
type TextProps = PptxTextProps;
type TextPropsOptions = PptxTextOptions;
type ShapeProps = PptxShapeOptions;
type ShapeFillProps = PptxFill;
type TableProps = PptxTableOptions;
type TableCellProps = PptxTableCell;
type IChartOpts = PptxChartOptions;
type SHAPE_NAME = string;
type CHART_NAME = string;

/** 96dpi: the model uses px, pptxgenjs uses inches */
const PX_PER_INCH = 96;
/** px → pt (stroke widths, indents and similar are measured in points) */
const PX_PER_PT = 96 / 72;

function toIn(px: number): number {
  return px / PX_PER_INCH;
}

function toPt(px: number): number {
  return px / PX_PER_PT;
}

/** '#RRGGBB' → 'RRGGBB' (pptxgenjs HexColor has no leading #) */
function hex(color: string | undefined): string | undefined {
  if (!color) return undefined;
  const text = color.trim().replace(/^#/, '');
  return /^[0-9a-fA-F]{6}$/.test(text) ? text.toUpperCase() : undefined;
}

/** Transparency percentage (0-100) implied by the paint alpha and the element opacity */
function transparencyOf(alpha: number | undefined, opacity = 1): number | undefined {
  const value = (alpha ?? 1) * Math.min(1, Math.max(0, opacity));
  return value < 1 ? Math.round((1 - value) * 100) : undefined;
}

function fillToShapeFill(fill: Fill | undefined, opacity = 1): ShapeFillProps | undefined {
  if (!fill) return undefined;
  if (fill.type === 'none') return { type: 'none' };
  if (fill.type === 'solid') {
    const color = hex(fill.color);
    if (!color) return undefined;
    return { type: 'solid', color, transparency: transparencyOf(fill.alpha, opacity) };
  }
  // pptxgenjs has neither gradients nor pattern fills. Gradients degrade to the first stop and
  // patterns to their foreground; documents that rely on the pattern are routed to the hand-written
  // channel (`requiresLegacy`) before this runs, so the degradation is only a safety net.
  const first = hex(
    fill.type === 'pattern'
      ? fill.fgColor
      : fill.type === 'image'
        ? undefined
        : fill.stops[0]?.color,
  );
  return first
    ? { type: 'solid', color: first, transparency: transparencyOf(1, opacity) }
    : undefined;
}

function lineToShapeLine(stroke: Stroke | undefined, opacity = 1): ShapeProps['line'] {
  if (!stroke) return undefined;
  const color = hex(stroke.color);
  if (!color) return undefined;
  return {
    color,
    width: Math.max(0.75, toPt(stroke.width)),
    ...(stroke.dash && stroke.dash.length > 0 ? { dash: 'dash' as const } : {}),
    ...(transparencyOf(stroke.alpha, opacity) !== undefined
      ? { transparency: transparencyOf(stroke.alpha, opacity) }
      : {}),
  };
}

/**
 * Internal preset aliases → the DrawingML name pptxgenjs writes verbatim into `a:prstGeom/@prst`.
 *
 * A whitelist used to sit here and every unlisted preset silently became a rectangle, so shapes such
 * as `flowChartOffpageConnector` lost their outline. Presets are now passed through as-is: the model
 * already stores DrawingML names, and an unknown prst simply renders as PowerPoint's own fallback.
 */
const SHAPE_ALIASES: Record<string, SHAPE_NAME> = {
  star: 'star5',
  isoTriangle: 'triangle',
  cross: 'plus',
};

function shapeNameOf(prst: string): SHAPE_NAME {
  const name = SHAPE_ALIASES[prst] ?? prst;
  return name && name.trim() ? name : 'rect';
}

/** Chart type → pptxgenjs CHART_NAME + grouping */
function chartNameOf(element: ChartElement): {
  name: CHART_NAME;
  barGrouping?: string;
} {
  switch (element.chartType) {
    case 'bar':
      return { name: 'bar', barGrouping: 'clustered' };
    case 'barStacked':
      return { name: 'bar', barGrouping: 'stacked' };
    case 'barPercent':
      return { name: 'bar', barGrouping: 'percent' };
    case 'line':
      return { name: 'line' };
    case 'pie':
      return { name: 'pie' };
    case 'doughnut':
      return { name: 'doughnut' };
    case 'area':
      return { name: 'area' };
    case 'scatter':
      return { name: 'scatter' };
    case 'radar':
      return { name: 'radar' };
    default:
      return { name: 'bar' };
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Media bytes → a data URI pptxgenjs accepts */
function mediaDataUri(bytes: Uint8Array, mime: string): string {
  return `data:${mime || 'image/png'};base64,${bytesToBase64(bytes)}`;
}

/* ------------------------------- Text ------------------------------- */

const ALIGN_MAP = { left: 'left', center: 'center', right: 'right', justify: 'justify' } as const;
const VALIGN_MAP = { top: 'top', middle: 'middle', bottom: 'bottom' } as const;

function runOptions(style: RunStyle | undefined): TextPropsOptions {
  const options: TextPropsOptions = {};
  // pptxgenjs takes pt; the model stores canvas px @96dpi
  if (style?.size) options.fontSize = Math.round(pxToPt(style.size) * 10) / 10;
  if (style?.bold) options.bold = true;
  if (style?.italic) options.italic = true;
  if (style?.underline) options.underline = true;
  if (style?.strike) options.strike = 'sngStrike';
  const color = hex(style?.color);
  if (color) options.color = color;
  if (style?.font) options.fontFace = style.font;
  if (style?.spacing) options.charSpacing = Math.round(style.spacing * 10) / 10;
  if (typeof style?.baseline === 'number' && style.baseline !== 0) {
    if (style.baseline > 0) options.superscript = true;
    else options.subscript = true;
  }
  if (style?.highlight) {
    const hl = hex(style.highlight);
    if (hl) options.highlight = hl;
  }
  if (style?.hyperlink) options.hyperlink = { url: style.hyperlink };
  return options;
}

/** One paragraph → a few TextProps (the last paragraph adds no line break) */
function paragraphToTextProps(paragraph: Paragraph, isLast: boolean): TextProps[] {
  const shared: TextPropsOptions = {};
  if (paragraph.align) shared.align = ALIGN_MAP[paragraph.align];
  if (paragraph.numbering) shared.bullet = { type: 'number', style: 'arabicPeriod' };
  else if (paragraph.bullet) shared.bullet = true;
  if (paragraph.lineSpacing) shared.lineSpacingMultiple = paragraph.lineSpacing;
  if (paragraph.indent) shared.indentLevel = Math.max(0, Math.round(paragraph.indent / 24));
  if (paragraph.spaceBefore) shared.paraSpaceBefore = toPt(paragraph.spaceBefore);
  if (paragraph.spaceAfter) shared.paraSpaceAfter = toPt(paragraph.spaceAfter);

  const runs = paragraph.runs.length > 0 ? paragraph.runs : [{ text: '' }];
  return runs.map((run, index) => ({
    text: run.text,
    options: {
      ...shared,
      ...runOptions(run.style),
      // Line breaks inside a paragraph follow paragraph boundaries: the last chunk adds no breakLine
      breakLine: isLast && index === runs.length - 1 ? false : index === runs.length - 1,
    },
  }));
}

function bodyToTextProps(body: TextBody): TextProps[] {
  const paragraphs = body.paragraphs.length > 0 ? body.paragraphs : [{ runs: [{ text: '' }] }];
  return paragraphs.flatMap((paragraph, index) =>
    paragraphToTextProps(paragraph, index === paragraphs.length - 1),
  );
}

/** Rich text → plain text (paragraphs separated by newlines), for master text objects that take a single string only */
function plainTextOf(body: TextBody): string {
  return body.paragraphs.map((p) => p.runs.map((run) => run.text).join('')).join('\n');
}

function textBaseOptions(
  element: { x: number; y: number; width: number; height: number; rotation?: number },
  body: TextBody | undefined,
): TextPropsOptions {
  const margins = body?.margins ?? { left: 9, top: 5, right: 9, bottom: 5 };
  return {
    x: toIn(element.x),
    y: toIn(element.y),
    w: toIn(element.width),
    h: toIn(element.height),
    rotate: element.rotation ?? 0,
    valign: VALIGN_MAP[body?.anchor ?? 'top'],
    // pptxgenjs takes margins in points as [left, right, bottom, top] (it maps them onto
    // lIns/rIns/bIns/tIns). Passing them top-first swapped the horizontal and vertical insets, so a
    // half-inch left inset arrived as a top inset: the text hugged the left edge and dropped down.
    margin: [toPt(margins.left), toPt(margins.right), toPt(margins.bottom), toPt(margins.top)],
    wrap: body?.wrap === false ? false : true,
    fit: body?.autoFit === 'autofit' ? 'shrink' : 'none',
  };
}

/* ------------------------------- Elements ------------------------------- */

interface ExportCtx {
  doc: SlideDoc;
  /** Element-level hyperlink fallback (run level wins) */
  hyperlinkOf: (element: SlideElement) => { url: string } | undefined;
}

function addTextElement(slide: PresSlide, element: TextElement, ctx: ExportCtx): void {
  const options: TextPropsOptions = {
    ...textBaseOptions(element, element.body),
    ...(fillToShapeFill(element.fill, element.opacity ?? 1)
      ? { fill: fillToShapeFill(element.fill, element.opacity ?? 1) }
      : {}),
    ...(lineToShapeLine(element.stroke, element.opacity ?? 1)
      ? { line: lineToShapeLine(element.stroke, element.opacity ?? 1) }
      : {}),
    isTextBox: true,
    objectName: elementMarker(element.id),
  };
  if (ctx.hyperlinkOf(element)) options.hyperlink = ctx.hyperlinkOf(element);
  const shadow = shadowToProps(element.shadow);
  if (shadow) options.shadow = shadow;
  slide.addText(bodyToTextProps(element.body), options);
}

/**
 * Model shadow (px, cartesian offsets) → pptxgenjs ShadowProps.
 *
 * pptxgenjs takes points for blur/offset, while the model stores canvas px — passing px straight
 * through made every imported shadow 4/3 too large (caught by the OOXML round-trip baseline).
 *
 * `angle` is written to `a:outerShdw/@dir` verbatim (degrees × 60000). DrawingML measures that
 * angle clockwise from 3 o'clock (45° = PowerPoint's "Offset Bottom Right"), i.e. `dir` is the
 * polar form of the cartesian offset in screen coordinates — the same convention the reader and the
 * legacy writer use. pptxgenjs also resets out-of-range angles to 270, hence the normalisation into
 * [0, 360).
 */
function shadowToProps(shadow: ShadowStyle | undefined): PptxShadow | undefined {
  if (!shadow) return undefined;
  const distPx = Math.sqrt(shadow.offsetX ** 2 + shadow.offsetY ** 2);
  const angleDeg = Math.round((Math.atan2(shadow.offsetY, shadow.offsetX) * 180) / Math.PI);
  return {
    type: 'outer',
    color: hex(shadow.color) ?? '808080',
    blur: Math.round((shadow.blur / PX_PER_PT) * 10) / 10,
    offset: Math.round((distPx / PX_PER_PT) * 10) / 10,
    angle: ((angleDeg % 360) + 360) % 360,
    opacity: shadow.opacity ?? 1,
  };
}

function addShapeElement(slide: PresSlide, element: ShapeElement, ctx: ExportCtx): void {
  const options: ShapeProps = {
    x: toIn(element.x),
    y: toIn(element.y),
    w: toIn(element.width),
    h: toIn(element.height),
    rotate: element.rotation ?? 0,
    flipH: element.flipX,
    flipV: element.flipY,
    shape: shapeNameOf(element.geom.prst),
    objectName: elementMarker(element.id),
  };
  const fill = fillToShapeFill(element.fill, element.opacity ?? 1);
  if (fill) options.fill = fill;
  const line = lineToShapeLine(element.stroke, element.opacity ?? 1);
  if (line) options.line = line;
  const shadow = shadowToProps(element.shadow);
  if (shadow) options.shadow = shadow;
  if (ctx.hyperlinkOf(element)) options.hyperlink = ctx.hyperlinkOf(element);
  slide.addShape(options.shape as SHAPE_NAME, options);

  // Draw text inside a shape as a separate overlay text box (pptxgenjs shapes don't support rich paragraphs)
  if (element.body && element.body.paragraphs.length > 0) {
    slide.addText(bodyToTextProps(element.body), {
      ...textBaseOptions(element, element.body),
      align: element.body.paragraphs[0]?.align
        ? ALIGN_MAP[element.body.paragraphs[0].align]
        : undefined,
      isTextBox: true,
      // 叠加文本框带自己的标记，后处理才能按元素重写它的 p:txBody（形状本体也用它自己的标记）
      objectName: textBoxMarker(element.id),
    });
  }
}

function addImageElement(slide: PresSlide, element: ImageElement, ctx: ExportCtx): void {
  const asset = ctx.doc.media[element.mediaId];
  if (!asset?.bytes) return;
  const data = mediaDataUri(asset.bytes, asset.mime || `image/${extensionForMime(asset.mime)}`);
  slide.addImage({
    data,
    x: toIn(element.x),
    y: toIn(element.y),
    w: toIn(element.width),
    h: toIn(element.height),
    rotate: element.rotation ?? 0,
    flipH: element.flipX,
    flipV: element.flipY,
    ...(transparencyOf(1, element.opacity ?? 1) !== undefined
      ? { transparency: transparencyOf(1, element.opacity ?? 1) }
      : {}),
    objectName: elementMarker(element.id),
    ...(ctx.hyperlinkOf(element) ? { hyperlink: ctx.hyperlinkOf(element) } : {}),
  });
}

function addLineElement(slide: PresSlide, element: LineElement): void {
  // Approximate connectors with a line shape: coordinates come from the bounding box, direction from the end points
  const points = element.points ?? [0, 0, element.width, 0];
  const flipH = (points[2] ?? 0) < 0;
  const flipV = (points[3] ?? 0) < 0;
  const line: NonNullable<ShapeProps['line']> = lineToShapeLine(
    element.stroke,
    element.opacity ?? 1,
  ) ?? {
    color: '000000',
    width: 1,
  };
  if (element.head) line.beginArrowType = element.head;
  if (element.tail) line.endArrowType = element.tail;
  // An elbow connector is written as bentConnector3 so the route survives (pptxgenjs writes the
  // preset name verbatim); a plain 'line' preset always came back as a straight connector.
  slide.addShape(element.route === 'elbow' ? 'bentConnector3' : 'line', {
    x: toIn(element.x),
    y: toIn(element.y),
    w: toIn(element.width || 1),
    h: toIn(element.height || 1),
    rotate: element.rotation ?? 0,
    flipH,
    flipV,
    line,
  });
}

function addTableElement(slide: PresSlide, element: TableElement): void {
  // pptxgenjs reads colspan/rowspan from cell.options (not top-level cell fields),
  // so every cell property has to go into options.
  const rows: TableCellProps[][] = element.rows.map((row) =>
    row
      .filter((cell) => !cell.covered)
      .map((cell) => {
        const options: PptxTextOptions = {};
        if (cell.align) options.align = ALIGN_MAP[cell.align];
        if (cell.valign) options.valign = VALIGN_MAP[cell.valign];
        if (cell.bold) options.bold = true;
        if (cell.size) options.fontSize = Math.round(pxToPt(cell.size) * 10) / 10;
        const color = hex(cell.color);
        if (color) options.color = color;
        const fill = hex(cell.fill);
        if (fill) options.fill = { type: 'solid', color: fill };
        // Covered cells are filtered out; pptxgenjs fills the placeholder cells from the span automatically
        const span: { colspan?: number; rowspan?: number } = {};
        if (cell.colSpan && cell.colSpan > 1) span.colspan = cell.colSpan;
        if (cell.rowSpan && cell.rowSpan > 1) span.rowspan = cell.rowSpan;
        // A line break inside a cell is stored as "\n" (the importer joins paragraphs that way), so
        // multi-line cells go back out as several TextProps instead of one flattened run
        const lines = cell.text.split('\n');
        const item: TableCellProps =
          lines.length > 1
            ? {
                text: lines.map((line, index) => ({
                  text: line,
                  options: { ...options, breakLine: index < lines.length - 1 },
                })),
                options: { ...options, ...span },
              }
            : { text: cell.text, options: { ...options, ...span } };
        return item;
      }),
  );
  const options: TableProps = {
    x: toIn(element.x),
    y: toIn(element.y),
    w: toIn(element.width),
    h: toIn(element.height),
    colW: element.colWidths.map(toIn),
    rowH: element.rowHeights.map(toIn),
    border: { type: 'solid', color: hex(element.borderColor) ?? 'BFBFBF', pt: 1 },
    autoPage: false,
    // 后处理按这个 marker 找到 graphicFrame，用模型重写 <a:tbl>（字号/逐边边框/富文本）
    objectName: elementMarker(element.id),
  };
  if (rows.length > 0) slide.addTable(rows, options);
}

/**
 * One chart element → pptxgenjs `addChart`.
 *
 * Exported so the hand-written channel can reuse the exact same chart XML pipeline
 * (`chartParts.ts`) instead of growing a second chart writer.
 */
export function addChartElement(slide: PresSlide, element: ChartElement): void {
  const { name, barGrouping } = chartNameOf(element);
  // Pie/doughnut are single-series charts: the canvas draws only series[0], so writing the extra
  // series into the pptx would make PowerPoint show data the canvas never renders (and the importer
  // would truncate it anyway, showing up as data loss in the round-trip baseline).
  const source = isSingleSeriesChart(element.chartType)
    ? element.series.slice(0, 1)
    : element.series;
  const data = source.map((series) => ({
    name: series.name,
    labels: element.categories,
    values: series.values,
  }));
  if (data.length === 0) return;

  const options: IChartOpts = {
    x: toIn(element.x),
    y: toIn(element.y),
    w: toIn(element.width),
    h: toIn(element.height),
    showLegend: element.options?.legend ?? true,
    // pptxgenjs 默认把图例写在右侧，画布写在下侧；两边必须一致，所以总是显式给出位置
    legendPos: element.options?.legendPosition ?? 'b',
    showValue: element.options?.dataLabels ?? false,
    // 画布只画水平网格线（数值轴），分类轴竖线默认关闭；pptxgenjs 两个轴都开
    catGridLine: element.options?.catGridLines ? {} : { style: 'none' },
    valGridLine: element.options?.gridLines === false ? { style: 'none' } : {},
  };
  if (element.options?.axisFontSize !== undefined) {
    options.catAxisLabelFontSize = element.options.axisFontSize;
    options.valAxisLabelFontSize = element.options.axisFontSize;
  }
  // 源文件的数据标签没有显式字号时交给 PowerPoint 默认（10pt），pptxgenjs 默认会写死 12pt
  if (element.options?.dataLabelFontSize !== undefined) {
    options.dataLabelFontSize = element.options.dataLabelFontSize;
  }
  if (barGrouping) options.barGrouping = barGrouping;
  // 只有自定义配色才写 c:ser/c:spPr；没有时把 pptxgenjs 自带的 Office 2007 默认色（第一色 C0504D
  // 暗红）删掉，让 PowerPoint 按主题 accent 依次取色，和源文件、画布保持一致（M6-2）
  if (element.options?.palette?.length) {
    options.chartColors = element.options.palette
      .map((color) => hex(color))
      .filter((value): value is string => Boolean(value));
  }
  // pptxgenjs drops `title` unless `showTitle` is set, so a chart title never reached the file
  if (element.title) {
    options.title = element.title;
    options.showTitle = true;
    // 源文件写了标题字号就照抄；不写时留给 pptxgenjs/PowerPoint 的默认值
    if (element.options?.titleFontSize !== undefined) {
      options.titleFontSize = element.options.titleFontSize;
    }
  }
  slide.addChart(name, data, options);
}

/** Formula: pptxgenjs has no formula object, so degrade to a text box showing the LaTeX source */
function addFormulaElement(
  slide: PresSlide,
  element: {
    id: string;
    x: number;
    y: number;
    width: number;
    height: number;
    rotation?: number;
    latex: string;
    fontSize?: number;
    color?: string;
  },
): void {
  slide.addText([{ text: element.latex, options: { fontFace: 'Consolas' } }], {
    x: toIn(element.x),
    y: toIn(element.y),
    w: toIn(element.width),
    h: toIn(element.height),
    rotate: element.rotation ?? 0,
    fontSize: pxToPt(element.fontSize ?? 24),
    color: hex(element.color) ?? '111827',
    align: 'center',
    valign: 'middle',
    fill: { type: 'solid', color: 'F8FAFC' },
    line: { color: 'CBD5E1', width: 1 },
    isTextBox: true,
  });
}

/** Placeholder box (charts/SmartArt/OLE that failed to parse on import): gray dashed box + caption */
function addPlaceholderElement(
  slide: PresSlide,
  element: { x: number; y: number; width: number; height: number; label: string },
): void {
  slide.addText([{ text: element.label, options: { fontSize: 14, color: '64748B' } }], {
    x: toIn(element.x),
    y: toIn(element.y),
    w: toIn(element.width),
    h: toIn(element.height),
    align: 'center',
    valign: 'middle',
    fill: { type: 'solid', color: 'F1F5F9' },
    line: { color: '94A3B8', width: 1, dash: 'dash' },
    isTextBox: true,
  });
}

/** Icon export: rasterize to PNG and insert as an image; fall back to a placeholder caption when that fails */
async function addIconElement(
  slide: PresSlide,
  element: { x: number; y: number; width: number; height: number; iconId: string; color?: string },
): Promise<void> {
  const icon = findIcon(element.iconId);
  const raster = icon
    ? await rasterizeIconPng(iconSvg(icon, element.color ?? '#2563EB'), iconRasterSize(element))
    : null;
  if (raster) {
    slide.addImage({
      data: raster.dataUrl,
      x: toIn(element.x),
      y: toIn(element.y),
      w: toIn(element.width),
      h: toIn(element.height),
    });
    return;
  }
  addPlaceholderElement(slide, { ...element, label: `Icon: ${element.iconId}` });
}

async function addElement(slide: PresSlide, element: SlideElement, ctx: ExportCtx): Promise<void> {
  switch (element.type) {
    case 'text':
      return addTextElement(slide, element, ctx);
    case 'shape':
      return addShapeElement(slide, element, ctx);
    case 'image':
      return addImageElement(slide, element, ctx);
    // 媒体没有 pptxgenjs API，`requiresLegacy` 已强制这类文档走手写通道；
    // 这里显式返回，避免联合类型新增成员后留下未覆盖分支
    case 'video':
    case 'audio':
      return;
    case 'line':
      return addLineElement(slide, element);
    case 'table':
      return addTableElement(slide, element);
    case 'chart':
      return addChartElement(slide, element);
    case 'formula':
      return addFormulaElement(slide, element);
    case 'icon':
      return addIconElement(slide, element);
    case 'placeholder':
      return addPlaceholderElement(slide, element);
    case 'group': {
      // Flatten groups: children use coordinates relative to the group origin at scale 1, so just add them up;
      // the group's rotation accumulates onto the children (there is no native grouping to write).
      const rotation = element.rotation ?? 0;
      for (const child of element.children) {
        await addElement(
          slide,
          {
            ...child,
            x: element.x + child.x,
            y: element.y + child.y,
            rotation: (child.rotation ?? 0) + rotation,
          } as SlideElement,
          ctx,
        );
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

/* ------------------------------- Masters ------------------------------- */

const MASTER_NAME = 'SYNTOOLS_MASTER';

/**
 * Write master elements into the pptxgenjs slide master.
 * master.objects only accepts rect / text / image / line; other types are skipped (tables, charts and the like
 * are rare on masters, and skipping is safer than writing a corrupt package).
 */
function defineMaster(pres: PptxPres, doc: SlideDoc): void {
  const master = doc.masters[0];
  const background = normalizeBackground(master?.background);
  const objects: PptxMasterObject[] = [];

  for (const element of master?.elements ?? []) {
    if (element.visible === false) continue;
    if (element.type === 'text') {
      // 占位符里的文字是母版/版式的"提示语"（Title / Body），不是页面内容。把它当作普通文本框写进
      // 版式，PowerPoint 会在**每一页**左上角画出这两个词（M5-2）。版式占位符的排版由页面元素自带的
      // 格式决定，这里整块跳过。
      if (element.placeholder) continue;
      // The master's text object accepts a single TextProps, so paragraphs are joined with newlines
      objects.push({
        text: {
          text: plainTextOf(element.body),
          options: { ...textBaseOptions(element, element.body), isTextBox: true },
        },
      });
    } else if (element.type === 'shape') {
      const props: ShapeProps = {
        x: toIn(element.x),
        y: toIn(element.y),
        w: toIn(element.width),
        h: toIn(element.height),
        rotate: element.rotation ?? 0,
        shape: shapeNameOf(element.geom.prst),
      };
      const fill = fillToShapeFill(element.fill);
      if (fill) props.fill = fill;
      const line = lineToShapeLine(element.stroke);
      if (line) props.line = line;
      objects.push({ rect: props });
    } else if (element.type === 'image') {
      const asset = doc.media[element.mediaId];
      if (asset?.bytes) {
        objects.push({
          image: {
            data: mediaDataUri(asset.bytes, asset.mime),
            x: toIn(element.x),
            y: toIn(element.y),
            w: toIn(element.width),
            h: toIn(element.height),
          },
        });
      }
    } else if (element.type === 'line') {
      objects.push({
        line: {
          x: toIn(element.x),
          y: toIn(element.y),
          w: toIn(Math.max(element.width, 1)),
          h: toIn(Math.max(element.height, 1)),
          line: lineToShapeLine(element.stroke),
        },
      });
    }
  }

  pres.defineSlideMaster({
    title: MASTER_NAME,
    background: {
      color: hex(backgroundToColor(master?.background, '#FFFFFF')) ?? 'FFFFFF',
      ...(background?.type === 'solid' && background.alpha !== undefined
        ? { transparency: Math.round((1 - background.alpha) * 100) }
        : {}),
    },
    objects,
  });
}

/* ------------------------------- Post-processing ------------------------------- */

/** Parts whose shape ids must be renumbered (ids must be unique within a part) */
const SHAPE_ID_PARTS = /^ppt\/(slides|slideLayouts|slideMasters|notesSlides)\/[^/]+\.xml$/;

const PARAGRAPH_BLOCK = /<a:p>([\s\S]*?)<\/a:p>/g;
const PARAGRAPH_PROPS = /<a:pPr\b[^>]*\/>|<a:pPr\b[^>]*>[\s\S]*?<\/a:pPr>/g;

/**
 * 把被 pptxgenjs 合并成一个 `a:p` 的多段文本拆回真正的段落。
 *
 * pptxgenjs 的 `genXmlTextBody` 在分段时走的是 if/else 链：只要当前 run 带 `align`，就进
 * "align 变化才换段"的分支，`breakLine` 分支根本不会执行。我们给每段都带 `align`，于是多段
 * 相同的文本被写进同一个 `a:p` —— 段中间的 `<a:pPr>` 就是证据（`CT_TextParagraph` 只允许
 * 一个且必须在最前），PowerPoint 判为不合 schema，打开即"修复"。
 */
function splitMergedParagraphs(xml: string): string {
  return xml.replace(PARAGRAPH_BLOCK, (match, inner: string) => {
    const starts: { index: number; text: string }[] = [];
    for (const found of inner.matchAll(PARAGRAPH_PROPS)) {
      starts.push({ index: found.index ?? 0, text: found[0] });
    }
    if (starts.length === 0 || (starts.length === 1 && starts[0].index === 0)) return match;
    const parts: string[] = [];
    // 首个 `a:pPr` 之前若有残留（`a:r` 之类）也算一段，不能吞掉
    if (starts[0].index > 0) parts.push(inner.slice(0, starts[0].index));
    starts.forEach((start, index) => {
      const end = index + 1 < starts.length ? starts[index + 1].index : inner.length;
      parts.push(inner.slice(start.index, end));
    });
    return parts.map((part) => `<a:p>${part}</a:p>`).join('');
  });
}

/** pptxgenjs 把项目符号尺寸写成 `100000`，`ST_TextBulletSizePercent` 只接受 `25%`…`400%` */
function fixBulletSizePercent(xml: string): string {
  return xml.replace(
    /(<a:buSzPct\b[^>]*\bval=")100000(")/g,
    (_match, before: string, after: string) => `${before}100%${after}`,
  );
}

/**
 * Renumber `p:cNvPr/@id`.
 *
 * pptxgenjs 3.12 uses two independent auto-increment counters for `p:sp` and `p:graphicFrame`, so mixing
 * shapes with tables/charts on one slide yields duplicate ids (Text=2 and Table=2 in testing).
 * PowerPoint shows a "repair" dialog for duplicate ids, so after export everything is renumbered in
 * document order: the first in a group (spTree's nvGrpSpPr) is naturally 1 and the rest follow, breaking no cross-references.
 */
/**
 * Per-slide table header/banding flags, in the order the tables are added to that slide
 * (layout elements first, then slide elements — the same order `addSlide` uses).
 */
function tableFlagsBySlide(doc: SlideDoc): { header: boolean; band: boolean }[][] {
  return doc.slides.map((slide) => {
    const flags: { header: boolean; band: boolean }[] = [];
    const walk = (elements: SlideElement[]): void => {
      for (const element of elements) {
        if (element.visible === false) continue;
        if (element.type === 'table') {
          flags.push({ header: Boolean(element.headerRow), band: Boolean(element.bandRow) });
        } else if (element.type === 'group') {
          walk(element.children);
        }
      }
    };
    walk(doc.layouts.find((layout) => layout.id === slide.layoutId)?.elements ?? []);
    walk(slide.elements);
    return flags;
  });
}

/**
 * 图表元素，按 `addChart` 的真实调用顺序（每页先版式元素、再页内元素，组内展开）。
 * 没有序列的图表不会生成 chart 部件，必须排除，否则后面的图表会错位拿到前一个的模型。
 */
function chartsInOrder(doc: SlideDoc): ChartElement[] {
  const charts: ChartElement[] = [];
  const walk = (elements: SlideElement[]): void => {
    for (const element of elements) {
      if (element.visible === false) continue;
      if (element.type === 'chart' && element.series.length > 0) {
        charts.push(element);
      } else if (element.type === 'group') {
        walk(element.children);
      }
    }
  };
  for (const slide of doc.slides) {
    walk(doc.layouts.find((layout) => layout.id === slide.layoutId)?.elements ?? []);
    walk(slide.elements);
  }
  return charts;
}

/**
 * 折线图 / 面积图补 `<c:grouping>`。
 *
 * pptxgenjs 3.12 只在 bar/area-stacked 分支里写 grouping，`CT_LineChart` / `CT_AreaChart` 中它是
 * **必需**元素，缺了整包就不合 schema，PowerPoint 打开一律"修复"（并顺手重写 chart 部件）。
 */
const GROUPING_REQUIRED_TAGS = ['lineChart', 'areaChart'];
const MISSING_CHART_GROUPING = new RegExp(
  `<c:(${GROUPING_REQUIRED_TAGS.join('|')})>(?!<c:grouping)`,
  'g',
);

/**
 * 折线图 / 面积图 / 雷达图的序列结构修正。
 *
 * pptxgenjs 3.12 的 ser 生成对这三类图也照搬柱图的写法：无条件写 `<c:invertIfNegative/>`
 * （`CT_LineSer` / `CT_AreaSer` / `CT_RadarSer` 里都没有这个元素），且 line/radar 把
 * `<c:marker>` 排在 `<c:dLbls>` 之后（schema 要求 marker 在前）。两者都让整包不合 schema →
 * PowerPoint 打开就"修复"并重写图表。
 */
const INVERT_SERIES_BLOCK =
  /<c:(?:lineChart|areaChart|radarChart)>[\s\S]*?<\/c:(?:lineChart|areaChart|radarChart)>/g;
const MARKER_SERIES_BLOCK = /<c:(?:lineChart|radarChart)>[\s\S]*?<\/c:(?:lineChart|radarChart)>/g;
const SERIES_BLOCK = /<c:ser>[\s\S]*?<\/c:ser>/g;
const MARKER_BLOCK = /<c:marker>[\s\S]*?<\/c:marker>/;

/** `CT_AreaSer` 没有 marker，所以只把 `c:marker` 的搬移限定在 line / radar */
function stripInvertIfNegative(block: string): string {
  return block.replace(SERIES_BLOCK, (series) =>
    series.replace(/<c:invertIfNegative[^>]*\/>/g, ''),
  );
}

function reorderMarker(block: string): string {
  return block.replace(SERIES_BLOCK, (series) => {
    const marker = MARKER_BLOCK.exec(series)?.[0];
    if (!marker) return series;
    const next = series.replace(marker, '');
    // CT_LineSer 顺序：…spPr → marker → dPt → dLbls → …；marker 插到 dLbls（没有则 cat/val）之前
    const anchor = /<c:(?:dLbls|cat|val)>/.exec(next)?.[0];
    if (!anchor) return `${next.slice(0, -'</c:ser>'.length)}${marker}</c:ser>`;
    return next.replace(anchor, `${marker}${anchor}`);
  });
}

/**
 * `c:valAx` 里不能出现只有 `c:catAx` 才允许的 `c:auto` / `c:lblAlgn` / `c:noMultiLvlLbl`。
 *
 * pptxgenjs 3.12 给散点图的 X 轴直接复用了分类轴模板，`CT_ValAx` 没有这三个元素 →
 * 整包不合 schema，PowerPoint 打开就"修复"。
 */
const VALUE_AXIS_BLOCK = /<c:valAx>[\s\S]*?<\/c:valAx>/g;
const CATEGORY_ONLY_AXIS_ELEMENTS = /<c:(?:auto|lblAlgn|noMultiLvlLbl)\b[^>]*\/>/g;

/**
 * 图表部件修补：补必需元素 + 修正 line/radar 序列顺序。
 *
 * pptxgenjs 3.12 只在 bar / area-stacked 分支里写 `<c:grouping>`，而 `CT_LineChart` / `CT_AreaChart`
 * 里它是**必需**元素；缺了同样让整包不合 schema。
 */
/** `ppt/notesMasters/_rels/notesMaster1.xml.rels` + `../theme/theme1.xml` → `ppt/theme/theme1.xml` */
function resolveRelsTarget(relsPath: string, target: string): string {
  const baseDir = relsPath.slice(0, relsPath.lastIndexOf('/_rels/'));
  const stack: string[] = [];
  for (const segment of `${baseDir}/${target}`.split('/')) {
    if (segment === '..') stack.pop();
    else if (segment && segment !== '.') stack.push(segment);
  }
  return stack.join('/');
}

/**
 * 图表绘图区最多两个 `c:axId`。
 *
 * pptxgenjs 3.12 在 barChart 里多写一个 `AXIS_ID_SERIES_PRIMARY`（第三个），`CT_BarChart` 只允许
 * 「两个 axId → extLst」，多出来的直接不合 schema。
 */
const PLOT_CHART_BLOCK =
  /<c:(barChart|bar3DChart|lineChart|areaChart|radarChart|scatterChart|bubbleChart)>([\s\S]*?)<\/c:\1>/g;

function fixPlotAxisRefs(xml: string): string {
  return xml.replace(PLOT_CHART_BLOCK, (match, tag: string, inner: string) => {
    let seen = 0;
    const fixed = inner.replace(/<c:axId\b[^>]*\/>/g, (axId) => {
      seen += 1;
      return seen <= 2 ? axId : '';
    });
    return seen > 2 ? `<c:${tag}>${fixed}</c:${tag}>` : match;
  });
}

/**
 * pptxgenjs 3.12 的图表部件修补：补 `c:grouping`、删多余 `c:axId`、清掉 `c:valAx` 里的分类轴元素、
 * 修 line/area/radar 的序列结构。
 *
 * 传了模型元素时再做两件"还原源文件"的事：
 * - 模型没有自定义配色 → 删掉 pptxgenjs 写死的 `c:ser/c:spPr`（它的默认色是 Office 2007 的暗红，
 *   和主题 accent1 不一致），让 PowerPoint 按主题取色；
 * - 模型没有记录轴字号 → 删掉坐标轴的 `c:txPr`，让 PowerPoint 用主题默认字号，而不是 pptxgenjs
 *   写死的 12pt；
 * - 模型没有记录数据标签字号 → 同理删掉 `c:dLbls` 里的 `c:txPr`（源默认 10pt，不能变 12pt）。
 *
 * 手写通道复用同一份修补（`chartParts.ts`），否则并入的图表部件会合不上 `dml-chart.xsd`。
 */
export function fixChartXml(xml: string, element?: ChartElement): string {
  let fixed = xml;
  if (element) {
    if (!element.options?.palette?.length) fixed = stripSeriesColors(fixed);
    if (element.options?.axisFontSize === undefined) fixed = stripAxisTextSize(fixed);
    if (element.options?.dataLabelFontSize === undefined) fixed = stripDataLabelTextSize(fixed);
  }
  const grouped = fixPlotAxisRefs(
    fixed.replace(MISSING_CHART_GROUPING, (match) => `${match}<c:grouping val="standard"/>`),
  );
  const axes = grouped.replace(VALUE_AXIS_BLOCK, (block) =>
    block.replace(CATEGORY_ONLY_AXIS_ELEMENTS, ''),
  );
  return axes
    .replace(INVERT_SERIES_BLOCK, (block) => stripInvertIfNegative(block))
    .replace(MARKER_SERIES_BLOCK, (block) => reorderMarker(block));
}

/**
 * 序列自带的 `<c:spPr>`（以及 c:marker 里的同名节点，折线图把线色和标记色都写在这里）。
 * 模型没有记录配色时整块删掉，PowerPoint 才会按主题 accent 取色。
 */
const SERIES_CAPTURE = /<c:ser>([\s\S]*?)<\/c:ser>/g;
const SHAPE_PROPERTIES = /<c:spPr>[\s\S]*?<\/c:spPr>/g;

function stripSeriesColors(xml: string): string {
  return xml.replace(SERIES_CAPTURE, (_match, inner: string) => {
    const stripped = inner.replace(SHAPE_PROPERTIES, '');
    return stripped === inner ? _match : `<c:ser>${stripped}</c:ser>`;
  });
}

const AXIS_BLOCK = /<c:(catAx|valAx)>([\s\S]*?)<\/c:\1>/g;
const AXIS_TEXT_PROPERTIES = /<c:txPr>[\s\S]*?<\/c:txPr>/;

/** 坐标轴字号来自 c:txPr/a:p/a:pPr/a:defRPr/@sz；整块删掉即恢复主题默认 */
function stripAxisTextSize(xml: string): string {
  return xml.replace(AXIS_BLOCK, (match, tag: string, inner: string) => {
    const stripped = inner.replace(AXIS_TEXT_PROPERTIES, '');
    return stripped === inner ? match : `<c:${tag}>${stripped}</c:${tag}>`;
  });
}

const DATA_LABELS_BLOCK = /<c:dLbls>([\s\S]*?)<\/c:dLbls>/g;

/** 数据标签字号同样在 c:dLbls/c:txPr 里；源没有显式字号时整块删掉，别让 12pt 盖掉默认值 */
function stripDataLabelTextSize(xml: string): string {
  return xml.replace(DATA_LABELS_BLOCK, (match, inner: string) => {
    const stripped = inner.replace(AXIS_TEXT_PROPERTIES, '');
    return stripped === inner ? match : `<c:dLbls>${stripped}</c:dLbls>`;
  });
}

/** The five text entities `escapeXml` writes, for values read back out of a rels part */
function decodeXmlText(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Run hyperlinks pptxgenjs already wrote into this part: URL → `rId`.
 *
 * The post-processor rebuilds every `p:txBody` from the model (`paintPatch`), and `write.ts` only
 * writes `a:hlinkClick` when it knows the relationship id. pptxgenjs allocated one relationship per
 * hyperlink URL, so the map is read back from the part's rels instead of adding a second, unreferenced
 * relationship for the same URL.
 */
function runHyperlinksOf(relsXml: string): Map<string, string> | undefined {
  const links = new Map<string, string>();
  for (const tag of relsXml.match(/<Relationship\b[^>]*\/>/g) ?? []) {
    if (!tag.includes(`Type="${HYPERLINK_REL_TYPE}"`)) continue;
    const id = /\bId="([^"]+)"/.exec(tag)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
    if (id && target) links.set(decodeXmlText(target), id);
  }
  return links.size > 0 ? links : undefined;
}

async function postProcess(
  bytes: Uint8Array,
  doc: SlideDoc,
  diagnostics?: PptxExportDiagnostics,
): Promise<Uint8Array> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(bytes);
  const tableFlags = tableFlagsBySlide(doc);
  // Marker → user name: the marker only exists so post-processing can address each shape (M2)
  const displayNames = elementDisplayNames(doc);
  // M3-4：图片填充的媒体 pptxgenjs 不会打包（它只打包自己 addImage 的图），这里补 media + rels + Content_Types
  const mediaPartNames = Object.keys(zip.files)
    .filter((name) => name.startsWith('ppt/media/'))
    .map((name) => name.slice('ppt/media/'.length));
  const injectedMedia: InjectedMedia[] = [];
  const relsUpdates = new Map<string, string>();
  const mediaExtensions: { ext: string; mime: string }[] = [];
  let changed = false;
  for (const name of Object.keys(zip.files)) {
    if (!SHAPE_ID_PARTS.test(name)) continue;
    const entry = zip.file(name);
    if (!entry) continue;
    const xml = await entry.async('string');
    let seq = 0;
    let next = xml.replace(/<p:cNvPr id="\d+"/g, () => {
      seq += 1;
      return `<p:cNvPr id="${seq}"`;
    });
    // pptxgenjs always writes `<a:tblPr/>` (it has no table-style API), so header/banding flags are
    // patched in afterwards in document order to keep the model's headerRow / bandRow on a round-trip
    const slideIndex = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
    if (slideIndex) {
      const list = tableFlags[Number(slideIndex[1]) - 1] ?? [];
      let tableIndex = 0;
      next = next.replace(/<a:tblPr(\s[^>]*)?\/>/g, (match) => {
        const item = list[tableIndex];
        tableIndex += 1;
        if (!item) return match;
        const cleaned = match.replace(/\s(firstRow|bandRow)="[^"]*"/g, '');
        return cleaned.replace(
          '<a:tblPr',
          `<a:tblPr firstRow="${item.header ? 1 : 0}" bandRow="${item.band ? 1 : 0}"`,
        );
      });
      // M2-2：pptxgenjs 只能画纯色填充 + 单个外阴影，其余绘制交给后处理重画（marker 定位）
      const slide = doc.slides[Number(slideIndex[1]) - 1];
      if (slide) {
        const relsPath = `ppt/slides/_rels/slide${slideIndex[1]}.xml.rels`;
        const relsXml = (await zip.file(relsPath)?.async('string')) ?? '';
        // 版式背景在 addSlide 里已经平铺到页上，补丁必须按同一个"实际背景"写，否则会退回母版底色
        const background = effectiveBackground(doc, slide);
        const plan = planPictureFillMedia({
          mediaIds: pictureFillMediaIds(slide.elements ?? [], background),
          media: doc.media,
          relsXml,
          mediaPartNames: [
            ...mediaPartNames,
            ...injectedMedia.map((item) => item.path.slice('ppt/media/'.length)),
          ],
        });
        if (plan.relationships) {
          relsUpdates.set(
            relsPath,
            relsXml.replace('</Relationships>', `${plan.relationships}</Relationships>`),
          );
        }
        injectedMedia.push(...plan.media);
        mediaExtensions.push(...plan.extensions);

        // 文本正文按模型重写时要复用 pptxgenjs 已建的 run 超链接关系（`write.ts` 靠这张表拿 rId）
        setRunHyperlinks(runHyperlinksOf(relsXml));
        const paint = patchSlidePaint(
          next,
          background === slide.background ? slide : { ...slide, background },
          { relMap: plan.relMap },
        );
        setRunHyperlinks(undefined);
        if (paint.failures.length > 0) {
          // 失败即保留 pptxgenjs 原样（绝不产出坏包），但要说出来，否则就是静默降级：
          // console 只用于排障，用户可见的提示走 diagnostics → `analyzeExport` 的 paintPatch 损失
          console.warn('[slide export] 绘制补丁跳过：', paint.failures);
          diagnostics?.paintPatchFailures.push(...paint.failures);
        }
        next = paint.xml;
      }
      // 最后一步把 marker 换回用户可见名（marker 只服务于这里的后处理）
      next = restoreElementNames(next, displayNames);
    }
    // 母版背景：pptxgenjs 的 defineSlideMaster 只写纯色（图片/渐变完全不写 p:bg），
    // 这里按 slide 的同一套补丁重写，并给母版部件补上图片关系
    const masterIndex = /^ppt\/slideMasters\/slideMaster(\d+)\.xml$/.exec(name);
    if (masterIndex) {
      const master = doc.masters[Number(masterIndex[1]) - 1];
      if (master) {
        const relsPath = `ppt/slideMasters/_rels/slideMaster${masterIndex[1]}.xml.rels`;
        const relsXml = (await zip.file(relsPath)?.async('string')) ?? '';
        const plan = planPictureFillMedia({
          mediaIds: pictureFillMediaIds([], master.background),
          media: doc.media,
          relsXml,
          mediaPartNames: [
            ...mediaPartNames,
            ...injectedMedia.map((item) => item.path.slice('ppt/media/'.length)),
          ],
        });
        if (plan.relationships) {
          relsUpdates.set(
            relsPath,
            relsXml.replace('</Relationships>', `${plan.relationships}</Relationships>`),
          );
        }
        injectedMedia.push(...plan.media);
        mediaExtensions.push(...plan.extensions);

        const paint = patchPartBackground(next, master.background, { relMap: plan.relMap });
        if (paint.failures.length > 0) {
          console.warn('[slide export] 母版背景补丁跳过：', paint.failures);
          diagnostics?.paintPatchFailures.push(...paint.failures);
        }
        next = paint.xml;
      }
    }
    // 文本结构修正对母版/版式/备注页同样必要（pptxgenjs 的段落在这些部件里也是同一套写法）
    next = fixBulletSizePercent(splitMergedParagraphs(next));
    if (next !== xml) {
      zip.file(name, next);
      changed = true;
    }
  }
  // pptxgenjs 给图表部件按 addChart 调用顺序编号，跨演示文稿还会接着上一个计数器；
  // 按编号排序后与文档里的图表元素一一对应，图表修补才能拿到各自模型（配色 / 轴字号）
  const chartNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/charts\/chart\d+\.xml$/.test(name))
    .sort(
      (left, right) =>
        Number(/(\d+)\.xml$/.exec(left)?.[1]) - Number(/(\d+)\.xml$/.exec(right)?.[1]),
    );
  const chartElements = chartsInOrder(doc);
  for (const [index, name] of chartNames.entries()) {
    const entry = zip.file(name);
    if (!entry) continue;
    const xml = await entry.async('string');
    const next = fixChartXml(xml, chartElements[index]);
    if (next === xml) continue;
    zip.file(name, next);
    changed = true;
  }
  // 一套母版一份主题：pptxgenjs 让 notesMaster 复用 slideMaster 的 theme1.xml，而同一个主题部件
  // 挂两套母版时 PowerPoint 打开就"修复"（它会新建 theme2/theme3 再逐个拆开）。这里先把共享主题克隆出去。
  const themeParts = new Set(
    Object.keys(zip.files).filter((name) => /^ppt\/theme\/[^/]+\.xml$/.test(name)),
  );
  const claimedThemes = new Set<string>();
  const clonedThemes: string[] = [];
  let nextTheme = themeParts.size + 1;
  const masterRels = Object.keys(zip.files).filter((name) =>
    /^ppt\/(?:slide|notes|handout)Masters\/_rels\/[^/]+\.rels$/.test(name),
  );
  for (const relsPath of masterRels) {
    const entry = zip.file(relsPath);
    if (!entry) continue;
    const xml = await entry.async('string');
    let next = xml;
    for (const tag of xml.match(/<Relationship\b[^>]*\/>/g) ?? []) {
      if (!tag.includes('/theme"')) continue;
      const target = /Target="([^"]+)"/.exec(tag)?.[1];
      if (!target) continue;
      const part = resolveRelsTarget(relsPath, target);
      if (!themeParts.has(part)) continue;
      if (!claimedThemes.has(part)) {
        claimedThemes.add(part);
        continue;
      }
      const clone = `ppt/theme/theme${nextTheme}.xml`;
      nextTheme += 1;
      const bytes = await zip.file(part)?.async('uint8array');
      if (!bytes) continue;
      zip.file(clone, bytes);
      themeParts.add(clone);
      clonedThemes.push(clone);
      const newTarget = `${target.replace(/[^/]*$/, '')}${clone.split('/').pop()}`;
      next = next.replace(tag, tag.replace(`Target="${target}"`, `Target="${newTarget}"`));
      changed = true;
    }
    if (next !== xml) zip.file(relsPath, next);
  }
  if (clonedThemes.length > 0) {
    const typesXml = await zip.file('[Content_Types].xml')?.async('string');
    if (typesXml) {
      const additions = clonedThemes
        .filter((part) => !typesXml.includes(`PartName="/${part}"`))
        .map((part) => `<Override PartName="/${part}" ContentType="${THEME_TYPE}"/>`)
        .join('');
      if (additions) {
        zip.file('[Content_Types].xml', typesXml.replace('</Types>', `${additions}</Types>`));
        changed = true;
      }
    }
  }
  for (const item of injectedMedia) {
    zip.file(item.path, item.bytes);
    changed = true;
  }
  for (const [path, xml] of relsUpdates) {
    if (xml === (await zip.file(path)?.async('string'))) continue;
    zip.file(path, xml);
    changed = true;
  }
  if (mediaExtensions.length > 0) {
    const typesPath = '[Content_Types].xml';
    const types = await zip.file(typesPath)?.async('string');
    if (types) {
      const updated = withMediaContentTypes(types, mediaExtensions);
      if (updated !== types) {
        zip.file(typesPath, updated);
        changed = true;
      }
    }
  }
  // pptxgenjs 给每张幻灯片都顺带声明一个 slideMaster{idx+1} Override，多页文档因此引用了不存在的母版部件
  // （PowerPoint 判定为"需要修复"）；这里按包里真实存在的部件裁掉这类悬空声明
  const typesPath = '[Content_Types].xml';
  const typesXml = await zip.file(typesPath)?.async('string');
  if (typesXml) {
    const pruned = pruneOrphanOverrides(typesXml, new Set(Object.keys(zip.files)));
    if (pruned !== typesXml) {
      zip.file(typesPath, pruned);
      changed = true;
    }
  }
  // pptxgenjs 把 notesMasterIdLst 写在 sldIdLst 之后，不合 CT_Presentation 的顺序
  const presentationPath = 'ppt/presentation.xml';
  const presentation = await zip.file(presentationPath)?.async('string');
  if (presentation) {
    const reordered = reorderPresentationParts(presentation);
    if (reordered !== presentation) {
      zip.file(presentationPath, reordered);
      changed = true;
    }
  }
  if (!changed) return bytes;
  const buffer = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });
  return new Uint8Array(buffer);
}

/* ------------------------------- Entry ------------------------------- */

/**
 * Export .pptx with pptxgenjs.
 *
 * Keeps the same `ToolResult<Uint8Array>` contract and error codes as the hand-written channel, so
 * pptx/export.ts can dispatch between the two.
 */
export async function exportPptxPptxGen(
  doc: SlideDoc,
  diagnostics?: PptxExportDiagnostics,
): Promise<ToolResult<Uint8Array>> {
  if (!doc.slides || doc.slides.length === 0) return { ok: false, error: 'EMPTY' };

  try {
    // Dynamic import: pptxgenjs is its own chunk, downloaded only when exporting
    const { default: PptxGenJS } = await import('pptxgenjs');
    const pres = new PptxGenJS() as unknown as PptxPresentation;

    pres.defineLayout({
      name: 'SYNTOOLS_CUSTOM',
      width: toIn(doc.width || 1280),
      height: toIn(doc.height || 720),
    });
    pres.layout = 'SYNTOOLS_CUSTOM';
    if (doc.name) pres.title = doc.name;

    defineMaster(pres, doc);

    const ctx: ExportCtx = {
      doc,
      hyperlinkOf: (element) => {
        const action = actionOf(element);
        return action?.type === 'url' ? { url: action.url } : undefined;
      },
      // 其余动作（跳转页 / 导航 / 播放媒体）在 requiresLegacy 里已被挡在手写通道之外
    };

    for (const slide of doc.slides) {
      await addSlide(pres, slide, ctx);
    }

    const output = await pres.write({ outputType: 'uint8array', compression: true });
    if (output instanceof Uint8Array) {
      return { ok: true, value: await postProcess(output, doc, diagnostics) };
    }
    if (output instanceof ArrayBuffer) {
      return { ok: true, value: await postProcess(new Uint8Array(output), doc, diagnostics) };
    }
    return { ok: false, error: 'EXPORT_FAILED' };
  } catch {
    return { ok: false, error: 'EXPORT_FAILED' };
  }
}

/**
 * Background a slide actually shows: its own when set, otherwise its layout's.
 *
 * The master's background is not part of this fallback — it is written on the master part itself, so
 * slides that inherit from the master stay inherited (and stay editable as a master background).
 */
function effectiveBackground(doc: SlideDoc, slide: Slide): SlideBackground | undefined {
  if (normalizeBackground(slide.background)) return slide.background;
  return doc.layouts.find((item) => item.id === slide.layoutId)?.background;
}

async function addSlide(pres: PptxPres, slide: Slide, ctx: ExportCtx): Promise<void> {
  const pptSlide = pres.addSlide({ masterName: MASTER_NAME });

  // Slide → layout → master: pptxgenjs only knows the master, so a layout background is flattened onto
  // the slide (same treatment the layout's elements get below). Gradients/pictures still need the
  // post-processing patch — this only supplies the fallback colour pptxgenjs understands.
  const background = effectiveBackground(ctx.doc, slide);
  const backgroundFill = normalizeBackground(background);
  if (backgroundFill) {
    pptSlide.background = {
      color: hex(backgroundToColor(background, '#FFFFFF')) ?? 'FFFFFF',
      ...(backgroundFill.type === 'solid' && backgroundFill.alpha !== undefined
        ? { transparency: Math.round((1 - backgroundFill.alpha) * 100) }
        : {}),
    };
  }

  // pptxgenjs's defineSlideMaster produces a single layout and can't express "each slide references a different layout",
  // so the slide's layout elements are written straight onto the slide to keep it visually identical to the canvas.
  const layout = ctx.doc.layouts.find((item) => item.id === slide.layoutId);
  for (const element of layout?.elements ?? []) {
    if (element.visible === false) continue;
    await addElement(pptSlide, element, ctx);
  }

  for (const element of slide.elements) {
    if (element.visible === false) continue;
    await addElement(pptSlide, element, ctx);
  }

  if (slide.notes?.trim()) pptSlide.addNotes(slide.notes.trim());
}

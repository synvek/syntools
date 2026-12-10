/**
 * Slide editor data model contract.
 *
 * Units: the model uses canvas px (96dpi) internally; EMU conversion happens only at the
 * pptx import/export boundary (1 inch = 914400 EMU = 96px → 1px = 9525 EMU, exact).
 */

import type { CommentThread } from '../../../core/comments/model';
import type { ShapeGeometry } from '../../../core/drawing/geometry';
import type { ElementAction } from './action';
import type { PatternPreset } from './patterns';

/** Background/fill with no paint */
export interface NoFill {
  type: 'none';
}

export interface SolidFill {
  type: 'solid';
  /** #RRGGBB */
  color: string;
  /** 0~1, DrawingML alpha (100000 = 100%) already converted */
  alpha?: number;
}

export interface GradientStop {
  /** 0~1 */
  offset: number;
  color: string;
}

export interface GradientFill {
  type: 'gradient';
  /** Linear gradient angle in degrees; converted from pptx clockwise `lin ang` */
  angle?: number;
  stops: GradientStop[];
}

/**
 * Pattern fill (DrawingML `a:pattFill`, P2-S4).
 *
 * `prst` names the DrawingML preset verbatim (`pct20`, `ltDnDiag`, …) so the value can be written
 * to `a:pattFill@prst` and read back without a lookup table; the renderer maps it to a tile.
 */
export interface PatternFill {
  type: 'pattern';
  prst: PatternPreset;
  /** Foreground: the dots or lines */
  fgColor: string;
  /** Background plate behind the pattern */
  bgColor: string;
}

/**
 * Picture fill (DrawingML `a:blipFill`, P2-S4.2).
 *
 * The image lives in `doc.media` like every other picture; only the media id is stored, so a fill
 * and a `p:pic` sharing one asset keep sharing it after a round-trip.
 */
export interface ImageFill {
  type: 'image';
  mediaId: string;
  /** `stretch` scales the picture to the box (cropping overflow); `tile` repeats it at `scale` */
  mode: 'stretch' | 'tile';
  /** Tile scale in percent (100 = source pixel size). Ignored by `stretch` */
  scale?: number;
  /** 0~1, multiplies the picture (Export → `a:alphaModFix`) */
  alpha?: number;
}

export type Fill = NoFill | SolidFill | GradientFill | PatternFill | ImageFill;

/**
 * Slide background form.
 *
 * Historically `background` was a plain color string; since v2 it is a `Fill` (gradients
 * supported). Reading old projects/drafts normalizes it via `normalizeBackground()`, so the
 * `string` branch is kept here for compatibility with existing data.
 */
export type SlideBackground = string | Fill;

export interface Stroke {
  color: string;
  /** Line width in px */
  width: number;
  dash?: number[];
  alpha?: number;
}

export type TextAlign = 'left' | 'center' | 'right' | 'justify';
export type VAlign = 'top' | 'middle' | 'bottom';

export interface RunStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  /** Font size in canvas px @96dpi (1 pt = 4/3 px); the pptx boundary converts both ways */
  size?: number;
  font?: string;
  color?: string;
  /** Letter spacing (pt), maps to DrawingML `a:spc` */
  spacing?: number;
  /**
   * Baseline offset (DrawingML `baseline`, in units of 0.1%).
   * Positive = superscript, negative = subscript; 0 = normal.
   */
  baseline?: number;
  /** Character highlight background (#RRGGBB) */
  highlight?: string;
  /** Run-level hyperlink (DrawingML `a:hlinkClick`) */
  hyperlink?: string;
}

export interface TextRun {
  text: string;
  style?: RunStyle;
}

export interface Paragraph {
  runs: TextRun[];
  align?: TextAlign;
  bullet?: boolean;
  /** Numbered list (DrawingML buAutoNum), mutually exclusive with bullet */
  numbering?: boolean;
  /** Line spacing multiplier (1.2 = 120%) */
  lineSpacing?: number;
  /** Space before/after paragraph (px) */
  spaceBefore?: number;
  spaceAfter?: number;
  /** Indent (px) */
  indent?: number;
}

export interface TextBody {
  paragraphs: Paragraph[];
  anchor?: VAlign;
  wrap?: boolean;
  autoFit?: 'none' | 'autofit';
  /**
   * `a:normAutofit/@fontScale` as a multiplier (75000 → 0.75).
   *
   * PowerPoint stores the shrink it already computed for the shape; keeping it means the canvas
   * starts from the same size PowerPoint uses instead of guessing its own (which used to come out
   * ~20 % smaller). Renderers apply it; on export it is written back into `a:normAutofit`.
   */
  fontScale?: number;
  /** `a:normAutofit/@lnSpcReduction` as a multiplier (10000 → 0.1 line-spacing reduction) */
  lineSpacingReduction?: number;
  /** Inner margins (px) */
  margins?: { left: number; top: number; right: number; bottom: number };
  /** Vertical text (DrawingML `a:bodyPr vert`) */
  vert?: TextVert;
}

/** Text direction */
export type TextVert = 'horz' | 'vert' | 'vert270' | 'wordArtVert';

/**
 * `PathCommand` / `ShapeGeometry` are owned by the shared drawing kernel (P2-6) — the slide
 * model only re-exports them so existing element types keep a single import site.
 */
export type { PathCommand, ShapeGeometry } from '../../../core/drawing/geometry';

export interface PlaceholderRef {
  /** title / body / ctrTitle / subTitle / dt / sldNum / ftr / pic / tbl ... */
  kind: string;
  index?: string;
}

/** Shadow style (subset of DrawingML `a:outerShdw`) */
export interface ShadowStyle {
  color: string;
  /** Blur radius (px, value after EMU conversion) */
  blur: number;
  offsetX: number;
  offsetY: number;
  /** 0~1, defaults to 1 */
  opacity?: number;
}

/** Outer glow (subset of DrawingML `a:glow`): a colored halo around the silhouette */
export interface GlowStyle {
  color: string;
  /** Halo radius in px (DrawingML `rad`) */
  radius: number;
  /** 0~1, defaults to 1 */
  opacity?: number;
}

/** Soft edge (subset of DrawingML `a:softEdge`): the silhouette fades out over `radius` px */
export interface SoftEdgeStyle {
  /** Fade radius in px (DrawingML `rad`) */
  radius: number;
}

/**
 * Inner shadow (subset of DrawingML `a:innerShdw`): darkens the inside of the silhouette along the
 * side opposite to the offset. Same geometry as the outer shadow, but the effect is clipped to the
 * shape, which is exactly why the canvas renderer cannot use Konva's shadow slot (P2-S3.3).
 */
export interface InnerShadowStyle {
  color: string;
  /** Blur radius (px, value after EMU conversion) */
  blur: number;
  offsetX: number;
  offsetY: number;
  /** 0~1, defaults to 1 */
  opacity?: number;
}

interface ElementBase {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Clockwise angle */
  rotation?: number;
  flipX?: boolean;
  flipY?: boolean;
  opacity?: number;
  name?: string;
  /** Locked: cannot be selected or dragged, but still rendered and exported */
  locked?: boolean;
  /** Hidden: not rendered, not exported (visible by default; a missing field means visible) */
  visible?: boolean;
  placeholder?: PlaceholderRef;
  /** Element-level hyperlink (DrawingML `a:hlinkClick`, applies to the whole element) */
  hyperlink?: string;
  /**
   * Internal jump target (S6.3): the id of another slide. Used by summary pages, where each tile
   * jumps to its section. Presentation mode follows it on click.
   *
   * M2-6 起统一走 `action`（`{ type: 'slide' }`），这里保留是因为模板与旧 `.sld` 仍在写；
   * 读取一律通过 `actionOf()`，它按 `action` > `linkToSlideId` > `hyperlink` 的优先级解析。
   */
  linkToSlideId?: string;
  /** 单击动作（M2-6）：跳转页 / 导航 / 播放媒体 / 打开链接，导出与放映共用同一份口径 */
  action?: ElementAction;
  /** Shadow */
  shadow?: ShadowStyle;
  /** Outer glow (P2-S3) */
  glow?: GlowStyle;
  /** Soft edge (P2-S3.2) */
  softEdge?: SoftEdgeStyle;
  /** Inner shadow (P2-S3.3) */
  innerShadow?: InnerShadowStyle;
}

export interface TextElement extends ElementBase {
  type: 'text';
  body: TextBody;
  fill?: Fill;
  stroke?: Stroke;
  cornerRadius?: number;
}

export interface ShapeElement extends ElementBase {
  type: 'shape';
  geom: ShapeGeometry;
  fill?: Fill;
  stroke?: Stroke;
  body?: TextBody;
}

/**
 * 图片裁剪形状（M2-2）：值就是 DrawingML 的 `a:prstGeom prst`，
 * 只收录能用多边形稳定近似、且导出成"图片填充形状"后视觉等价的几种。
 */
export type ImageClipShape = 'ellipse' | 'roundRect' | 'triangle' | 'diamond' | 'hexagon';

export interface ImageElement extends ElementBase {
  type: 'image';
  /** Points to SlideDoc.media */
  mediaId: string;
  /** Crop ratios 0~1 (fraction cropped from left/top/right/bottom) */
  crop?: { left: number; top: number; right: number; bottom: number };
  /**
   * 色调调整（M2-2）：-100 ~ 100，0 = 原样。
   * 对应 DrawingML `a:lum` 的 `bright` / `contrast`，所以只放这两个能双向表达的值——
   * 饱和度在 OOXML 里没有等价节点，加了就变成"只在屏幕上生效"。
   */
  adjust?: { brightness?: number; contrast?: number };
  /** 裁剪为形状（M2-2）；缺省 = 矩形 */
  clipShape?: ImageClipShape;
  cornerRadius?: number;
  stroke?: Stroke;
}

/**
 * 媒体播放触发方式（M2-1）。
 *
 * - `click`：单击播放（导出后在 PowerPoint 里也是点一下才播）
 * - `auto`：进入该页自动播放
 * - `across`：跨幻灯片播放。本地放映与导出都退化为 `auto`（单页宿主没有"上一页继续"的图层，
 *   导出侧也不写 `p:timing` 的媒体节点），差异记录在计划的 M2-1 偏差里。
 */
export type MediaPlayTrigger = 'click' | 'auto' | 'across';

/**
 * 视频元素（M2-1）：字节放在 `SlideDoc.media`，元素只保存 `mediaId` 与播放参数。
 *
 * `posterMediaId` 是封面图；缺省时导出用内置 1×1 透明 PNG 兜底（`a:blip` 是 `p:pic` 的必需子元素）。
 */
export interface VideoElement extends ElementBase {
  type: 'video';
  mediaId: string;
  posterMediaId?: string;
  playTrigger?: MediaPlayTrigger;
  loop?: boolean;
  /** 0~100，缺省 100（仅本地放映生效；导出不写音量节点） */
  volume?: number;
}

/** 音频元素（M2-1）：画布上是一条带图标的占位条，导出为 PowerPoint 的音频图标 */
export interface AudioElement extends ElementBase {
  type: 'audio';
  mediaId: string;
  playTrigger?: MediaPlayTrigger;
  loop?: boolean;
  volume?: number;
}

/** Arrow head/tail style (DrawingML `a:headEnd` / `a:tailEnd`). */
export type ArrowKind = 'none' | 'arrow' | 'triangle' | 'diamond' | 'oval' | 'stealth';

/**
 * Connector endpoint binding. When `shapeId` is set, the endpoint follows the shape's
 * connection site (`site`, 0–7 clockwise from top); otherwise the point stays free.
 */
export interface ConnectorEnd {
  shapeId?: string;
  /** Connection site index: 0 top, 2 right, 4 bottom, 6 left (odd values are corners). */
  site?: number;
  /**
   * 沿该边的归一化位置（0..1，缺省 0.5 = 边中点），角点站点忽略。
   *
   * `a:stCxn/@idx` 只说明贴在哪条边，真实端点由连接线自己的 `a:xfrm` 决定：PowerPoint 允许线从
   * 矩形的右上角接到另一个矩形的左上角，而两者的站点仍分别记作"右边 / 左边"。
   */
  offset?: number;
}

export interface LineElement extends ElementBase {
  type: 'line';
  /** Start/end points (offsets relative to x/y, in the pre-rotation coordinate system) */
  points: number[];
  stroke: Stroke;
  /** Arrow at the start of the line */
  head?: ArrowKind;
  /** Arrow at the end of the line */
  tail?: ArrowKind;
  /** Start endpoint bound to a shape connection site */
  startCxn?: ConnectorEnd;
  /** End endpoint bound to a shape connection site */
  endCxn?: ConnectorEnd;
  /** Routing for bound connectors; free lines stay straight */
  route?: 'straight' | 'elbow';
}

/**
 * 单元格某条边：颜色字符串 = 该边用这个颜色；`null` = 显式不画这条边；缺省 = 沿用 `TableElement.borderColor`。
 *
 * 语义与 PowerPoint 一致：边框属于单元格，共享边由两侧各自决定。所以删掉左邻的右边框后，
 * 这条线仍会因为本格的左边框存在而可见——要彻底去掉必须两侧都删。
 */
export type TableCellBorders = Partial<Record<'top' | 'right' | 'bottom' | 'left', string | null>>;

export interface TableCell {
  text: string;
  /**
   * 富文本 run（导入时保留混排样式，例如"**Bold** then regular"）。
   *
   * `text` 是纯文本镜像，画布未识别 `runs` 的路径与文本编辑仍然改它；有 `runs` 时导出与渲染
   * 以 `runs` 为准，编辑文字/整格样式会把 `runs` 清掉（见 `store.patchTableCell`）。
   */
  runs?: TextRun[];
  fill?: string;
  color?: string;
  bold?: boolean;
  /** 字号，画布 px @96dpi（同 RunStyle.size） */
  size?: number;
  align?: TextAlign;
  valign?: VAlign;
  colSpan?: number;
  rowSpan?: number;
  /** 逐边边框（M2-3）；未列出的边沿用表格统一边框色 */
  borders?: TableCellBorders;
  /**
   * Cells covered by a merge (DrawingML hMerge / vMerge="1").
   * OOXML requires these cells to still exist (they just don't paint content), so the model keeps
   * them with a marker: removing them from the row array would misalign colWidths against grid columns.
   */
  covered?: boolean;
  /** Covered direction: h = horizontal merge from the left neighbor, v = vertical merge from above */
  coveredBy?: 'h' | 'v';
}

/**
 * 表格配色方案（M2-3）。只决定"没有被单元格显式覆盖"的底色 / 字色 / 边框色，
 * 具体色值在 `model/tableStyle.ts`，导入的 pptx 没有这个概念时按 `office` 处理。
 */
export type TableStyleId = 'office' | 'accent' | 'grid' | 'minimal' | 'sand' | 'dark';

export interface TableElement extends ElementBase {
  type: 'table';
  rows: TableCell[][];
  /** Sum of column widths ≈ width (px) */
  colWidths: number[];
  rowHeights: number[];
  headerRow?: boolean;
  bandRow?: boolean;
  borderColor?: string;
  /** 配色方案；缺省按 `office` 渲染与导出 */
  style?: TableStyleId;
  /**
   * 源文件的 `a:tblPr/a:tableStyleId`（PowerPoint 内置表样式 GUID）。
   *
   * - `undefined`：编辑器新建的表，导出时把 `style` 调色板烘焙成显式色值；
   * - `null`：源文件没有引用表样式（走文档 `tableStyles.xml` 的默认样式）；
   * - `'…'`：源文件的样式 GUID，原样写回。
   *
   * 后两种属于"继承样式"：只写单元格显式声明的填充/边框，字号缺省交给样式表，
   * 否则烘焙出来的灰边框会盖掉样式自己的边框（M6-1）。
   */
  styleId?: string | null;
}

/**
 * Group element.
 *
 * Coordinates: `children` x/y are relative to the **group origin**, matching the DrawingML
 * `p:grpSp` chOff/chExt sub-coordinate semantics (export writes chOff=(0,0), chExt=(w,h)).
 * At render time children attach directly to a Konva.Group already at group.x/y — no double origin.
 */
export interface GroupElement extends ElementBase {
  type: 'group';
  children: SlideElement[];
}

export interface PlaceholderElement extends ElementBase {
  type: 'placeholder';
  /** Original pptx element type, e.g. chart / diagram / oleObj */
  sourceKind: string;
  label: string;
}

/**
 * Chart type. Names align with pptxgenjs `ChartType` so export maps them via a lookup.
 * The render side draws them offscreen with echarts into a bitmap.
 */
export type ChartType =
  'bar' | 'barStacked' | 'barPercent' | 'line' | 'pie' | 'doughnut' | 'area' | 'scatter' | 'radar';

export interface ChartSeries {
  name: string;
  values: number[];
}

/** Chart visual toggles; field names match pptxgenjs chart options so they pass through as-is */
export interface ChartOptions {
  legend?: boolean;
  /**
   * 图例位置（DrawingML `c:legendPos`）。PowerPoint 的默认位置在右侧，画布一直画在下方，
   * 所以缺省按 `b` 处理：两边必须一致，否则同一个图表在画布和 PowerPoint 里长得不一样。
   */
  legendPosition?: 'r' | 'l' | 't' | 'b';
  dataLabels?: boolean;
  /**
   * 数据标签位置（DrawingML `c:dLblPos`）：outEnd = 轴外侧（柱子上方）、ctr = 段内居中、
   * inEnd = 轴内侧顶端。缺省时按 PowerPoint 的默认取簇状 outEnd / 堆叠 ctr。
   */
  dataLabelPosition?: 'outEnd' | 'ctr' | 'inEnd';
  /** 数据标签字号（pt，取自 `c:dLbls/c:txPr`）；缺省表示沿用主题默认，不写死 */
  dataLabelFontSize?: number;
  /** 数值轴主网格线（水平线）；`c:valAx/c:majorGridlines` */
  gridLines?: boolean;
  /** 分类轴主网格线（垂直线）；`c:catAx/c:majorGridlines`，PowerPoint 默认不开 */
  catGridLines?: boolean;
  /** 坐标轴标签字号（pt，取自 `c:catAx|c:valAx/c:txPr`）；缺省表示沿用主题默认，不写死 */
  axisFontSize?: number;
  /** 图表标题字号（pt，取自 `c:title/c:tx/c:rich` 的 `defRPr/@sz`）；缺省表示沿用 PowerPoint 默认 */
  titleFontSize?: number;
  /** Custom palette (#RRGGBB); defaults to theme accent colors */
  palette?: string[];
}

export interface ChartElement extends ElementBase {
  type: 'chart';
  chartType: ChartType;
  /** Category axis labels */
  categories: string[];
  series: ChartSeries[];
  options?: ChartOptions;
  /** Title (optional) */
  title?: string;
  /**
   * Render cache invalidation marker: increments when data or palette changes,
   * letting the render layer decide whether to rebuild the echarts instance.
   */
  revision?: number;
}

export interface FormulaElement extends ElementBase {
  type: 'formula';
  /** LaTeX source */
  latex: string;
  /** Render font size (px) */
  fontSize?: number;
  color?: string;
}

export interface IconElement extends ElementBase {
  type: 'icon';
  /** Built-in icon id from `model/icons.ts` */
  iconId: string;
  /** Monochrome icon tint (#RRGGBB); defaults to the SVG's own color */
  color?: string;
}

export type SlideElement =
  | TextElement
  | ShapeElement
  | ImageElement
  | VideoElement
  | AudioElement
  | LineElement
  | TableElement
  | GroupElement
  | PlaceholderElement
  | ChartElement
  | FormulaElement
  | IconElement;

/**
 * 页面切换效果（P2-5 / M2-5）：淡出 / 推入 / 擦除 / 拆分 / 覆盖 / 缩放。
 * 这六种都能直接映射到 ECMA-376 的标准 `p:transition` 子元素，播放层也各有等价实现；
 * 其余效果导入时降级为"无"并进保真提示。
 */
export type SlideTransitionType = 'none' | 'fade' | 'push' | 'wipe' | 'split' | 'cover' | 'zoom';

export interface SlideTransition {
  type: SlideTransitionType;
  /** ms */
  duration: number;
  advanceOnClick: boolean;
}

/**
 * 入场效果（M2-5）：淡入 / 飞入 / 擦除 / 出现。
 * `appear` 没有补间（PowerPoint 里就是"瞬间出现"），播放层与 `p:timing` 都按"只置可见"处理。
 */
export type AnimationEffect = 'fadeIn' | 'flyIn' | 'wipeIn' | 'appear';

/** 触发方式：单击 / 与上一动画同时 / 上一动画之后 */
export type AnimationTrigger = 'onClick' | 'withPrevious' | 'afterPrevious';

export interface AnimationStep {
  id: string;
  elementId: string;
  effect: AnimationEffect;
  /** 动画本身时长（ms） */
  duration: number;
  /** 相对触发点的延迟（ms） */
  delay: number;
  trigger: AnimationTrigger;
}

export interface Slide {
  id: string;
  layoutId?: string;
  /** Slide background; falls back to layout/master when unset */
  background?: SlideBackground;
  elements: SlideElement[];
  notes?: string;
  /**
   * Hidden slide: still in the deck, still editable, but skipped when presenting and when printing
   * (PowerPoint's `p:sld@show="0"`). A missing field means visible.
   */
  hidden?: boolean;
  /** 页面切换；缺省表示无切换 */
  transition?: SlideTransition;
  /** 入场动画，按顺序播放（顺序即动画窗格里的次序） */
  animations?: AnimationStep[];
}

export interface SlideLayout {
  id: string;
  masterId: string;
  name?: string;
  /** Placeholder geometry on the layout (always carries a PlaceholderRef) */
  elements: SlideElement[];
  background?: SlideBackground;
}

export interface SlideMaster {
  id: string;
  name?: string;
  /** Shared elements on the master (logo, slide-number placeholder, ...) */
  elements: SlideElement[];
  background?: SlideBackground;
}

export interface ThemeFonts {
  latin: string;
  ea?: string;
  cs?: string;
}

export interface SlideTheme {
  name: string;
  /** DrawingML clrScheme: dk1/lt1/dk2/lt2/accent1..6/hlink/folHlink → #RRGGBB */
  colors: Record<string, string>;
  majorFont: ThemeFonts;
  minorFont: ThemeFonts;
}

export interface MediaAsset {
  id: string;
  mime: string;
  width: number;
  height: number;
  bytes?: Uint8Array;
  /** Runtime-resolved objectURL (not persisted) */
  url?: string;
  /**
   * 媒体类型（M2-1，schema v6）。
   *
   * 旧文档没有这个字段，读取侧统一用 `mediaKind()` 判定（缺省按 `mime` 前缀推断），
   * 迁移只做一次固化，不作为唯一判据。
   */
  kind?: 'image' | 'video' | 'audio';
}

/**
 * Section (PowerPoint's `p14:sectionLst`): a named run of consecutive slides, identified by its
 * first slide. The name is user-editable and exported as-is.
 */
export interface SlideSection {
  id: string;
  name: string;
  /** First slide of the section; the section runs until the next section's start slide */
  startSlideId: string;
}

export interface SlideDoc {
  id: string;
  name: string;
  /** Comment threads (P1-2); anchored to elements or page points, persisted with the document */
  comments?: CommentThread[];
  /**
   * Sections (P2-S6). Stored as **boundaries** — the section owns its `startSlideId` and everything
   * up to the next section — because a boundary survives add / delete / reorder without bookkeeping,
   * while an explicit id list would go stale on every structural edit.
   */
  sections?: SlideSection[];
  /** Slide size (px @96dpi) */
  width: number;
  height: number;
  theme: SlideTheme;
  masters: SlideMaster[];
  layouts: SlideLayout[];
  slides: Slide[];
  media: Record<string, MediaAsset>;
  /** Increments on every structural change, used to invalidate thumbnail caches */
  version: number;
  /**
   * Document schema version (distinct from the `version` change counter).
   * v1 = solid backgrounds; v2 = Fill backgrounds + chart/formula/icon elements + run-level extras.
   * Reading old data upgrades to `CURRENT_SCHEMA_VERSION` via `model/migrate.ts`.
   */
  schemaVersion?: number;
}

import type { ToolResult } from '@/core/types';
import JSZip from 'jszip';
import { emuToPx, ptToPx, pxToEmu } from '../../../core/drawing/geometry';
import { createDoc, createId, SCHEMA_VERSION } from '../model/factory';
import { offsetAlongSite, siteFromOoxml, withResolvedConnectors } from '../model/connectors';
import { createMediaFromBytes, detectMediaMime, mimeFromFilename } from '../model/media';
import { normalizeChartData } from '../model/chart';
import { isPatternPreset } from '../model/patterns';
import { isImageClipShape } from '../model/imageClip';
import type { ElementAction } from '../model/action';
import type {
  ChartElement,
  ChartOptions,
  ChartSeries,
  ChartType,
  ConnectorEnd,
  Fill,
  ImageElement,
  LineElement,
  MediaAsset,
  Paragraph,
  PlaceholderRef,
  RunStyle,
  ShapeElement,
  SlideBackground,
  SlideDoc,
  SlideElement,
  SlideLayout,
  SlideMaster,
  SlideTheme,
  Stroke,
  TableCell,
  TableCellBorders,
  TableElement,
  TextAlign,
  TextBody,
  TextElement,
  TextRun,
  TextVert,
  VAlign,
} from '../model/types';
import type { ImportReport } from '../store';
import { DEFAULT_SECTION_NAME, hasSections } from '../model/sections';
import { readSections, sectionsFromStarts } from './sections';
import { mathRunsOf, ommlRuns } from './omml';
import { importPptxInWorker } from './importClient';
import { readCommentAuthors, readSlideComments } from './comments';
import type { CommentThread } from '../../../core/comments/model';
import { parseSlideMotion } from './timingImport';
import {
  parseGlow,
  parseInnerShadow,
  parseShadow,
  parseSoftEdge,
  parseShapeFill,
  parseStroke,
  resolveColorNode,
  type Palette,
} from './color';
import {
  normalizePartPath,
  readFileBuffer,
  readBinaryPart,
  readRels,
  readTextPart,
  readXfrm,
  type Relationship,
  type Xfrm,
} from './opc';
import { applyClrMap, parseBackgroundColor, parseClrMap, parseTheme } from './theme';
// P3-1.0: geometry reading is shared with the docx/xlsx shape layers
import { parseShapeGeometry } from '../../../core/drawing/drawingml';
import {
  attr,
  boolAttr,
  childOf,
  childrenNamed,
  childrenOf,
  collect,
  findFirst,
  localNameOf,
  numAttr,
  parseXml,
  relAttr,
  textOf,
  type XmlNode,
} from './xml';

/** PPTX import: OPC unpacking → DrawingML parsing → SlideDoc (unsupported elements degrade to placeholder boxes) */

/**
 * 300 MB (M0-5). Real decks in the wild routinely carry 100 MB+ of imagery, so the old 50 MB ceiling
 * rejected valid files. Parsing now runs in a worker when one is available, so the larger ceiling does
 * not block the UI thread.
 */
export const MAX_IMPORT_BYTES = 300 * 1024 * 1024;

export type SlideImportErrorCode =
  'EMPTY' | 'NOT_PPTX' | 'UNSUPPORTED_LEGACY_PPT' | 'TOO_LARGE' | 'IMPORT_FAILED';

export type ImportKind = 'pptx' | 'legacy-ppt' | 'unsupported';

export function resolveImportKind(filename: string): ImportKind {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith('.pptx') || lower.endsWith('.pptm')) return 'pptx';
  if (lower.endsWith('.ppt') || lower.endsWith('.dps') || lower.endsWith('.key'))
    return 'legacy-ppt';
  return 'unsupported';
}

export function checkImportFile(file: { name: string; size: number }): ToolResult<void> {
  const kind = resolveImportKind(file.name);
  if (kind === 'legacy-ppt') return { ok: false, error: 'UNSUPPORTED_LEGACY_PPT' };
  if (kind !== 'pptx') return { ok: false, error: 'NOT_PPTX' };
  if (file.size > MAX_IMPORT_BYTES) {
    return {
      ok: false,
      error: 'TOO_LARGE',
      params: { max: Math.round(MAX_IMPORT_BYTES / 1024 / 1024) },
    };
  }
  return { ok: true, value: undefined };
}

/** Placeholder geometry (page coordinates, px) */
type Rect = { x: number; y: number; width: number; height: number };

/** Default run styles of one style group, indexed by paragraph level (0 = lvl1pPr) */
type StyleLevels = (RunStyle | undefined)[];

/**
 * `p:txStyles` from the master (or a layout override), one group per placeholder family.
 *
 * Office decks routinely leave the run properties of a title/body placeholder empty and get the
 * size, weight and colour from here — the canvas used to fall back to its own default, so titles
 * imported much smaller (and black) than PowerPoint shows.
 */
interface TextStyles {
  title?: StyleLevels;
  body?: StyleLevels;
  other?: StyleLevels;
}

interface ImportContext {
  zip: JSZip;
  media: Record<string, MediaAsset>;
  mediaByPart: Map<string, string>;
  seq: number;
  placeholders: number;
  skipped: Set<string>;
  /** Placeholder geometry of the current layout (master included as fallback), inherited by slide placeholders without an xfrm */
  layoutPlaceholders: Map<string, Rect>;
  /** DrawingML shape id (cNvPr@id) → imported element id, so connectors can resolve stCxn/endCxn */
  shapeIdMap: Map<string, string>;
  /** Connectors whose bindings are resolved once the whole spTree has been parsed */
  connectorRefs: {
    element: LineElement;
    start?: { id: string; site?: number };
    end?: { id: string; site?: number };
  }[];
  /** Relationships of the part being parsed: hyperlinks live in a rel (`r:id`), not inline */
  rels: Map<string, Relationship>;
  /** 当前解析的 part 路径：内部跳转的目标是相对路径，需要它来拼绝对路径 */
  part: string;
  /** Text styles inherited from the current slide's master/layout (`p:txStyles`) */
  textStyles?: TextStyles;
  /** Placeholder `a:lstStyle` overrides (master merged with layout), keyed by `kind:idx` */
  placeholderTextStyles?: Map<string, StyleLevels>;
}

function nextId(ctx: ImportContext, prefix: string): string {
  ctx.seq += 1;
  return `${prefix}_${ctx.seq}`;
}

/** Theme reference such as '+mj-lt' → real font name */
function resolveTypeface(raw: string | undefined, theme: SlideTheme): string | undefined {
  if (!raw) return undefined;
  const map: Record<string, string | undefined> = {
    '+mj-lt': theme.majorFont.latin,
    '+mj-ea': theme.majorFont.ea,
    '+mj-cs': theme.majorFont.cs,
    '+mn-lt': theme.minorFont.latin,
    '+mn-ea': theme.minorFont.ea,
    '+mn-cs': theme.minorFont.cs,
  };
  const resolved = map[raw];
  // 主题自己也可能用 '+mn-lt' 占位（默认主题就是），此时不能把它当成字体名写进模型
  if (!resolved || resolved.startsWith('+')) return raw.startsWith('+') ? undefined : raw;
  return resolved;
}

function emuPx(value: number | undefined): number {
  return value === undefined ? 0 : emuToPx(value);
}

/** `nv…Pr/cNvPr` of an element (the node carrying its name, hyperlink and DrawingML id) */
function cNvPrOf(node: XmlNode, nvTag: string): XmlNode | undefined {
  return childOf(childOf(node, nvTag), 'cNvPr');
}

/** Element name from `cNvPr/@name`; PowerPoint fills this in for every object */
function nameOf(node: XmlNode, nvTag: string): string | undefined {
  const name = attr(cNvPrOf(node, nvTag), 'name');
  return name && name.trim() ? name.trim() : undefined;
}

/**
 * `cNvPr/@hidden="1"`: the object still exists in the file but isn't painted.
 * Importing it as visible flipped hidden helper objects into the deck on the first save.
 */
function hiddenOf(node: XmlNode, nvTag: string): boolean {
  return boolAttr(cNvPrOf(node, nvTag), 'hidden');
}

/**
 * `a:spLocks/@noSelect="1"` (PowerPoint's Selection Pane → Lock) → the model's `locked`.
 *
 * A locked shape stays on the slide but can't be picked, dragged or resized — ignoring the flag
 * made "locked" objects freely movable after an import. Each element family uses its own lock node.
 */
function lockedOf(node: XmlNode, nvTag: string, lockTag: string): boolean {
  // The lock element sits inside the `p:cNv*` holder: nvSpPr → cNvSpPr → a:spLocks
  const holder = childOf(childOf(node, nvTag), nvTag.replace(/^nv/, 'cNv'));
  return boolAttr(childOf(holder, lockTag), 'noSelect');
}

/**
 * `a:hlinkClick/@r:id` → URL.
 *
 * Hyperlinks are OPC relationships (`TargetMode="External"`); internal jump links use
 * `action="ppaction://..."` with no relationship and are skipped (no URL to open).
 */
function hyperlinkOf(node: XmlNode | undefined, ctx: ImportContext): string | undefined {
  const rId = attr(childOf(node, 'hlinkClick'), 'r:id');
  if (!rId) return undefined;
  const rel = ctx.rels.get(rId);
  if (!rel || !rel.external) return undefined;
  const url = rel.target.trim();
  return url.length > 0 ? url : undefined;
}

/** `ppaction://hlinkshowjump?jump=…` 的取值 → 导航动作 */
const NAV_JUMP_ACTIONS: Record<string, ElementAction> = {
  nextslide: { type: 'next' },
  previousslide: { type: 'prev' },
  firstslide: { type: 'first' },
  lastslide: { type: 'last' },
};

/**
 * M2-6：元素级 `cNvPr/a:hlinkClick` → 动作。
 *
 * 与 `hyperlinkOf` 的区别是不再"只认外链"：跳转页（`ppaction://hlinksldjump` + slide 关系）
 * 与导航（`ppaction://hlinkshowjump?jump=…`，无关系）都要还原，否则一存一开就变成没动作。
 * 内部跳转的 slide id 直接用规范化后的 part 路径 —— 导入侧 slide 的 id 就是 part 路径。
 */
function elementActionOf(node: XmlNode | undefined, ctx: ImportContext): ElementAction | undefined {
  const click = childOf(node, 'hlinkClick');
  if (!click) return undefined;
  const action = attr(click, 'action') ?? '';
  // 视频/音频的 cNvPr 一定带这个标记，它不是用户动作
  if (action === 'ppaction://media') return undefined;

  const jump = /hlinkshowjump\?jump=(\w+)/.exec(action);
  const nav = jump ? NAV_JUMP_ACTIONS[jump[1]] : undefined;
  if (nav) return nav;

  const rId = attr(click, 'r:id');
  const rel = rId ? ctx.rels.get(rId) : undefined;
  if (!rel) return undefined;
  if (action === 'ppaction://hlinksldjump') {
    if (rel.external) return undefined;
    return { type: 'slide', slideId: normalizePartPath(ctx.part, rel.target) };
  }
  if (!rel.external) return undefined;
  const url = rel.target.trim();
  return url ? { type: 'url', url } : undefined;
}

/** rPr → RunStyle */
function parseRunStyle(
  node: XmlNode | undefined,
  palette: Palette,
  theme: SlideTheme,
  ctx: ImportContext,
): RunStyle | undefined {
  if (!node) return undefined;
  const style: RunStyle = {};
  // a:sz is 1/100 pt while the model stores canvas px @96dpi. Without the conversion a 20 pt run
  // (sz="2000") would render at 20 px = 15 pt, i.e. 25 % smaller than PowerPoint — enough to make a
  // deliberately overflowing text box fit, which is exactly the "text outside the shape is missing" bug.
  const size = numAttr(node, 'sz');
  if (size !== undefined) style.size = ptToPx(size / 100);
  // Latin text is written to a:latin, but CJK decks frequently set only a:ea (or a:cs); falling back
  // keeps the run's typeface instead of silently resetting it to the theme font
  const typeface =
    attr(childOf(node, 'latin'), 'typeface') ??
    attr(childOf(node, 'ea'), 'typeface') ??
    attr(childOf(node, 'cs'), 'typeface');
  const font = resolveTypeface(typeface, theme);
  if (font) style.font = font;
  const resolved = resolveColorNode(childOf(node, 'solidFill'), palette);
  if (resolved) style.color = resolved.color;
  // Explicit `b="0"` / `i="0"` has to be recorded too: a run that turns bold off must override the
  // bold inherited from p:txStyles / a:lstStyle, not keep it
  const bold = attr(node, 'b');
  if (bold !== undefined) style.bold = bold === '1';
  const italic = attr(node, 'i');
  if (italic !== undefined) style.italic = italic === '1';
  // Any underline style (sng / dbl / heavy / dotted …) collapses onto the model's boolean flag
  const underline = attr(node, 'u');
  if (underline && underline !== 'none') style.underline = true;
  const strike = attr(node, 'strike');
  if (strike && strike !== 'noStrike') style.strike = true;
  // `a:spc` is letter spacing in 1/100 pt; the model stores points
  const spacing = numAttr(node, 'spc');
  if (spacing !== undefined) style.spacing = spacing / 100;
  // `a:baseline` is an ST_Percentage (30000 = 30%); the model keeps the same units
  const baseline = numAttr(node, 'baseline');
  if (baseline !== undefined && baseline !== 0) style.baseline = baseline;
  // `a:highlight` is a colour container, same shape as a:solidFill
  const highlight = resolveColorNode(childOf(node, 'highlight'), palette);
  if (highlight) style.highlight = highlight.color;
  // Run hyperlinks used to be dropped, so every imported link became plain text
  const link = hyperlinkOf(node, ctx);
  if (link) style.hyperlink = link;
  return Object.keys(style).length > 0 ? style : undefined;
}

/** One style group (`p:titleStyle` …) → level-indexed default run styles */
function parseStyleLevels(
  container: XmlNode | undefined,
  palette: Palette,
  theme: SlideTheme,
  ctx: ImportContext,
): StyleLevels | undefined {
  if (!container) return undefined;
  const levels: StyleLevels = [];
  let found = false;
  for (const child of childrenOf(container)) {
    const level = /^lvl(\d)pPr$/.exec(localNameOf(child));
    if (!level) continue;
    // The group's run properties sit on a:defRPr (the defaults for that outline level)
    const style = parseRunStyle(childOf(child, 'defRPr'), palette, theme, ctx);
    if (!style) continue;
    levels[Number(level[1]) - 1] = style;
    found = true;
  }
  return found ? levels : undefined;
}

/** `p:txStyles` (titleStyle / bodyStyle / otherStyle) → per-family level defaults */
function parseTxStyles(
  node: XmlNode | undefined,
  palette: Palette,
  theme: SlideTheme,
  ctx: ImportContext,
): TextStyles | undefined {
  if (!node) return undefined;
  const styles: TextStyles = {
    title: parseStyleLevels(childOf(node, 'titleStyle'), palette, theme, ctx),
    body: parseStyleLevels(childOf(node, 'bodyStyle'), palette, theme, ctx),
    other: parseStyleLevels(childOf(node, 'otherStyle'), palette, theme, ctx),
  };
  return styles.title || styles.body || styles.other ? styles : undefined;
}

/** Per-level merge: `override` wins wherever it defines a level */
function mergeStyleLevels(
  base: StyleLevels | undefined,
  override: StyleLevels | undefined,
): StyleLevels | undefined {
  if (!base) return override;
  if (!override) return base;
  return Array.from({ length: Math.max(base.length, override.length) }, (_unused, index) =>
    base[index] && override[index]
      ? { ...base[index], ...override[index] }
      : (override[index] ?? base[index]),
  );
}

/**
 * `a:lstStyle` overrides for the placeholders of one layout/master part, keyed by `kind:idx`.
 *
 * A layout has no `p:txStyles` of its own — its text overrides live in each placeholder's
 * `p:txBody/a:lstStyle`, between the master's txStyles and the slide's own run properties.
 */
function mergePlaceholderStyles(
  base: Map<string, StyleLevels>,
  override: Map<string, StyleLevels>,
): Map<string, StyleLevels> {
  const merged = new Map(base);
  for (const [key, levels] of override) {
    const combined = mergeStyleLevels(merged.get(key), levels);
    if (combined) merged.set(key, combined);
  }
  return merged;
}

/** Which `p:txStyles` family a shape's text belongs to */
function styleGroupOf(placeholder: PlaceholderRef | undefined): keyof TextStyles {
  const kind = placeholder?.kind;
  if (kind === 'title' || kind === 'ctrTitle') return 'title';
  if (kind === 'body' || kind === 'subTitle' || kind === 'obj') return 'body';
  return 'other';
}

/**
 * Effective default run styles for a placeholder, following the DrawingML hierarchy:
 * master `p:txStyles` → master/layout placeholder `a:lstStyle` → the shape's own `a:lstStyle`.
 */
function inheritedStyleLevels(
  ctx: ImportContext,
  placeholder: PlaceholderRef | undefined,
  own: StyleLevels | undefined,
): StyleLevels | undefined {
  if (!placeholder) return own;
  const key = `${placeholder.kind}:${placeholder.index ?? ''}`;
  const placeholderLevels =
    ctx.placeholderTextStyles?.get(key) ?? ctx.placeholderTextStyles?.get(`${placeholder.kind}:`);
  return mergeStyleLevels(
    mergeStyleLevels(ctx.textStyles?.[styleGroupOf(placeholder)], placeholderLevels),
    own,
  );
}

const ALIGN_MAP: Record<string, TextAlign> = {
  l: 'left',
  ctr: 'center',
  r: 'right',
  just: 'justify',
};

const ANCHOR_MAP: Record<string, VAlign> = {
  t: 'top',
  ctr: 'middle',
  b: 'bottom',
};

/** a:bodyPr/@vert values the model can render (eaVert / mongolianVert have no renderer support) */
const TEXT_VERT_VALUES = new Set(['horz', 'vert', 'vert270', 'wordArtVert']);

/** Own run properties win; anything they leave out comes from the inherited default style */
function mergeRunStyle(
  inherited: RunStyle | undefined,
  own: RunStyle | undefined,
): RunStyle | undefined {
  if (!inherited) return own;
  if (!own) return { ...inherited };
  return { ...inherited, ...own };
}

/** p:txBody → TextBody; returns undefined when there is no visible text */
function parseTextBody(
  node: XmlNode | undefined,
  palette: Palette,
  theme: SlideTheme,
  ctx: ImportContext,
  defaults?: StyleLevels,
): TextBody | undefined {
  if (!node) return undefined;
  const paragraphs: Paragraph[] = [];
  for (const pNode of childrenNamed(node, 'p')) {
    const pPr = childOf(pNode, 'pPr');
    // a:pPr/@lvl selects the outline level (lvl1pPr … lvl9pPr); the inherited default follows it
    const level = numAttr(pPr, 'lvl') ?? 0;
    // a:pPr/a:defRPr sits between the inherited style and the run's own rPr in the hierarchy
    const paragraphStyle = mergeRunStyle(
      defaults?.[level],
      parseRunStyle(childOf(pPr, 'defRPr'), palette, theme, ctx),
    );
    const runs = [];
    for (const item of childrenOf(pNode)) {
      const kind = localNameOf(item);
      if (kind === 'r') {
        const text = textOf(childOf(item, 't'));
        runs.push({
          text,
          style: mergeRunStyle(
            paragraphStyle,
            parseRunStyle(childOf(item, 'rPr'), palette, theme, ctx),
          ),
        });
      } else if (kind === 'fld') {
        // Field (slide number / date / slide index): structured like a:r (rPr + t),
        // previously skipped wholesale, so content like "slide X" silently disappeared
        const text = textOf(childOf(item, 't'));
        runs.push({
          text,
          style: mergeRunStyle(
            paragraphStyle,
            parseRunStyle(childOf(item, 'rPr'), palette, theme, ctx),
          ),
        });
      } else if (kind === 'br') {
        runs.push({ text: '\n' });
      } else if (kind === 'AlternateContent') {
        // 公式（a14:m / m:oMath）：不解析就是一整段空白，P08 页面因此什么都没有
        runs.push(
          ...mathRunsOf(item, (rPr) =>
            mergeRunStyle(paragraphStyle, parseRunStyle(rPr, palette, theme, ctx)),
          ),
        );
      } else if (kind === 'm') {
        // PowerPoint 的原生写法是 `a:p/a14:m/m:oMathPara`，外面并没有 `mc:AlternateContent`
        // （`pptx-04` 的样本是嵌套写法，`pptx-00` 是直接写法）。只认 AlternateContent 时整条公式
        // 被丢掉，形状既没有文字也没有 txBody，导出后 PowerPoint 里就是“公式缺失”。
        runs.push(
          ...ommlRuns(item, (rPr) =>
            mergeRunStyle(paragraphStyle, parseRunStyle(rPr, palette, theme, ctx)),
          ),
        );
      }
    }
    // a:lnSpc/a:spcPct and a:spcBef/a:spcPts sit one level deeper than pPr — reading the
    // wrapper node directly always yielded undefined, so line spacing / paragraph spacing never
    // survived an import
    const lineSpacingPct = numAttr(childOf(childOf(pPr, 'lnSpc'), 'spcPct'), 'val');
    const spaceBef = numAttr(childOf(childOf(pPr, 'spcBef'), 'spcPts'), 'val');
    const spaceAft = numAttr(childOf(childOf(pPr, 'spcAft'), 'spcPts'), 'val');
    paragraphs.push({
      runs: runs.length > 0 ? runs : [{ text: '' }],
      align: ALIGN_MAP[attr(pPr, 'algn') ?? ''] ?? 'left',
      bullet: Boolean(childOf(pPr, 'buChar')),
      // buAutoNum is "auto numbering"; it used to be treated as a bullet, turning 1./2. into •
      numbering: Boolean(childOf(pPr, 'buAutoNum')),
      // spcPct is in 1/1000 of a percent (100000 = 100%); the model stores a multiplier
      lineSpacing: lineSpacingPct ? lineSpacingPct / 100000 : undefined,
      // spcPts is in 1/100 pt while the model stores canvas px
      spaceBefore: spaceBef === undefined ? undefined : ptToPx(spaceBef / 100),
      spaceAfter: spaceAft === undefined ? undefined : ptToPx(spaceAft / 100),
      indent: numAttr(pPr, 'marL') === undefined ? undefined : emuPx(numAttr(pPr, 'marL')),
    });
  }
  if (paragraphs.length === 0) return undefined;
  const hasVisibleText = paragraphs.some((paragraph) =>
    paragraph.runs.some((run) => run.text.trim().length > 0),
  );
  if (!hasVisibleText) return undefined;

  const bodyPr = childOf(node, 'bodyPr');
  const margin = (name: string, fallbackEmu: number) => emuPx(numAttr(bodyPr, name) ?? fallbackEmu);
  // a:normAutofit / a:spAutoFit are child elements — there is no `autoFit` attribute on a:bodyPr,
  // so the old attribute lookup always produced 'none'
  const normAutofit = childOf(bodyPr, 'normAutofit');
  const autoFit = normAutofit || childOf(bodyPr, 'spAutoFit') ? 'autofit' : 'none';
  // PowerPoint already computed the shrink for this shape; dropping fontScale made us re-derive it
  // from 100 % and land far smaller than PowerPoint shows (a 20 pt block came out at 10.7 pt)
  const fontScaleRaw = numAttr(normAutofit, 'fontScale');
  const lineSpacingReductionRaw = numAttr(normAutofit, 'lnSpcReduction');
  const vertRaw = attr(bodyPr, 'vert');
  const vert = vertRaw && TEXT_VERT_VALUES.has(vertRaw) ? (vertRaw as TextVert) : undefined;
  return {
    paragraphs,
    anchor: ANCHOR_MAP[attr(bodyPr, 'anchor') ?? ''] ?? 'top',
    wrap: attr(bodyPr, 'wrap') !== 'none',
    autoFit,
    ...(fontScaleRaw ? { fontScale: fontScaleRaw / 100000 } : {}),
    ...(lineSpacingReductionRaw ? { lineSpacingReduction: lineSpacingReductionRaw / 100000 } : {}),
    margins: {
      left: margin('lIns', 91440),
      top: margin('tIns', 45720),
      right: margin('rIns', 91440),
      bottom: margin('bIns', 45720),
    },
    ...(vert ? { vert } : {}),
  };
}

function fillFromParsed(parsed: ReturnType<typeof parseShapeFill>): Fill | undefined {
  if (parsed.type === 'solid' && parsed.color) {
    return parsed.alpha === undefined
      ? { type: 'solid', color: parsed.color }
      : { type: 'solid', color: parsed.color, alpha: parsed.alpha };
  }
  if (parsed.type === 'gradient' && parsed.stops) {
    return { type: 'gradient', stops: parsed.stops, angle: parsed.angle };
  }
  if (parsed.type === 'pattern' && parsed.pattern) {
    // An unknown preset (PowerPoint has ~50 of them) degrades to the closest dot density rather
    // than being written back verbatim: `a:pattFill@prst` only accepts the schema enum, and a value
    // we cannot render would show as a blank fill in our own canvas.
    const prst = isPatternPreset(parsed.pattern.prst) ? parsed.pattern.prst : 'pct20';
    return {
      type: 'pattern',
      prst,
      fgColor: parsed.pattern.fgColor,
      bgColor: parsed.pattern.bgColor,
    };
  }
  return undefined;
}

/**
 * p:bg → SlideBackground.
 *
 * The page fill uses the same DrawingML fill model as a shape (`p:bgPr` holding a solidFill,
 * gradFill, blipFill or pattFill, plus `p:bgRef` for the theme background styles). Reading only the
 * first `a:gs` of a gradient flattened it to one colour, and a `blipFill` was ignored wholesale, so
 * a 3-stop gradient and a picture background both imported as a plain page.
 */
async function parseBackground(
  node: XmlNode | undefined,
  palette: Palette,
  part: string,
  rels: Map<string, Relationship>,
  ctx: ImportContext,
): Promise<SlideBackground | undefined> {
  if (!node) return undefined;
  const bgPr = childOf(node, 'bgPr');
  if (bgPr) {
    const parsed = parseShapeFill(bgPr, palette);
    if (parsed.type === 'image' && parsed.blip) {
      // A background picture is a package part like any other blip, so it shares the media cache
      const mediaId = await ensureMedia(ctx, part, parsed.blip.rId, rels);
      if (!mediaId) return undefined;
      return {
        type: 'image',
        mediaId,
        mode: parsed.blip.mode,
        ...(parsed.blip.scale === undefined ? {} : { scale: parsed.blip.scale }),
        ...(parsed.blip.alpha === undefined ? {} : { alpha: parsed.blip.alpha }),
      };
    }
    // Solid page fills stay plain colour strings (the model accepts both; existing projects and
    // drafts store this shape)
    if (parsed.type === 'solid' && parsed.color) return parsed.color;
    const fill = fillFromParsed(parsed);
    if (fill) return fill;
    // `a:noFill` is an explicit "no page fill", not a missing background to inherit
    if (parsed.type === 'none') return { type: 'none' };
  }
  // `p:bgRef` (Background Styles) carries its colour directly instead of a fill element
  return parseBackgroundColor(node, palette);
}

function baseRect(xfrm: Xfrm | undefined) {
  return {
    x: emuPx(xfrm?.x),
    y: emuPx(xfrm?.y),
    width: emuPx(xfrm?.width),
    height: emuPx(xfrm?.height),
    rotation: xfrm?.rotation === undefined ? undefined : xfrm.rotation / 60000,
    flipX: xfrm?.flipX,
    flipY: xfrm?.flipY,
  };
}

/** p:sp → TextElement / ShapeElement (async: a picture fill has to load its blip from the package) */
async function parseShape(
  node: XmlNode,
  ctx: ImportContext,
  slidePart: string,
  rels: Map<string, Relationship>,
  palette: Palette,
  theme: SlideTheme,
): Promise<SlideElement | undefined> {
  const spPr = childOf(node, 'spPr');
  const xfrm = readXfrm(childOf(spPr, 'xfrm'));
  const geometry = parseShapeGeometry(spPr);
  const parsedFill = parseShapeFill(spPr, palette);
  let fill = fillFromParsed(parsedFill);
  if (parsedFill.type === 'image' && parsedFill.blip) {
    // Picture fill: the image is a package part, exactly like a p:pic's blip
    const mediaId = await ensureMedia(ctx, slidePart, parsedFill.blip.rId, rels);
    fill = mediaId
      ? {
          type: 'image',
          mediaId,
          mode: parsedFill.blip.mode,
          ...(parsedFill.blip.scale === undefined ? {} : { scale: parsedFill.blip.scale }),
          ...(parsedFill.blip.alpha === undefined ? {} : { alpha: parsedFill.blip.alpha }),
        }
      : undefined;
  }
  const stroke = parseStroke(childOf(spPr, 'ln'), palette);
  // 「形状 + 图片填充」形式带着裁剪框（M3-1），与 p:pic 同一套规则
  const crop = readPictureCrop(childOf(spPr, 'blipFill'));
  const shadow = parseShadow(spPr, palette);
  const glow = parseGlow(spPr, palette);
  const softEdge = parseSoftEdge(spPr);
  const innerShadow = parseInnerShadow(spPr, palette);
  const nvSpPr = childOf(node, 'nvSpPr');
  const ph = childOf(childOf(nvSpPr, 'nvPr'), 'ph');
  const placeholder: PlaceholderRef | undefined = ph
    ? { kind: attr(ph, 'type') ?? 'body', index: attr(ph, 'idx') }
    : undefined;
  // Placeholders inherit the missing run properties (size/weight/colour/font) from the
  // master's p:txStyles and the placeholder a:lstStyle chain, which is where Office templates
  // normally define the title look
  const txBodyNode = childOf(node, 'txBody');
  const body = parseTextBody(
    txBodyNode,
    palette,
    theme,
    ctx,
    inheritedStyleLevels(
      ctx,
      placeholder,
      parseStyleLevels(childOf(txBodyNode, 'lstStyle'), palette, theme, ctx),
    ),
  );
  const name = nameOf(node, 'nvSpPr');
  const action = elementActionOf(childOf(nvSpPr, 'cNvPr'), ctx);

  // Without its own geometry, keep baseRect's zero size; mergeInheritedGeometry fills it from the layout later
  const base = {
    id: nextId(ctx, 'el'),
    ...baseRect(xfrm),
    placeholder,
    ...(name ? { name } : {}),
    ...(action ? { action } : {}),
    ...(hiddenOf(node, 'nvSpPr') ? { visible: false } : {}),
    ...(lockedOf(node, 'nvSpPr', 'spLocks') ? { locked: true } : {}),
    ...(shadow ? { shadow } : {}),
    ...(glow ? { glow } : {}),
    ...(softEdge ? { softEdge } : {}),
    ...(innerShadow ? { innerShadow } : {}),
  };
  let element: SlideElement;
  // M2-2：图片填充 + 受支持的 prstGeom = "裁剪为形状"的图片，还原成 ImageElement 而不是形状
  if (fill?.type === 'image' && isImageClipShape(geometry.prst) && !body) {
    const image: ImageElement = {
      type: 'image',
      ...base,
      mediaId: fill.mediaId,
      clipShape: geometry.prst,
      ...(fill.alpha !== undefined ? { opacity: fill.alpha } : {}),
      // 裁剪框带在 blipFill 里，与 p:pic 同一套规则
      ...(crop ? { crop } : {}),
      ...(stroke ? { stroke } : {}),
    };
    const imageRef = attr(childOf(nvSpPr, 'cNvPr'), 'id');
    if (imageRef) ctx.shapeIdMap.set(imageRef, image.id);
    return image;
  }
  if (body && geometry.kind === 'rect' && !fill && !stroke) {
    // A rounded text box is written as prstGeom roundRect + adj, so the corner radius has to be
    // reconstructed from the adjustment value (a fraction of the shorter side); `adj1` is the legacy id
    const roundRadius =
      geometry.prst === 'roundRect' ? (geometry.adj?.adj ?? geometry.adj?.adj1 ?? 0.167) : 0;
    const cornerRadius =
      roundRadius > 0 ? Math.round(roundRadius * Math.min(base.width, base.height)) : 0;
    element = {
      type: 'text',
      ...base,
      body,
      ...(cornerRadius > 0 ? { cornerRadius } : {}),
    } satisfies TextElement;
  } else if (body) {
    const shape: ShapeElement = { type: 'shape', ...base, geom: geometry, body };
    if (fill) shape.fill = fill;
    if (stroke) shape.stroke = stroke;
    element = shape;
  } else {
    const shape: ShapeElement = { type: 'shape', ...base, geom: geometry };
    if (fill) shape.fill = fill;
    if (stroke) shape.stroke = stroke;
    element = shape;
  }
  // Remember cNvPr@id so p:cxnSp's stCxn/endCxn can be resolved after the whole tree is parsed
  const shapeRef = attr(childOf(nvSpPr, 'cNvPr'), 'id');
  if (shapeRef) ctx.shapeIdMap.set(shapeRef, element.id);
  return element;
}

/**
 * `a:blipFill/a:srcRect` → the model's crop (`p:pic` and the "shape + picture fill" form share it).
 *
 * All-zero `srcRect` is PowerPoint's "no crop", so it is dropped instead of being round-tripped.
 */
function readPictureCrop(blipFill: XmlNode | undefined): ImageElement['crop'] {
  const srcRect = childOf(blipFill, 'srcRect');
  if (!srcRect) return undefined;
  const left = numAttr(srcRect, 'l');
  const top = numAttr(srcRect, 't');
  const right = numAttr(srcRect, 'r');
  const bottom = numAttr(srcRect, 'b');
  if (left === undefined && top === undefined && right === undefined && bottom === undefined) {
    return undefined;
  }
  return {
    left: (left ?? 0) / 100000,
    top: (top ?? 0) / 100000,
    right: (right ?? 0) / 100000,
    bottom: (bottom ?? 0) / 100000,
  };
}

/** p:pic → ImageElement */
async function parsePicture(
  node: XmlNode,
  ctx: ImportContext,
  slidePart: string,
  rels: Map<string, Relationship>,
  palette: Palette,
): Promise<SlideElement | undefined> {
  // 音视频在 PowerPoint 里同样是 p:pic，靠 nvPr 下的 a:videoFile / a:audioFile 区分（M2-1）
  const avPr = childOf(childOf(node, 'nvPicPr'), 'nvPr');
  const avKind = childOf(avPr, 'audioFile')
    ? 'audio'
    : childOf(avPr, 'videoFile')
      ? 'video'
      : undefined;
  if (avKind) return await parseMediaPicture(node, ctx, slidePart, rels, avKind);

  const spPr = childOf(node, 'spPr');
  const xfrm = readXfrm(childOf(spPr, 'xfrm'));
  const blipFill = childOf(node, 'blipFill');
  const blip = childOf(blipFill, 'blip');
  const embed = relAttr(blip, 'embed') ?? relAttr(blip, 'link');
  const mediaId = embed ? await ensureMedia(ctx, slidePart, embed, rels) : undefined;
  // Picture transparency lives on the blip; without it a faded image came back fully opaque
  const alphaAmt = numAttr(childOf(blip, 'alphaModFix'), 'amt');
  const opacity = alphaAmt === undefined ? undefined : Math.min(1, Math.max(0, alphaAmt / 100000));
  const name = nameOf(node, 'nvPicPr');
  const action = elementActionOf(cNvPrOf(node, 'nvPicPr'), ctx);
  // Pictures can carry a frame line and a rounding radius too; both were dropped on import
  const stroke = parseStroke(childOf(spPr, 'ln'), palette);
  // 效果与形状同一套 `a:effectLst`（M3-1/M3-2）：图片上的阴影/光晕/柔化/内阴影也要读回
  const shadow = parseShadow(spPr, palette);
  const glow = parseGlow(spPr, palette);
  const softEdge = parseSoftEdge(spPr);
  const innerShadow = parseInnerShadow(spPr, palette);
  const pictureGeom = parseShapeGeometry(spPr);
  // `adj` 是 roundRect 的正式手柄名，`adj1` 是我们早期写错的（旧文件仍要读得回来）
  const roundAdj =
    pictureGeom.prst === 'roundRect' ? (pictureGeom.adj?.adj ?? pictureGeom.adj?.adj1 ?? 0.167) : 0;
  const cornerRadius =
    roundAdj > 0 ? Math.round(roundAdj * Math.min(emuPx(xfrm?.width), emuPx(xfrm?.height))) : 0;

  const crop = readPictureCrop(blipFill);

  // 亮度 / 对比度（M2-2）：a:lum 是 blip 上的色彩调整节点
  const lum = childOf(blip, 'lum');
  const brightness = percentAttr(lum, 'bright');
  const contrast = percentAttr(lum, 'contrast');
  const adjust =
    brightness !== undefined || contrast !== undefined
      ? {
          ...(brightness !== undefined ? { brightness } : {}),
          ...(contrast !== undefined ? { contrast } : {}),
        }
      : undefined;

  const element: SlideElement = {
    id: nextId(ctx, 'el'),
    type: 'image',
    ...baseRect(xfrm),
    mediaId: mediaId ?? '',
    ...(adjust ? { adjust } : {}),
    ...(crop ? { crop } : {}),
    ...(opacity !== undefined && opacity < 1 ? { opacity } : {}),
    ...(cornerRadius > 0 ? { cornerRadius } : {}),
    ...(stroke ? { stroke } : {}),
    ...(shadow ? { shadow } : {}),
    ...(glow ? { glow } : {}),
    ...(softEdge ? { softEdge } : {}),
    ...(innerShadow ? { innerShadow } : {}),
    ...(name ? { name } : {}),
    ...(action ? { action } : {}),
    ...(hiddenOf(node, 'nvPicPr') ? { visible: false } : {}),
    ...(lockedOf(node, 'nvPicPr', 'picLocks') ? { locked: true } : {}),
  } as ImageElement;
  if (!mediaId) {
    ctx.skipped.add('image');
    return withPlaceholderFallback(element, '图片');
  }
  return element;
}

/**
 * `p:pic` + `a:videoFile` / `a:audioFile` → VideoElement / AudioElement（M2-1）。
 *
 * - 媒体字节走 `ensureMedia`，rels 的 Target 决定扩展名；
 * - 封面是 `p:blipFill/a:blip`，但导出侧给无封面视频写的是 1×1 兜底 PNG，
 *   导入时按尺寸过滤掉，避免文档里多一个无意义素材；
 * - 播放触发方式不读 `p:timing`（本轮只保证点击播放），一律按 `click` 还原。
 */
async function parseMediaPicture(
  node: XmlNode,
  ctx: ImportContext,
  slidePart: string,
  rels: Map<string, Relationship>,
  kind: 'video' | 'audio',
): Promise<SlideElement | undefined> {
  const spPr = childOf(node, 'spPr');
  const xfrm = readXfrm(childOf(spPr, 'xfrm'));
  const nvPr = childOf(childOf(node, 'nvPicPr'), 'nvPr');
  const fileNode = childOf(nvPr, kind === 'audio' ? 'audioFile' : 'videoFile');
  const ref = relAttr(fileNode, 'link') ?? relAttr(fileNode, 'embed');
  const mediaId = ref ? await ensureMedia(ctx, slidePart, ref, rels) : undefined;
  const rect = baseRect(xfrm);
  const name = nameOf(node, 'nvPicPr');
  const hidden = hiddenOf(node, 'nvPicPr');
  const locked = lockedOf(node, 'nvPicPr', 'picLocks');

  if (!mediaId) {
    ctx.skipped.add(kind);
    return {
      id: nextId(ctx, 'ph'),
      type: 'placeholder',
      ...rect,
      sourceKind: kind,
      label: kind === 'audio' ? 'Audio' : 'Video',
    };
  }

  let posterMediaId: string | undefined;
  if (kind === 'video') {
    const posterRef = relAttr(childOf(childOf(node, 'blipFill'), 'blip'), 'embed');
    const candidate = posterRef ? await ensureMedia(ctx, slidePart, posterRef, rels) : undefined;
    const poster = candidate ? ctx.media[candidate] : undefined;
    // 1×1 是导出侧补的占位封面，不是用户选的图
    if (candidate && poster && poster.width > 1 && poster.height > 1) posterMediaId = candidate;
  }

  const base = {
    id: nextId(ctx, 'el'),
    ...rect,
    mediaId,
    playTrigger: 'click' as const,
    ...(posterMediaId ? { posterMediaId } : {}),
    ...(name ? { name } : {}),
    ...(hidden ? { visible: false } : {}),
    ...(locked ? { locked: true } : {}),
  };
  return kind === 'audio' ? { ...base, type: 'audio' } : { ...base, type: 'video' };
}

function withPlaceholderFallback(element: SlideElement, label: string): SlideElement {
  return {
    id: element.id,
    type: 'placeholder',
    x: element.x,
    y: element.y,
    width: element.width,
    height: element.height,
    rotation: element.rotation,
    sourceKind: element.type,
    label,
  };
}

/** a:headEnd/a:tailEnd @type → ArrowKind */
function parseArrowKind(value: string | undefined): LineElement['head'] {
  if (!value || value === 'none') return undefined;
  if (
    value === 'arrow' ||
    value === 'triangle' ||
    value === 'diamond' ||
    value === 'oval' ||
    value === 'stealth'
  ) {
    return value;
  }
  return undefined;
}

/** p:cxnSp → LineElement */
function parseConnector(
  node: XmlNode,
  ctx: ImportContext,
  palette: Palette,
): SlideElement | undefined {
  const spPr = childOf(node, 'spPr');
  const xfrm = readXfrm(childOf(spPr, 'xfrm'));
  if (!xfrm) return undefined;
  const ln = childOf(spPr, 'ln');
  const stroke = parseStroke(ln, palette);
  const defaultStroke: Stroke = { color: '#000000', width: 1 };
  const element: LineElement = {
    id: nextId(ctx, 'el'),
    type: 'line',
    x: emuPx(xfrm.x),
    y: emuPx(xfrm.y),
    width: emuPx(xfrm.width),
    height: emuPx(xfrm.height),
    rotation: xfrm.rotation === undefined ? undefined : xfrm.rotation / 60000,
    flipX: xfrm.flipX,
    flipY: xfrm.flipY,
    points: [
      0,
      0,
      emuPx(xfrm.width) * (xfrm.flipX ? -1 : 1),
      emuPx(xfrm.height) * (xfrm.flipY ? -1 : 1),
    ],
    stroke: stroke ?? defaultStroke,
  };
  // Elbow connectors carry a bentConnector / curvedConnector preset; without it the model would
  // treat every connector as a straight line and re-export it as one
  const prst = attr(childOf(spPr, 'prstGeom') ?? childOf(spPr, 'geom'), 'prst') ?? '';
  if (/^(bentConnector|curvedConnector)/.test(prst)) element.route = 'elbow';
  const name = nameOf(node, 'nvCxnSpPr');
  if (name) element.name = name;
  if (hiddenOf(node, 'nvCxnSpPr')) element.visible = false;
  if (lockedOf(node, 'nvCxnSpPr', 'cxnSpLocks')) element.locked = true;
  const head = parseArrowKind(attr(childOf(ln, 'headEnd'), 'type'));
  const tail = parseArrowKind(attr(childOf(ln, 'tailEnd'), 'type'));
  if (head) element.head = head;
  if (tail) element.tail = tail;

  const cxnPr = childOf(childOf(node, 'nvCxnSpPr'), 'cNvCxnSpPr');
  const readRef = (tag: string): { id: string; site?: number } | undefined => {
    const ref = childOf(cxnPr, tag);
    const id = attr(ref, 'id');
    if (!id) return undefined;
    const idx = numAttr(ref, 'idx');
    return { id, site: idx === undefined ? undefined : Math.round(idx) };
  };
  const start = readRef('stCxn');
  const end = readRef('endCxn');
  if (start || end) {
    ctx.connectorRefs.push({ element, start, end });
  }
  return element;
}

/** a:tbl → the cell part of a TableElement */
/**
 * `a:lum` 的百分比属性（M2-2）：PowerPoint 写 `"20%"`，也有实现写千分比整数 `20000`。
 * 两种都归一到 -100~100 的百分比。
 */
export function percentAttr(node: XmlNode | undefined, name: string): number | undefined {
  const raw = attr(node, name);
  if (raw === undefined) return undefined;
  const text = String(raw).trim();
  if (!text) return undefined;
  const hasPercentSign = text.endsWith('%');
  const value = Number(hasPercentSign ? text.slice(0, -1) : text);
  if (!Number.isFinite(value)) return undefined;
  // 无百分号且绝对值超过 100 时按千分比处理
  const percent = hasPercentSign || Math.abs(value) <= 100 ? value : value / 1000;
  return Math.round(percent);
}

/** `a:tcPr` 里的四条边 → 逐边边框（M2-3）；`<a:noFill/>` 记为显式"不画" */
const TABLE_BORDER_SIDES = [
  ['lnL', 'left'],
  ['lnR', 'right'],
  ['lnT', 'top'],
  ['lnB', 'bottom'],
] as const;

function cellBordersOf(tcPr: XmlNode | undefined, palette: Palette): TableCellBorders | undefined {
  if (!tcPr) return undefined;
  const borders: TableCellBorders = {};
  let found = false;
  for (const [tag, side] of TABLE_BORDER_SIDES) {
    const line = childOf(tcPr, tag);
    if (!line) continue;
    found = true;
    // noFill（或无法解析的颜色）= 这条边不画
    borders[side] = resolveColorNode(childOf(line, 'solidFill'), palette)?.color ?? null;
  }
  return found ? borders : undefined;
}

/** RunStyle 只比较模型认识的键，属性顺序不影响结果 */
const RUN_STYLE_KEYS = [
  'bold',
  'italic',
  'underline',
  'strike',
  'size',
  'font',
  'color',
  'spacing',
  'baseline',
  'highlight',
  'hyperlink',
] as const;

function sameRunStyle(a: RunStyle | undefined, b: RunStyle | undefined): boolean {
  return RUN_STYLE_KEYS.every((key) => (a?.[key] ?? undefined) === (b?.[key] ?? undefined));
}

/** 单元格标量字段（text/color/bold/size）表达不了的字符样式 */
function needsCellRuns(style: RunStyle | undefined): boolean {
  return Boolean(
    style &&
    (style.italic ||
      style.underline ||
      style.strike ||
      style.font ||
      style.baseline ||
      style.highlight ||
      style.spacing ||
      style.hyperlink),
  );
}

/**
 * 表格单元格的富文本 run（M6-1）。
 *
 * 只有"一个单元格里混排"或"带单元格级字段表达不了的样式（斜体/下划线/字体/上下标/高亮…）"才写
 * `runs`；普通单元格继续只存 `text` + `size/color/bold`，避免每张导入表都多一份重复数据。
 */
function richCellRuns(body: TextBody | undefined): TextRun[] | undefined {
  if (!body || body.paragraphs.length === 0) return undefined;
  const runs: TextRun[] = [];
  body.paragraphs.forEach((paragraph, index) => {
    if (index > 0) runs.push({ text: '\n' });
    for (const run of paragraph.runs) {
      runs.push(run.style ? { text: run.text, style: { ...run.style } } : { text: run.text });
    }
  });
  if (runs.length === 0) return undefined;
  const first = runs.find((run) => run.text !== '\n')?.style;
  const uniform = runs.every((run) => run.text === '\n' || sameRunStyle(run.style, first));
  const representable = runs.every((run) => !needsCellRuns(run.style));
  return uniform && representable ? undefined : runs;
}

function parseTableCells(
  node: XmlNode,
  palette: Palette,
  theme: SlideTheme,
  ctx: ImportContext,
): TableCell[][] {
  const rows: TableCell[][] = [];
  for (const trNode of childrenNamed(node, 'tr')) {
    const row: TableCell[] = [];
    for (const tcNode of childrenNamed(trNode, 'tc')) {
      const tcPr = childOf(tcNode, 'tcPr');
      const body = parseTextBody(childOf(tcNode, 'txBody'), palette, theme, ctx);
      const text = body?.paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n') ?? '';
      const fill = fillFromParsed(parseShapeFill(tcPr, palette));
      const style = body?.paragraphs[0]?.runs[0]?.style;
      // 混排样式（M6-1）：pptxgenjs/手写通道都按 runs 写回，画布也逐 run 排布
      const runs = richCellRuns(body);
      row.push({
        text,
        ...(runs ? { runs } : {}),
        fill: fill && fill.type === 'solid' ? fill.color : undefined,
        color: style?.color,
        bold: style?.bold,
        size: style?.size,
        align: body?.paragraphs[0]?.align,
        valign: ANCHOR_MAP[attr(tcPr, 'anchor') ?? ''] ?? 'middle',
        colSpan: numAttr(tcNode, 'gridSpan'),
        rowSpan: numAttr(tcNode, 'rowSpan'),
        borders: cellBordersOf(tcPr, palette),
        // hMerge / vMerge mark this cell as covered by the top-left merged cell, so it isn't painted
        ...(boolAttr(tcNode, 'hMerge') || boolAttr(tcNode, 'vMerge')
          ? {
              covered: true,
              coveredBy: (boolAttr(tcNode, 'hMerge') ? 'h' : 'v') as 'h' | 'v',
            }
          : {}),
      });
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Table border colour. The model keeps a single colour for the whole table, so it is read from the
 * first cell's left/top border (our own writer emits all four edges with the same colour).
 */
function tableBorderColorOf(node: XmlNode, palette: Palette): string | undefined {
  const firstCell = childrenNamed(childrenNamed(node, 'tr')[0], 'tc')[0];
  const tcPr = childOf(firstCell, 'tcPr');
  const line = childOf(tcPr, 'lnL') ?? childOf(tcPr, 'lnR') ?? childOf(tcPr, 'lnT');
  return resolveColorNode(childOf(line, 'solidFill'), palette)?.color;
}

function parseTable(
  node: XmlNode,
  ctx: ImportContext,
  xfrm: Xfrm | undefined,
  palette: Palette,
  theme: SlideTheme,
): SlideElement {
  // Column widths live under a:tblGrid; a few third-party generators omit tblGrid, so accept direct children too
  const gridNode = childOf(node, 'tblGrid') ?? node;
  const cols = childrenNamed(gridNode, 'gridCol');
  const tblPr = childOf(node, 'tblPr');
  const colWidths = cols.map((col) => emuPx(numAttr(col, 'w')) || 100);
  const rows = parseTableCells(node, palette, theme, ctx);
  const rectWidth = emuPx(xfrm?.width) || colWidths.reduce((a, b) => a + b, 0);
  const rectHeight = emuPx(xfrm?.height) || rows.length * 32;
  const rowHeights = childrenNamed(node, 'tr').map(
    (tr) => emuPx(numAttr(tr, 'h')) || Math.round(rectHeight / Math.max(1, rows.length)),
  );
  // a:tblPr/a:tableStyleId 决定内置表样式（表头填充/白字/边框宽度都由它给）。
  // 之前整块丢掉，导出就退回灰边框+黑字；现在原样保留，写回时按"继承样式"处理（M6-1）
  const styleIdNode = childOf(tblPr, 'tableStyleId');
  const sourceStyleId = styleIdNode ? textOf(styleIdNode).trim() : '';
  const borderColor = tableBorderColorOf(node, palette);
  const element: TableElement = {
    id: nextId(ctx, 'el'),
    type: 'table',
    ...baseRect(xfrm),
    width: rectWidth,
    height: rectHeight,
    rows,
    colWidths: colWidths.length > 0 ? colWidths : (rows[0]?.map(() => 100) ?? []),
    rowHeights: rowHeights.length > 0 ? rowHeights : rows.map(() => 32),
    // firstRow / bandRow on a:tblPr decide header and banding; they used to be dropped, changing the look after import
    headerRow: tblPr ? boolAttr(tblPr, 'firstRow') : true,
    bandRow: tblPr ? boolAttr(tblPr, 'bandRow') : false,
    // 只有源文件真的写了边框色才记下来；`undefined` 表示"没有显式边框"，交给表样式
    ...(borderColor ? { borderColor } : {}),
    // null = 源文件没引用样式（沿用 ppt/tableStyles.xml 的默认样式），导出时也按继承写
    styleId: sourceStyleId || null,
  };
  return element;
}

async function ensureMedia(
  ctx: ImportContext,
  slidePart: string,
  rId: string,
  rels: Map<string, Relationship>,
): Promise<string | undefined> {
  const rel = rels.get(rId);
  if (!rel) return undefined;
  const path = normalizePartPath(slidePart, rel.target);
  const cached = ctx.mediaByPart.get(path);
  if (cached) return cached;
  const bytes = await readBinaryPart(ctx.zip, path);
  if (!bytes) return undefined;
  // 扩展名不可信（mp4 被命名为 image1.png 的包确实存在）：再按字节签名判一次
  const mime = mimeFromFilename(path) ?? detectMediaMime(bytes) ?? 'image/png';
  const result = await createMediaFromBytes(bytes, mime);
  if (!result.ok) return undefined;
  ctx.media[result.value.id] = result.value;
  ctx.mediaByPart.set(path, result.value.id);
  return result.value.id;
}

/**
 * degrade to a placeholder box.
 *
 * Must carry the original geometry: it used to be fixed at 240×160 @(0,0), so charts / SmartArt / OLE all
 * piled up in the top-left corner and users couldn't make out the original layout at all.
 */
function noteUnsupported(
  ctx: ImportContext,
  kind: string,
  label: string,
  rect?: { x: number; y: number; width: number; height: number },
): SlideElement {
  ctx.placeholders += 1;
  ctx.skipped.add(kind);
  const width = rect && rect.width > 0 ? rect.width : 240;
  const height = rect && rect.height > 0 ? rect.height : 160;
  return {
    id: nextId(ctx, 'ph'),
    type: 'placeholder',
    x: rect && rect.width > 0 ? rect.x : 0,
    y: rect && rect.height > 0 ? rect.y : 0,
    width,
    height,
    sourceKind: kind,
    label,
  };
}

/* ------------------------------- Charts ------------------------------- */

/** First chart-type node under c:chart's plotArea → ChartType */
function chartTypeOf(plotArea: XmlNode | undefined): ChartType {
  const kinds: { tag: string; type: ChartType }[] = [
    { tag: 'barChart', type: 'bar' },
    { tag: 'lineChart', type: 'line' },
    { tag: 'areaChart', type: 'area' },
    { tag: 'pieChart', type: 'pie' },
    { tag: 'doughnutChart', type: 'doughnut' },
    { tag: 'scatterChart', type: 'scatter' },
    { tag: 'radarChart', type: 'radar' },
  ];
  for (const kind of kinds) {
    const node = childOf(plotArea, kind.tag);
    if (!node) continue;
    if (kind.tag === 'barChart') {
      const grouping = attr(childOf(node, 'grouping'), 'val') ?? 'clustered';
      if (grouping === 'stacked') return 'barStacked';
      if (grouping === 'percentStacked') return 'barPercent';
    }
    return kind.type;
  }
  return 'bar';
}

/** Value of c:pt: c:pt only has an idx attribute, the real content sits in the child c:v */
function pointValueOf(pt: XmlNode | undefined): string | undefined {
  if (!pt) return undefined;
  return textOf(childOf(pt, 'v'));
}

/**
 * Collect the c:pt nodes from a cache.
 *
 * Categories can be written two ways: single-level `c:strCache/c:pt`, and the multi-level
 * `c:multiLvlStrCache/c:lvl/c:pt` used by pptxgenjs / PowerPoint. Searching downward for the first level
 * that contains pt nodes handles both forms.
 */
function collectPoints(node: XmlNode | undefined): XmlNode[] {
  if (!node) return [];
  const direct = childrenNamed(node, 'pt');
  if (direct.length > 0) return direct;
  for (const child of childrenOf(node)) {
    const deeper = collectPoints(child);
    if (deeper.length > 0) return deeper;
  }
  return [];
}

/** c:cat → category labels (use cached values, ignore c:f formulas); numRef can yield numeric labels too */
function categoryLabelsOf(seriesNode: XmlNode): string[] {
  const cat = childOf(seriesNode, 'cat');
  const points = collectPoints(cat);
  if (points.length === 0) return [];
  return points.map((pt, index) => {
    const value = pointValueOf(pt);
    return value && value.trim() ? value.trim() : String(index + 1);
  });
}

/** c:val → numeric values */
function seriesValuesOf(seriesNode: XmlNode): number[] {
  const val = childOf(seriesNode, 'val');
  return collectPoints(val).map((pt) => {
    const parsed = Number.parseFloat(pointValueOf(pt) ?? '');
    return Number.isFinite(parsed) ? parsed : 0;
  });
}

/** Series name: prefer the cached text in c:tx, fall back to the reference string in c:f */
function seriesNameOf(seriesNode: XmlNode, index: number): string {
  const ref = childOf(childOf(seriesNode, 'tx'), 'strRef');
  const cache = childOf(ref, 'strCache');
  const first = childrenNamed(cache, 'pt')[0];
  const named = first ? pointValueOf(first) : undefined;
  if (named && named.trim()) return named.trim();
  const formula = textOf(childOf(ref, 'f'));
  return formula && formula.trim() ? formula.trim() : `Series ${index + 1}`;
}

/**
 * Chart title: rich text under `c:title/c:tx/c:rich`, or the cached string of a title reference.
 * `c:autoTitleDeleted val="1"` means "no title", which must not become an empty title box.
 */
function chartTitleOf(chart: XmlNode | undefined): string {
  if (!chart) return '';
  if (boolAttr(childOf(chart, 'autoTitleDeleted'), 'val')) return '';
  const tx = childOf(childOf(chart, 'title'), 'tx');
  if (!tx) return '';
  const rich = collect(childOf(tx, 'rich'), 't')
    .map((node) => textOf(node))
    .join('');
  if (rich.trim()) return rich.trim();
  return collectPoints(childOf(childOf(tx, 'strRef'), 'strCache'))
    .map((node) => pointValueOf(node) ?? '')
    .join('')
    .trim();
}

/**
 * 标题字号：`c:title/c:tx/c:rich/a:p/a:pPr/a:defRPr/@sz`（百分之一磅），没有就回落到首个 run 的 `a:rPr/@sz`。
 * 不记录的话导出会退回 pptxgenjs 的 18pt，源文件 14pt 的标题会明显变大（M6-2）。
 */
function chartTitleFontSizeOf(chart: XmlNode | undefined): number | undefined {
  if (!chart || boolAttr(childOf(chart, 'autoTitleDeleted'), 'val')) return undefined;
  const rich = childOf(childOf(childOf(chart, 'title'), 'tx'), 'rich');
  const paragraph = childrenNamed(rich, 'p')[0];
  const raw =
    attr(childOf(childOf(paragraph, 'pPr'), 'defRPr'), 'sz') ??
    attr(childOf(childrenNamed(paragraph, 'r')[0], 'rPr'), 'sz');
  if (!raw) return undefined;
  const size = Number.parseInt(raw, 10);
  return Number.isFinite(size) && size > 0 ? size / 100 : undefined;
}

/**
 * Chart display options: `c:legend` presence, `c:dLbls/c:showVal` and the value axis gridlines.
 *
 * PowerPoint always emits a `c:dLbls` block, so the block alone does not mean "labels on" — the
 * `c:showVal` flag is what toggles it. Likewise `c:majorGridlines` only exists while they are on.
 */
function chartOptionsOf(chart: XmlNode | undefined, palette: Palette): ChartOptions {
  const plotArea = childOf(chart, 'plotArea');
  const legend = childOf(chart, 'legend') !== undefined;
  const plotNode = childrenOf(plotArea).find((node) => /Chart$/.test(localNameOf(node)));
  const dLbls = childOf(plotNode, 'dLbls') ?? childOf(childrenNamed(plotNode, 'ser')[0], 'dLbls');
  const dataLabels = attr(childOf(dLbls, 'showVal'), 'val') === '1';
  // c:dLblPos 决定标签在柱子上的位置；缺省时交给渲染层按图表类型取 PowerPoint 的默认值
  const dLblPos = attr(childOf(dLbls, 'dLblPos'), 'val');
  const dataLabelPosition =
    dLblPos === 'outEnd'
      ? 'outEnd'
      : dLblPos === 'ctr'
        ? 'ctr'
        : dLblPos === 'inEnd' || dLblPos === 'inBase'
          ? 'inEnd'
          : undefined;
  const gridLines = childrenNamed(plotArea, 'valAx').some(
    (axis) => childOf(axis, 'majorGridlines') !== undefined,
  );
  // 分类轴的竖线是独立开关：PowerPoint 默认不画，但它是显式的 c:catAx/c:majorGridlines
  const catGridLines = childrenNamed(plotArea, 'catAx').some(
    (axis) => childOf(axis, 'majorGridlines') !== undefined,
  );
  // c:legendPos：缺省时 PowerPoint 用右侧，画布用下方，所以只有源里写明才记录，导出时再显式写回
  const legendPos = attr(childOf(childOf(chart, 'legend'), 'legendPos'), 'val');
  const legendPosition =
    legendPos === 'b' || legendPos === 'l' || legendPos === 't' || legendPos === 'r'
      ? legendPos
      : legendPos === 'tr'
        ? 'r'
        : undefined;
  // 坐标轴字号只认显式的 defRPr/@sz（百分之一磅）；没有就保持 undefined，导出时也不写死，
  // 让 PowerPoint 用主题默认值 —— 写死 12pt 曾让导入的 18pt 轴标签变小（M6-1）
  const axisSize = [...childrenNamed(plotArea, 'catAx'), ...childrenNamed(plotArea, 'valAx')]
    .map((axis) => txPrFontSizeOf(axis))
    .find((size): size is number => size !== undefined);
  const dataLabelFontSize = txPrFontSizeOf(dLbls);
  const titleFontSize = chartTitleFontSizeOf(chart);
  // Series colours live on c:ser/c:spPr; keeping them makes an imported chart match the source
  // instead of snapping back to the theme palette
  const colors = childrenNamed(plotNode, 'ser')
    .map((ser) => resolveColorNode(childOf(childOf(ser, 'spPr'), 'solidFill'), palette)?.color)
    .filter((color): color is string => Boolean(color));
  return {
    legend,
    dataLabels,
    gridLines,
    catGridLines,
    ...(legendPosition ? { legendPosition } : {}),
    ...(dataLabelPosition ? { dataLabelPosition } : {}),
    ...(axisSize !== undefined ? { axisFontSize: axisSize } : {}),
    ...(dataLabelFontSize !== undefined ? { dataLabelFontSize } : {}),
    ...(titleFontSize !== undefined ? { titleFontSize } : {}),
    ...(colors.length > 0 ? { palette: colors } : {}),
  };
}

/** 轴标签字号：c:txPr/a:p/a:pPr/a:defRPr/@sz，单位百分之一磅 → 磅 */
/** `c:txPr/a:p/a:pPr/a:defRPr/@sz`（百分之一磅）→ 磅；坐标轴和 `c:dLbls` 用同一套文本属性 */
function txPrFontSizeOf(node: XmlNode | undefined): number | undefined {
  const raw = attr(childOf(childOf(childOf(childOf(node, 'txPr'), 'p'), 'pPr'), 'defRPr'), 'sz');
  if (!raw) return undefined;
  const size = Number.parseInt(raw, 10);
  return Number.isFinite(size) && size > 0 ? size / 100 : undefined;
}

/** Read a chart part → the data part of a ChartElement; returns null when no data can be parsed */
async function readChartData(
  ctx: ImportContext,
  slidePart: string,
  rels: Map<string, Relationship>,
  chartRId: string,
  palette: Palette,
): Promise<{
  chartType: ChartType;
  categories: string[];
  series: ChartSeries[];
  title: string;
  options: ChartOptions;
} | null> {
  const rel = rels.get(chartRId);
  if (!rel) return null;
  const partPath = normalizePartPath(slidePart, rel.target);
  const xml = await readTextPart(ctx.zip, partPath);
  if (!xml) return null;
  const root = parseXml(xml)[0] as XmlNode | undefined;
  // The root may be a chartSpace under any namespace prefix; strip the prefix before reading children
  const chart = childOf(root, 'chart');
  const plotArea = childOf(chart, 'plotArea');
  const chartType = chartTypeOf(plotArea);

  const seriesNodes: XmlNode[] = [];
  for (const tag of [
    'barChart',
    'lineChart',
    'areaChart',
    'pieChart',
    'doughnutChart',
    'scatterChart',
    'radarChart',
  ]) {
    for (const node of childrenNamed(plotArea, tag) ?? []) {
      for (const ser of childrenNamed(node, 'ser') ?? []) seriesNodes.push(ser);
    }
  }
  if (seriesNodes.length === 0) return null;

  const categories = categoryLabelsOf(seriesNodes[0]!);
  const series = seriesNodes.map((node, index) => ({
    name: seriesNameOf(node, index),
    values: seriesValuesOf(node),
  }));
  return {
    chartType,
    categories,
    series,
    title: chartTitleOf(chart),
    options: chartOptionsOf(chart, palette),
  };
}

/** graphicFrame: table → TableElement; chart → ChartElement; SmartArt / OLE → placeholder box */
async function parseGraphicFrame(
  node: XmlNode,
  ctx: ImportContext,
  slidePart: string,
  rels: Map<string, Relationship>,
  palette: Palette,
  theme: SlideTheme,
): Promise<SlideElement | undefined> {
  const xfrm = readXfrm(childOf(node, 'xfrm'));
  const graphic = childOf(node, 'graphic');
  const graphicData = childOf(graphic, 'graphicData');
  const uri = attr(graphicData, 'uri') ?? '';
  const name = nameOf(node, 'nvGraphicFramePr');
  const base = {
    id: nextId(ctx, 'el'),
    ...baseRect(xfrm ?? { x: 0, y: 0, width: 0, height: 0 }),
    ...(name ? { name } : {}),
    ...(hiddenOf(node, 'nvGraphicFramePr') ? { visible: false } : {}),
    ...(lockedOf(node, 'nvGraphicFramePr', 'graphicFrameLocks') ? { locked: true } : {}),
  };
  const tableNode = childOf(graphicData, 'tbl');
  if (tableNode) {
    const table = parseTable(tableNode, ctx, xfrm, palette, theme) as TableElement;
    return { ...table, ...base };
  }

  // Chart: read the linked chart part, take categories and series values, and redraw it on the canvas as an editable chart.
  // Only fall back to a placeholder when the data is unavailable (missing rel / corrupt part / no series).
  const chartNode = childOf(graphicData, 'chart');
  const chartRId = chartNode ? (attr(chartNode, 'id') ?? attr(chartNode, 'r:id')) : undefined;
  if (chartRId) {
    const data = await readChartData(ctx, slidePart, rels, chartRId, palette);
    if (data) {
      const normalized = normalizeChartData(data.categories, data.series, data.chartType);
      const element: ChartElement = {
        ...base,
        type: 'chart',
        chartType: data.chartType,
        categories: normalized.categories,
        series: normalized.series,
        options: data.options,
        title: data.title,
        revision: 1,
      };
      return element;
    }
  }

  // The placeholder reuses the original rect to preserve the layout structure
  if (uri.includes('chart')) return noteUnsupported(ctx, 'chart', '图表', base);
  if (uri.includes('diagram')) return noteUnsupported(ctx, 'diagram', 'SmartArt', base);
  if (uri.includes('ole')) return noteUnsupported(ctx, 'ole', '嵌入对象', base);
  return noteUnsupported(ctx, uri || 'unknown', '图形框架', base);
}

async function parseSpTreeNode(
  node: XmlNode,
  ctx: ImportContext,
  slidePart: string,
  rels: Map<string, Relationship>,
  palette: Palette,
  theme: SlideTheme,
): Promise<SlideElement | undefined> {
  const kind = localNameOf(node);
  switch (kind) {
    case 'sp':
      return parseShape(node, ctx, slidePart, rels, palette, theme);
    case 'pic':
      return parsePicture(node, ctx, slidePart, rels, palette);
    case 'cxnSp':
      return parseConnector(node, ctx, palette);
    case 'graphicFrame':
      return parseGraphicFrame(node, ctx, slidePart, rels, palette, theme);
    case 'grpSp':
      return parseGroup(node, ctx, slidePart, rels, palette, theme);
    case 'AlternateContent': {
      const choice = childOf(node, 'Choice') ?? childOf(node, 'Fallback');
      if (!choice) return undefined;
      const inner = childrenOf(choice).filter((item) => localNameOf(item) !== 'drawing');
      if (inner.length > 0) {
        const first = inner[0];
        return parseSpTreeNode(first, ctx, slidePart, rels, palette, theme);
      }
      return undefined;
    }
    case 'contentPart':
      return noteUnsupported(ctx, 'ink', '墨迹/内容部件');
    default:
      return undefined;
  }
}

/**
 * grpSp: parse children first, then map sub-coordinates to **group-relative coordinates** using chOff/chExt.
 *
 * The model stores children relative to the group origin (see the `GroupElement` comment),
 * so groupX/groupY is not added here — otherwise rendering would offset them twice.
 */
async function parseGroup(
  node: XmlNode,
  ctx: ImportContext,
  slidePart: string,
  rels: Map<string, Relationship>,
  palette: Palette,
  theme: SlideTheme,
): Promise<SlideElement | undefined> {
  const groupPr = childOf(node, 'grpSpPr');
  const xfrm = readXfrm(childOf(groupPr, 'xfrm'));
  const children: SlideElement[] = [];
  for (const childItem of childrenOf(node)) {
    const childNode = localNameOf(childItem) === 'spTree' ? childItem : childItem;
    const parsed = await parseSpTreeNode(childNode, ctx, slidePart, rels, palette, theme);
    if (parsed) children.push(parsed);
  }
  if (children.length === 0) return undefined;

  const groupX = emuPx(xfrm?.x);
  const groupY = emuPx(xfrm?.y);
  const groupW = emuPx(xfrm?.width);
  const groupH = emuPx(xfrm?.height);
  const chOffNode = childOf(childOf(groupPr, 'xfrm'), 'chOff');
  const chExtNode = childOf(childOf(groupPr, 'xfrm'), 'chExt');
  const offX = emuPx(numAttr(chOffNode, 'x'));
  const offY = emuPx(numAttr(chOffNode, 'y'));
  const extW = emuPx(numAttr(chExtNode, 'cx')) || groupW;
  const extH = emuPx(numAttr(chExtNode, 'cy')) || groupH;
  const sx = extW > 0 ? groupW / extW : 1;
  const sy = extH > 0 ? groupH / extH : 1;

  // Only the direct children are re-based on the subgroup origin (their own children are already
  // relative to them), but the outer scale has to reach the whole subtree: nested groups keep a
  // fixed chExt, so an unscaled grandchild would be off by the outer ratio.
  const mapped = children.map((child) =>
    scaleSubtree({ ...child, x: child.x - offX, y: child.y - offY } as SlideElement, sx, sy),
  );

  return {
    id: nextId(ctx, 'el'),
    type: 'group',
    x: groupX,
    y: groupY,
    width: groupW,
    height: groupH,
    rotation: xfrm?.rotation === undefined ? undefined : xfrm.rotation / 60000,
    children: mapped,
    ...(nameOf(node, 'nvGrpSpPr') ? { name: nameOf(node, 'nvGrpSpPr') as string } : {}),
    ...(hiddenOf(node, 'nvGrpSpPr') ? { visible: false } : {}),
    ...(lockedOf(node, 'nvGrpSpPr', 'grpSpLocks') ? { locked: true } : {}),
    ...(xfrm?.flipX ? { flipX: true } : {}),
    ...(xfrm?.flipY ? { flipY: true } : {}),
  };
}

/**
 * Scale an element and everything below it by (sx, sy).
 *
 * Group children are stored relative to the group origin, so scaling the box and the descendants
 * together keeps the layout consistent; line `points` are relative offsets and must scale too.
 */
function scaleSubtree(element: SlideElement, sx: number, sy: number): SlideElement {
  const next = { ...element } as SlideElement;
  next.x = element.x * sx;
  next.y = element.y * sy;
  next.width = element.width * sx;
  next.height = element.height * sy;
  if (next.type === 'line') {
    next.points = next.points.map((value, index) => (index % 2 === 0 ? value * sx : value * sy));
  } else if (next.type === 'group') {
    next.children = next.children.map((child) => scaleSubtree(child, sx, sy));
  }
  return next;
}

/**
 * Parse speaker notes: find the notesSlide part from the slide's rels and take the body placeholder text.
 * Returns undefined when missing (or empty), so no empty notes field is written.
 */
async function parseNotesText(
  ctx: ImportContext,
  slidePart: string,
  rels: Map<string, Relationship>,
): Promise<string | undefined> {
  const notesRel = [...rels.values()].find((rel) => rel.type.includes('notesSlide'));
  if (!notesRel) return undefined;
  const notesPart = normalizePartPath(slidePart, notesRel.target);
  const notesXml = await readXmlPart(ctx.zip, notesPart);
  if (!notesXml) return undefined;
  const spTree = childOf(childOf(notesXml, 'cSld'), 'spTree');
  for (const sp of childrenNamed(spTree, 'sp')) {
    const ph = childOf(childOf(childOf(sp, 'nvSpPr'), 'nvPr'), 'ph');
    if (!ph) continue;
    // The notes body placeholder is type="body" idx="1"; skip the rest (slide index, slide thumbnail)
    if (attr(ph, 'type') !== 'body' && attr(ph, 'idx') !== '1') continue;
    const body = childOf(sp, 'txBody');
    const text = childrenNamed(body, 'p')
      .map((paragraph) => textOf(paragraph) ?? '')
      .join('\n')
      .trim();
    if (text) return text;
  }
  return undefined;
}

/** Parse one spTree level (document order is z-order) */
async function parseSpTree(
  spTree: XmlNode | undefined,
  ctx: ImportContext,
  slidePart: string,
  rels: Map<string, Relationship>,
  palette: Palette,
  theme: SlideTheme,
): Promise<SlideElement[]> {
  const elements: SlideElement[] = [];
  for (const childNode of childrenOf(spTree)) {
    if (localNameOf(childNode) === 'spTree') continue;
    const parsed = await parseSpTreeNode(childNode, ctx, slidePart, rels, palette, theme);
    if (parsed) elements.push(parsed);
  }
  const merged = mergeInheritedGeometry(elements, ctx.layoutPlaceholders);
  // Resolve connector bindings only for elements at this tree level (group children keep their
  // group-relative coordinates and would need a group-aware pass).
  const present = new Set(merged);
  const byId = new Map(merged.map((element) => [element.id, element]));
  // `a:stCxn/@idx` only names the attached edge; the endpoint along that edge comes from the
  // connector's own `a:xfrm`. Reading the site alone collapsed a corner-to-corner elbow connector
  // onto two edge midpoints, so PowerPoint and the canvas disagreed.
  const bind = (
    line: LineElement,
    ref: { id: string; site?: number },
    which: 'start' | 'end',
  ): ConnectorEnd | undefined => {
    const shapeId = ctx.shapeIdMap.get(ref.id);
    if (!shapeId) return undefined;
    const shape = byId.get(shapeId);
    const site = siteFromOoxml(ref.site);
    const offset = shape ? offsetAlongSite(shape, site, lineEndPoint(line, which)) : undefined;
    return { shapeId, site, offset };
  };
  for (const ref of ctx.connectorRefs) {
    if (!present.has(ref.element)) continue;
    if (ref.start) {
      const start = bind(ref.element, ref.start, 'start');
      if (start) ref.element.startCxn = start;
    }
    if (ref.end) {
      const end = bind(ref.element, ref.end, 'end');
      if (end) ref.element.endCxn = end;
    }
  }
  return withResolvedConnectors(merged);
}

/** A connector's own stored endpoint in page coordinates (before site rebinding) */
function lineEndPoint(line: LineElement, which: 'start' | 'end'): { x: number; y: number } {
  const index = which === 'start' ? 0 : line.points.length - 2;
  return {
    x: line.x + (line.points[index] ?? 0),
    y: line.y + (line.points[index + 1] ?? 0),
  };
}

/**
 * Placeholder geometry inheritance: when a placeholder on the slide has no xfrm of its own,
 * fill position and size from the same-named placeholder (kind + idx) on the layout.
 */
function mergeInheritedGeometry(
  elements: SlideElement[],
  layoutPlaceholders: Map<string, Rect>,
): SlideElement[] {
  return elements.map((element) => {
    if (element.width > 0 && element.height > 0) return element;
    if (!element.placeholder) return element;
    const key = `${element.placeholder.kind}:${element.placeholder.index ?? ''}`;
    const fallback =
      layoutPlaceholders.get(key) ?? layoutPlaceholders.get(`${element.placeholder.kind}:`);
    if (!fallback) return element;
    return { ...element, ...fallback };
  });
}

export interface ImportedDeck {
  doc: SlideDoc;
  report: ImportReport;
}

async function readXmlPart(zip: JSZip, path: string): Promise<XmlNode | undefined> {
  const text = await readTextPart(zip, path);
  if (!text) return undefined;
  const parsed = parseXml(text);
  return parsed[0];
}

/** `p:clrMap` on a master / `a:overrideClrMapping` inside `p:clrMapOvr` on a layout or slide */
function readClrMap(
  root: XmlNode | undefined,
  tag: 'clrMap' | 'overrideClrMapping',
): Palette | undefined {
  const node = findFirst(root, tag);
  return node ? parseClrMap(node) : undefined;
}

/**
 * Resolve the theme palette and font scheme from the layout / master part.
 *
 * Returns two palettes because the alias map (`bg1/tx1/…` → `lt1/dk1/…`) is inherited separately:
 * the master owns `p:clrMap`, a layout may override it through `a:overrideClrMapping`, and each part
 * has to be read with its own mapping (a master painting `bg1` must not follow the layout's override).
 */
async function resolveThemeChain(
  ctx: ImportContext,
  slidePart: string,
  rels: Map<string, Relationship>,
): Promise<{
  theme: SlideTheme;
  palette: Palette;
  layoutPalette: Palette;
  layoutId: string;
  masterId: string;
}> {
  const defaultTheme = createDoc().theme;
  let theme = defaultTheme;
  let layoutId = '';
  let masterId = '';
  let masterClrMap: Palette | undefined;
  let layoutClrMap: Palette | undefined;

  const layoutRel = [...rels.values()].find((rel) => rel.type.endsWith('/slideLayout'));
  if (layoutRel) {
    const layoutPart = normalizePartPath(slidePart, layoutRel.target);
    layoutId = layoutPart;
    const layoutXml = await readXmlPart(ctx.zip, layoutPart);
    if (layoutXml) {
      layoutClrMap = readClrMap(layoutXml, 'overrideClrMapping');
      const cSldLayout = childOf(childOf(layoutXml, 'cSld'), 'spTree');
      void cSldLayout;
      const layoutRels = await readRels(ctx.zip, layoutPart);
      const masterRel = [...layoutRels.values()].find((rel) => rel.type.endsWith('/slideMaster'));
      if (masterRel) {
        const masterPart = normalizePartPath(layoutPart, masterRel.target);
        masterId = masterPart;
        const masterRels = await readRels(ctx.zip, masterPart);
        const masterXml = await readXmlPart(ctx.zip, masterPart);
        masterClrMap = readClrMap(masterXml, 'clrMap');
        const themeRel = [...masterRels.values()].find((rel) => rel.type.endsWith('/theme'));
        if (themeRel) {
          const themePart = normalizePartPath(masterPart, themeRel.target);
          const themeText = await readTextPart(ctx.zip, themePart);
          if (themeText) theme = parseTheme(themeText);
        }
      }
    }
  }
  return {
    theme,
    palette: applyClrMap(theme.colors, masterClrMap),
    // A layout override only renames slots; the master mapping still fills the ones it leaves out
    layoutPalette: applyClrMap(theme.colors, { ...masterClrMap, ...layoutClrMap }),
    layoutId,
    masterId,
  };
}

/** layout part → SlideLayout (with placeholder elements, used by the gallery and geometry inheritance) */
async function parseLayoutPart(
  ctx: ImportContext,
  layoutPart: string,
  palette: Palette,
  theme: SlideTheme,
): Promise<{
  layout: SlideLayout;
  placeholders: Map<string, { x: number; y: number; width: number; height: number }>;
  placeholderStyles: Map<string, StyleLevels>;
}> {
  const layoutXml = await readXmlPart(ctx.zip, layoutPart);
  const layout: SlideLayout = { id: layoutPart, masterId: '', elements: [] };
  const placeholders = new Map<string, { x: number; y: number; width: number; height: number }>();
  const placeholderStyles = new Map<string, StyleLevels>();
  const rels = await readRels(ctx.zip, layoutPart);
  // Hyperlinks inside layout elements resolve against the layout's own rels
  ctx.rels = rels;
  ctx.part = layoutPart;
  // Layout elements belong to the layout's own style scope, not the slide being imported
  ctx.textStyles = undefined;
  ctx.placeholderTextStyles = undefined;
  if (!layoutXml) return { layout, placeholders, placeholderStyles };
  const masterRel = [...rels.values()].find((rel) => rel.type.endsWith('/slideMaster'));
  if (masterRel) layout.masterId = normalizePartPath(layoutPart, masterRel.target);

  const cSld = childOf(layoutXml, 'cSld');
  const spTree = childOf(cSld, 'spTree');
  const layoutCtx = ctx;
  layoutCtx.layoutPlaceholders = new Map();
  for (const node of childrenOf(spTree)) {
    const kind = localNameOf(node);
    if (kind !== 'sp' && kind !== 'pic' && kind !== 'graphicFrame' && kind !== 'grpSp') continue;
    const spPr = childOf(node, 'spPr') ?? childOf(node, 'grpSpPr');
    const xfrm = readXfrm(childOf(spPr, 'xfrm'));
    const nvSpPr = childOf(node, 'nvSpPr');
    const ph = childOf(childOf(nvSpPr, 'nvPr'), 'ph');
    if (ph) {
      const key = `${attr(ph, 'type') ?? 'body'}:${attr(ph, 'idx') ?? ''}`;
      placeholders.set(key, baseRect(xfrm));
      const levels = parseStyleLevels(
        childOf(childOf(node, 'txBody'), 'lstStyle'),
        palette,
        theme,
        ctx,
      );
      if (levels) placeholderStyles.set(key, levels);
    }
    const element = await parseSpTreeNode(node, layoutCtx, layoutPart, rels, palette, theme);
    if (element) layout.elements.push(element);
  }
  layout.name = attr(cSld, 'name');
  const bg = await parseBackground(
    childOf(layoutXml, 'bg') ?? childOf(cSld, 'bg'),
    palette,
    layoutPart,
    rels,
    ctx,
  );
  if (bg) layout.background = bg;
  return { layout, placeholders, placeholderStyles };
}

/**
 * slideMaster → SlideMaster (with placeholder geometry).
 *
 * In Office-generated files, layout placeholders usually carry **no** `<p:spPr>/<a:xfrm>`; the real
 * position lives on the matching master placeholder, so the master must be parsed as a geometry fallback.
 */
async function parseMasterPart(
  ctx: ImportContext,
  masterPart: string,
  palette: Palette,
  theme: SlideTheme,
): Promise<{
  master: SlideMaster;
  placeholders: Map<string, Rect>;
  textStyles?: TextStyles;
  placeholderStyles: Map<string, StyleLevels>;
}> {
  const masterXml = await readXmlPart(ctx.zip, masterPart);
  const master: SlideMaster = { id: masterPart, name: theme.name, elements: [] };
  const placeholders = new Map<string, Rect>();
  const placeholderStyles = new Map<string, StyleLevels>();
  if (!masterXml) return { master, placeholders, placeholderStyles };

  const rels = await readRels(ctx.zip, masterPart);
  // Hyperlinks inside master elements resolve against the master's own rels
  ctx.rels = rels;
  ctx.part = masterPart;
  // Master elements belong to the master's own style scope
  ctx.textStyles = undefined;
  ctx.placeholderTextStyles = undefined;
  const cSld = childOf(masterXml, 'cSld');
  const spTree = childOf(cSld, 'spTree');
  for (const node of childrenOf(spTree)) {
    const kind = localNameOf(node);
    if (kind !== 'sp' && kind !== 'pic' && kind !== 'graphicFrame' && kind !== 'grpSp') continue;
    const spPr = childOf(node, 'spPr') ?? childOf(node, 'grpSpPr');
    const xfrm = readXfrm(childOf(spPr, 'xfrm'));
    const ph = childOf(childOf(childOf(node, 'nvSpPr'), 'nvPr'), 'ph');
    if (ph) {
      const key = `${attr(ph, 'type') ?? 'body'}:${attr(ph, 'idx') ?? ''}`;
      placeholders.set(key, baseRect(xfrm));
      const levels = parseStyleLevels(
        childOf(childOf(node, 'txBody'), 'lstStyle'),
        palette,
        theme,
        ctx,
      );
      if (levels) placeholderStyles.set(key, levels);
    }
    const element = await parseSpTreeNode(node, ctx, masterPart, rels, palette, theme);
    if (element) master.elements.push(element);
  }
  const bg = await parseBackground(childOf(cSld, 'bg'), palette, masterPart, rels, ctx);
  if (bg) master.background = bg;
  // p:txStyles sits next to p:cSld on the master part
  const textStyles = parseTxStyles(childOf(masterXml, 'txStyles'), palette, theme, ctx);
  return { master, placeholders, textStyles, placeholderStyles };
}

/** Merge inherited placeholder geometry: master as fallback → layout overrides (both need a valid size) */
function mergePlaceholderRects(
  base: Map<string, Rect> | undefined,
  override: Map<string, Rect> | undefined,
): Map<string, Rect> {
  const merged = new Map<string, Rect>();
  for (const source of [base, override]) {
    if (!source) continue;
    for (const [key, rect] of source) {
      if (rect.width > 0 && rect.height > 0) merged.set(key, rect);
    }
  }
  return merged;
}

/** File entry: validate, read bytes once, then prefer the worker (M0-5) */
export async function importPptxFile(file: File): Promise<ToolResult<ImportedDeck>> {
  const check = checkImportFile(file);
  if (!check.ok) return check;

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFileBuffer(file));
  } catch {
    return { ok: false, error: 'IMPORT_FAILED' };
  }

  const viaWorker = await importPptxInWorker(bytes, file.name);
  return viaWorker ?? importPptxBytes(bytes, file.name);
}

/** Byte entry: shared by the main thread and the worker, so both paths behave identically */
export async function importPptxBytes(
  bytes: Uint8Array,
  fileName: string,
): Promise<ToolResult<ImportedDeck>> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    return { ok: false, error: 'IMPORT_FAILED' };
  }
  const presentationText = await readTextPart(zip, 'ppt/presentation.xml');
  const presentationXml = presentationText ? parseXml(presentationText)[0] : undefined;
  if (!presentationXml) return { ok: false, error: 'IMPORT_FAILED' };

  const presentationRels = await readRels(zip, 'ppt/presentation.xml');
  const sldIds = childrenNamed(childOf(presentationXml, 'sldIdLst'), 'sldId');
  const slideParts: string[] = [];
  /** `p:sldId@id` → slide index, so the section list (`p14:sldId`) can be resolved to our slides */
  const slideIndexById = new Map<number, number>();
  for (const sldId of sldIds) {
    // `p:sldId` carries both a plain `id` (256+) and the relationship `r:id`: read the prefixed one explicitly
    const rId = attr(sldId, 'r:id');
    const rel = rId ? presentationRels.get(rId) : undefined;
    if (rel) {
      const id = numAttr(sldId, 'id');
      if (id !== undefined) slideIndexById.set(id, slideParts.length);
      slideParts.push(normalizePartPath('ppt/presentation.xml', rel.target));
    }
  }
  const slidePartNames = Object.keys(zip.files).filter((name) =>
    /^ppt\/slides\/slide\d+\.xml$/.test(name),
  );
  const ordered = slideParts.length > 0 ? slideParts : slidePartNames.sort();

  const sldSz = childOf(presentationXml, 'sldSz');
  const width = emuPx(numAttr(sldSz, 'cx')) || 1280;
  const height = emuPx(numAttr(sldSz, 'cy')) || 720;

  const ctx: ImportContext = {
    zip,
    media: {},
    mediaByPart: new Map(),
    seq: 0,
    placeholders: 0,
    skipped: new Set<string>(),
    layoutPlaceholders: new Map(),
    shapeIdMap: new Map(),
    connectorRefs: [],
    rels: new Map(),
    part: '',
  };
  /** 未能还原的切换/动画（`p:timing` 子集之外的效果），交给保真报告 */
  const unsupportedMotion: string[] = [];
  // Comments live in per-slide parts; collect them into the document-level thread list (M0-6)
  const commentAuthors = await readCommentAuthors(zip);
  const importedComments: CommentThread[] = [];

  const doc: SlideDoc = {
    id: createId('doc'),
    name: fileName.replace(/\.pptx?$/i, ''),
    width,
    height,
    theme: createDoc().theme,
    masters: [],
    layouts: [],
    slides: [],
    media: ctx.media,
    version: 1,
    schemaVersion: SCHEMA_VERSION,
  };

  const layoutCache = new Map<string, SlideLayout>();
  const layoutRects = new Map<string, Map<string, Rect>>();
  const layoutPlaceholderStyles = new Map<string, Map<string, StyleLevels>>();
  const masterCache = new Map<string, SlideMaster>();
  const masterRects = new Map<string, Map<string, Rect>>();
  const masterTextStyles = new Map<string, TextStyles | undefined>();
  const masterPlaceholderStyles = new Map<string, Map<string, StyleLevels>>();

  for (const slidePart of ordered) {
    const slideXml = await readXmlPart(zip, slidePart);
    if (!slideXml) continue;
    const rels = await readRels(zip, slidePart);
    importedComments.push(...(await readSlideComments(zip, slidePart, rels, commentAuthors)));
    const { theme, palette, layoutPalette, layoutId } = await resolveThemeChain(
      ctx,
      slidePart,
      rels,
    );
    doc.theme = theme;
    // A slide may override the alias map again (`p:clrMapOvr/a:overrideClrMapping`)
    const slideClrMap = readClrMap(slideXml, 'overrideClrMapping');
    const slidePalette = slideClrMap ? applyClrMap(layoutPalette, slideClrMap) : layoutPalette;

    if (layoutId && !layoutCache.has(layoutId)) {
      const parsed = await parseLayoutPart(ctx, layoutId, layoutPalette, theme);
      layoutCache.set(layoutId, parsed.layout);
      layoutRects.set(layoutId, parsed.placeholders);
      layoutPlaceholderStyles.set(layoutId, parsed.placeholderStyles);
      if (parsed.layout.masterId && !masterCache.has(parsed.layout.masterId)) {
        const masterParsed = await parseMasterPart(ctx, parsed.layout.masterId, palette, theme);
        masterCache.set(masterParsed.master.id, masterParsed.master);
        masterRects.set(masterParsed.master.id, masterParsed.placeholders);
        masterTextStyles.set(masterParsed.master.id, masterParsed.textStyles);
        masterPlaceholderStyles.set(masterParsed.master.id, masterParsed.placeholderStyles);
      }
    }
    // Placeholder geometry: master as fallback (Office layouts often omit xfrm on placeholders)
    ctx.layoutPlaceholders = mergePlaceholderRects(
      layoutId ? masterRects.get(layoutCache.get(layoutId ?? '')?.masterId ?? '') : undefined,
      layoutId ? layoutRects.get(layoutId) : undefined,
    );
    // Text defaults: master p:txStyles → master/layout placeholder a:lstStyle
    const masterId = layoutCache.get(layoutId ?? '')?.masterId ?? '';
    ctx.textStyles = masterTextStyles.get(masterId);
    ctx.placeholderTextStyles = mergePlaceholderStyles(
      masterPlaceholderStyles.get(masterId) ?? new Map<string, StyleLevels>(),
      layoutPlaceholderStyles.get(layoutId ?? '') ?? new Map<string, StyleLevels>(),
    );

    const cSld = childOf(slideXml, 'cSld');
    const spTree = childOf(cSld, 'spTree');
    // `cNvPr@id` restarts at 1 on every slide, so the spid map must be per-slide; a stale entry
    // from the previous slide would resolve `p:timing` to the wrong element.
    ctx.shapeIdMap.clear();
    // Layout/master parsing sets ctx.rels to its own part; restore the slide's rels for hyperlinks
    ctx.rels = rels;
    ctx.part = slidePart;
    const elements = await parseSpTree(
      spTree as XmlNode,
      ctx,
      slidePart,
      rels,
      slidePalette,
      theme,
    );
    const bgNode = findBackgroundNode(slideXml);
    const background =
      (await parseBackground(bgNode, slidePalette, slidePart, rels, ctx)) ??
      layoutCache.get(layoutId ?? '')?.background;

    const motion = parseSlideMotion(slideXml, ctx.shapeIdMap);
    unsupportedMotion.push(...motion.unsupported);

    doc.slides.push({
      id: slidePart,
      layoutId: layoutId || undefined,
      elements,
      background,
      notes: await parseNotesText(ctx, slidePart, rels),
      // `p:sld@show="0"` marks a hidden slide (skipped when presenting / printing)
      ...(attr(slideXml, 'show') === '0' ? { hidden: true } : {}),
      ...(motion.transition ? { transition: motion.transition } : {}),
      ...(motion.animations.length > 0 ? { animations: motion.animations } : {}),
    });
  }

  doc.layouts = [...layoutCache.values()];
  doc.masters = [...masterCache.values()];
  if (doc.slides.length === 0) return { ok: false, error: 'EMPTY' };

  // Sections (P2-S6): boundaries only, resolved against the slide ids we just assigned
  const importedSections = sectionsFromStarts(
    readSections(presentationXml, slideIndexById),
    doc.slides,
    createId,
    DEFAULT_SECTION_NAME,
  );
  if (hasSections(importedSections)) doc.sections = importedSections;
  if (importedComments.length > 0) doc.comments = importedComments;

  return {
    ok: true,
    value: {
      doc,
      report: {
        placeholders: ctx.placeholders,
        skipped: [...ctx.skipped],
        unsupportedMotion: [...new Set(unsupportedMotion)],
      },
    },
  };
}

function findBackgroundNode(slide: XmlNode): XmlNode | undefined {
  const bg = childrenOf(slide).find((node) => localNameOf(node) === 'bg');
  if (bg) return bg;
  const cSld = childOf(slide, 'cSld');
  return childrenOf(cSld).find((node) => localNameOf(node) === 'bg');
}

/** Expose internals for external use (tests/export) */
export const __internals = { pxToEmu, scaleSubtree };

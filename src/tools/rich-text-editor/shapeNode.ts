import { mergeAttributes, Node } from '@tiptap/core';
import {
  NodeSelection,
  Plugin,
  PluginKey,
  type EditorState,
  type Transaction,
} from '@tiptap/pm/state';
import type { DOMOutputSpec, Node as PmNode } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import type { ShapeGeometry } from '../../core/drawing/geometry';
import {
  resolvePresetGeometry,
  shapeAdjustments,
  type ShapeGroup,
} from '../../core/drawing/shapeDefs';
import { SHAPE_PRESETS as SHARED_SHAPE_PRESETS } from '../../core/drawing/shapeCatalog';
import {
  applyStyleToAllRuns,
  cleanStyle,
  mergeRichTextStyle,
  normalizeRichTextRuns,
  plainTextOfRuns,
  richTextStyleToCss,
  runsFromText,
  styleOfRun,
  type RichTextRun,
  type RichTextStyle,
} from '../../core/richText/runs';
import { normalizeImageLayer, type ImageLayer } from './imageLayer';
import { shapePathD } from './shapeSvg';

/**
 * Rich-text shape node (P3-1.1): a block atom carrying a DrawingML preset shape.
 *
 * The node stores exactly what `wps:wsp` needs — `prst` + `adj`, box, rotation, fill, outline and
 * anchor mode — so the docx writer is a mechanical translation (`docxShapeExport.ts`) and nothing
 * is re-derived from pixels. Geometry itself is never stored: `core/drawing` resolves `prst`+`adj`
 * into a `ShapeGeometry` on every render, which is what keeps resize cheap and `avLst` lossless.
 *
 * Rendering is a plain DOM spec (SVG path in pixel space) rather than a NodeView: drafts, print,
 * PDF snapshots and `getHTML()` then all carry the same markup, and interaction lives in the React
 * overlay (`ShapeOverlay.tsx`) like the existing image resize handles.
 */

export type ShapeDash = 'solid' | 'dash' | 'dot';

export interface DocShapeAttrs {
  /** Stable id used by the docx placeholder token (`⟦SHAPE:id⟧`) */
  shapeId: string;
  prst: string;
  adj: Record<string, number> | null;
  width: number;
  height: number;
  /** Degrees, clockwise */
  rotation: number;
  fill: string;
  stroke: string;
  strokeWidth: number;
  dash: ShapeDash | null;
  layer: ImageLayer;
  offsetX: number | null;
  offsetY: number | null;
  /** Plain text inside the shape (P3-1.4: single style per shape, edited from the panel) */
  text: string;
  /** Text style: one run style per shape, the deliberate simplification of a full text box */
  textSize: number;
  textColor: string;
  textBold: boolean;
  textItalic: boolean;
  textUnderline: boolean;
  textStrike: boolean;
  /** Rich text runs; when present they override the single-style text fields above */
  textRuns: RichTextRun[] | null;
  textAlign: 'left' | 'center' | 'right';
  /** Horizontal placement of the shape on its own line (inline shapes would otherwise always be left) */
  align: 'left' | 'center' | 'right';
  name: string | null;
}

/**
 * SVG 命名空间。必须显式传给 ProseMirror：DOMOutputSpec 的标签写成 `"<ns> <tag>"` 时，
 * 解析器会走 `createElementNS`，否则 `document.createElement('svg')` 得到的是 HTML 命名空间里的
 * 未知元素 —— 属性 `viewBox` 被小写成 `viewbox`、浏览器不会按 SVG 绘制，结果就是"能选中但看不见"。
 */
const SVG_NS = 'http://www.w3.org/2000/svg';

export const DEFAULT_SHAPE_SIZE = { width: 170, height: 100 } as const;
export const DEFAULT_SHAPE_FILL = '#4472C4';
export const DEFAULT_SHAPE_STROKE = '#2F5597';

/** Palette offered in the insert panel: the shared shape library (same presets as the slide editor) */
export const SHAPE_PRESETS: { group: ShapeGroup; prst: string; labelKey: string }[] =
  SHARED_SHAPE_PRESETS.map((preset) => ({
    group: preset.group,
    prst: preset.prst,
    labelKey: preset.labelKey,
  }));

let shapeCounter = 0;

const shapeDragKey = new PluginKey('docShapeDrag');

/** Fresh id for a new shape; unique per session, so export tokens never collide */
export function createShapeId(): string {
  shapeCounter += 1;
  return `shp${Date.now().toString(36)}${shapeCounter}`;
}

function num(value: unknown, fallback: number): number {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : fallback;
}

function positive(value: unknown, fallback: number): number {
  return Math.max(8, Math.round(num(value, fallback)));
}

function parseAdj(raw: string | null | undefined): Record<string, number> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    }
    return Object.keys(out).length > 0 ? out : null;
  } catch {
    // A corrupt fragment must not swallow the shape itself
    return null;
  }
}

function normalizeDash(raw: string | null | undefined): ShapeDash | null {
  return raw === 'dash' || raw === 'dot' || raw === 'solid' ? raw : null;
}

/** Drop non-finite adjustment values: they cannot be written to `a:gd` and break round-trips */
function sanitizeAdj(
  adj: Record<string, number> | null | undefined,
): Record<string, number> | null {
  if (!adj) return null;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(adj)) {
    if (Number.isFinite(value)) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function sanitizeTextRuns(raw: unknown): RichTextRun[] | null {
  if (!Array.isArray(raw)) return null;
  const runs: RichTextRun[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (typeof record.text !== 'string' || record.text.length === 0) continue;
    runs.push({ ...cleanStyle(record as RichTextStyle), text: record.text });
  }
  if (runs.length === 0) return null;
  const normalized = normalizeRichTextRuns(runs);
  return plainTextOfRuns(normalized).length > 0 ? normalized : null;
}

function parseTextRunsAttr(raw: string | null | undefined): RichTextRun[] | null {
  if (!raw) return null;
  try {
    return sanitizeTextRuns(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

function styleEquals(a: RichTextStyle, b: RichTextStyle): boolean {
  return JSON.stringify(cleanStyle(a)) === JSON.stringify(cleanStyle(b));
}

/** Base (whole-shape) text style; rich runs override fields on top of this */
export function docShapeTextBaseStyle(spec: DocShapeAttrs): RichTextStyle {
  return {
    bold: spec.textBold,
    italic: spec.textItalic,
    underline: spec.textUnderline,
    strike: spec.textStrike,
    size: spec.textSize,
    color: spec.textColor,
  };
}

/** Materialize effective runs: stored rich runs when present, otherwise the legacy single style */
export function docShapeTextRuns(spec: DocShapeAttrs): RichTextRun[] {
  const base = docShapeTextBaseStyle(spec);
  if (spec.textRuns && spec.textRuns.length > 0) {
    return normalizeRichTextRuns(
      spec.textRuns.map((run) => ({
        ...mergeRichTextStyle(base, styleOfRun(run)),
        text: run.text,
      })),
    );
  }
  return runsFromText(spec.text, base);
}

/** True when runs carry formatting beyond the whole-shape base style (needs `data-shape-text-runs`) */
export function docShapeIsRichText(runs: readonly RichTextRun[], base: RichTextStyle): boolean {
  if (!runs.some((run) => run.text.length > 0)) return false;
  if (runs.length > 1) return true;
  return runs.some((run) => !styleEquals(styleOfRun(run), base));
}

/**
 * Whole-shape text style patch (ribbon / panel controls): updates the base fields and, when the
 * shape already carries rich runs, applies the patch to every run so partial formatting is kept.
 */
export function docShapeTextStylePatch(
  spec: DocShapeAttrs,
  patch: RichTextStyle,
): Partial<DocShapeAttrs> {
  const next: Partial<DocShapeAttrs> = {};
  if (patch.bold !== undefined) next.textBold = patch.bold;
  if (patch.italic !== undefined) next.textItalic = patch.italic;
  if (patch.underline !== undefined) next.textUnderline = patch.underline;
  if (patch.strike !== undefined) next.textStrike = patch.strike;
  if (patch.size !== undefined) next.textSize = patch.size;
  if (patch.color !== undefined) next.textColor = patch.color;
  if (spec.textRuns && spec.textRuns.length > 0) {
    const base = mergeRichTextStyle(docShapeTextBaseStyle(spec), patch);
    const updated = normalizeRichTextRuns(
      applyStyleToAllRuns(docShapeTextRuns(spec), patch).map((run) => ({
        ...mergeRichTextStyle(base, styleOfRun(run)),
        text: run.text,
      })),
    );
    next.textRuns = docShapeIsRichText(updated, base) ? updated : null;
  }
  return next;
}

/** Normalize any attribute bag (node attrs, DOM dataset, deserialized draft) into a full spec */
export function shapeSpec(attrs: Partial<DocShapeAttrs>): DocShapeAttrs {
  const textRuns = sanitizeTextRuns(attrs.textRuns);
  const text =
    typeof attrs.text === 'string' && attrs.text.length > 0
      ? attrs.text
      : textRuns
        ? plainTextOfRuns(textRuns)
        : '';
  return {
    // Never generated here: renderHTML must be deterministic. The insert command assigns the id,
    // and the docx writer mints its own token id per export.
    shapeId: typeof attrs.shapeId === 'string' ? attrs.shapeId : '',
    prst: typeof attrs.prst === 'string' && attrs.prst ? attrs.prst : 'roundRect',
    adj: sanitizeAdj(attrs.adj),
    width: positive(attrs.width, DEFAULT_SHAPE_SIZE.width),
    height: positive(attrs.height, DEFAULT_SHAPE_SIZE.height),
    rotation: Math.round(num(attrs.rotation, 0) * 10) / 10,
    fill: typeof attrs.fill === 'string' && attrs.fill ? attrs.fill : DEFAULT_SHAPE_FILL,
    stroke: typeof attrs.stroke === 'string' ? attrs.stroke : DEFAULT_SHAPE_STROKE,
    strokeWidth: Math.max(0, Math.min(24, num(attrs.strokeWidth, 1))),
    dash: attrs.dash ?? null,
    layer: normalizeImageLayer(attrs.layer ?? 'inline'),
    offsetX:
      attrs.offsetX === null || attrs.offsetX === undefined
        ? null
        : Math.round(num(attrs.offsetX, 0)),
    offsetY:
      attrs.offsetY === null || attrs.offsetY === undefined
        ? null
        : Math.round(num(attrs.offsetY, 0)),
    text,
    textSize: Math.max(6, Math.min(96, Math.round(num(attrs.textSize, 14)))),
    textColor: typeof attrs.textColor === 'string' && attrs.textColor ? attrs.textColor : '#FFFFFF',
    textBold: attrs.textBold === true,
    textItalic: attrs.textItalic === true,
    textUnderline: attrs.textUnderline === true,
    textStrike: attrs.textStrike === true,
    textRuns,
    textAlign:
      attrs.textAlign === 'left' || attrs.textAlign === 'right' ? attrs.textAlign : 'center',
    align: attrs.align === 'center' || attrs.align === 'right' ? attrs.align : 'left',
    name: typeof attrs.name === 'string' ? attrs.name : null,
  };
}

/** Geometries of a spec, resolved through the kernel (single source of truth with pptx/xlsx) */
export function shapeGeometryOf(spec: DocShapeAttrs): ShapeGeometry {
  return resolvePresetGeometry(spec.prst, spec.adj ?? undefined);
}

export function shapePathOf(spec: DocShapeAttrs): string {
  return shapePathD(shapeGeometryOf(spec), spec.width, spec.height);
}

const DASH_ARRAY: Record<ShapeDash, string | null> = {
  solid: null,
  dash: '6 4',
  dot: '2 3',
};

/** Inline frame style: size + rotation are always explicit, anchors come from the layer CSS */
export function shapeFrameStyle(spec: DocShapeAttrs): string {
  const parts = [`width: ${spec.width}px`, `height: ${spec.height}px`];
  if (spec.rotation !== 0) parts.push(`transform: rotate(${spec.rotation}deg)`);
  if (spec.layer === 'front' || spec.layer === 'behind') {
    parts.push(
      `left: ${Math.round(spec.offsetX ?? 0)}px`,
      `top: ${Math.round(spec.offsetY ?? 0)}px`,
    );
  }
  return parts.join('; ');
}

/** Read a shape spec back out of its DOM element (drafts, docx import hand-off, tests) */
export function readShapeSpec(el: Element): DocShapeAttrs | null {
  if (!el.hasAttribute('data-doc-shape')) return null;
  return shapeSpec({
    shapeId: el.getAttribute('data-shape-id') ?? undefined,
    prst: el.getAttribute('data-shape-prst') ?? undefined,
    adj: parseAdj(el.getAttribute('data-shape-adj')),
    width: num(el.getAttribute('data-shape-w'), DEFAULT_SHAPE_SIZE.width),
    height: num(el.getAttribute('data-shape-h'), DEFAULT_SHAPE_SIZE.height),
    rotation: num(el.getAttribute('data-shape-rot'), 0),
    fill: el.getAttribute('data-shape-fill') ?? undefined,
    stroke: el.getAttribute('data-shape-stroke') ?? undefined,
    strokeWidth: num(el.getAttribute('data-shape-stroke-width'), 1),
    dash: normalizeDash(el.getAttribute('data-shape-dash')),
    layer: normalizeImageLayer(el.getAttribute('data-layer')),
    offsetX: el.getAttribute('data-shape-x') ? num(el.getAttribute('data-shape-x'), 0) : null,
    offsetY: el.getAttribute('data-shape-y') ? num(el.getAttribute('data-shape-y'), 0) : null,
    text: el.getAttribute('data-shape-text') ?? '',
    textSize: num(el.getAttribute('data-shape-text-size'), 14),
    textColor: el.getAttribute('data-shape-text-color') ?? undefined,
    textBold: el.getAttribute('data-shape-text-bold') === '1',
    textItalic: el.getAttribute('data-shape-text-italic') === '1',
    textUnderline: el.getAttribute('data-shape-text-underline') === '1',
    textStrike: el.getAttribute('data-shape-text-strike') === '1',
    textRuns: parseTextRunsAttr(el.getAttribute('data-shape-text-runs')),
    textAlign:
      (el.getAttribute('data-shape-text-align') as DocShapeAttrs['textAlign']) ?? undefined,
    align: (el.getAttribute('data-align') as DocShapeAttrs['align']) ?? undefined,
    name: el.getAttribute('data-shape-name'),
  });
}

/**
 * DOM attributes for one shape. Single source of truth for `renderHTML` and for the docx importer
 * (`docxShapeImport.ts` builds its elements with the same map), so a restored shape always parses
 * back to exactly the spec it was created from.
 */
export function shapeDomAttributes(spec: DocShapeAttrs): Record<string, string> {
  const attributes: Record<string, string> = {
    'data-doc-shape': spec.prst,
    'data-shape-prst': spec.prst,
    'data-shape-w': String(spec.width),
    'data-shape-h': String(spec.height),
    'data-shape-rot': String(spec.rotation),
    'data-shape-fill': spec.fill,
    'data-shape-stroke': spec.stroke,
    'data-shape-stroke-width': String(spec.strokeWidth),
    class: 'rte-shape-node',
    style: shapeFrameStyle(spec),
  };
  if (spec.shapeId) attributes['data-shape-id'] = spec.shapeId;
  if (spec.adj) attributes['data-shape-adj'] = JSON.stringify(spec.adj);
  if (spec.dash) attributes['data-shape-dash'] = spec.dash;
  if (spec.text) attributes['data-shape-text'] = spec.text;
  attributes['data-shape-text-size'] = String(spec.textSize);
  attributes['data-shape-text-color'] = spec.textColor;
  attributes['data-shape-text-align'] = spec.textAlign;
  if (spec.textBold) attributes['data-shape-text-bold'] = '1';
  if (spec.textItalic) attributes['data-shape-text-italic'] = '1';
  if (spec.textUnderline) attributes['data-shape-text-underline'] = '1';
  if (spec.textStrike) attributes['data-shape-text-strike'] = '1';
  if (spec.textRuns && spec.textRuns.length > 0) {
    attributes['data-shape-text-runs'] = JSON.stringify(spec.textRuns);
  }
  if (spec.align !== 'left') attributes['data-align'] = spec.align;
  if (spec.name) attributes['data-shape-name'] = spec.name;
  if (spec.layer !== 'inline') attributes['data-layer'] = spec.layer;
  if (spec.offsetX !== null) attributes['data-shape-x'] = String(spec.offsetX);
  if (spec.offsetY !== null) attributes['data-shape-y'] = String(spec.offsetY);
  return attributes;
}

/** Select an existing shape node (NodeSelection is the only selection an atom supports) */
export function keepShapeSelected(tr: Transaction, pos: number): void {
  const node = tr.doc.nodeAt(pos);
  if (!node || node.type.name !== 'docShape') return;
  tr.setSelection(NodeSelection.create(tr.doc, pos));
}

/** The currently selected shape, if any */
export function findSelectedShape(state: EditorState): { pos: number; node: PmNode } | null {
  const { selection } = state;
  if (selection instanceof NodeSelection && selection.node.type.name === 'docShape') {
    return { pos: selection.from, node: selection.node };
  }
  return null;
}

/** Path a floating shape drag: no history per move, one undoable step on release */
function dragShapeOffset(view: EditorView, event: MouseEvent, pos: number, dom: HTMLElement): void {
  const node = view.state.doc.nodeAt(pos);
  if (!node) return;
  const startX = event.clientX;
  const startY = event.clientY;
  const baseX = Number(node.attrs.offsetX ?? 0);
  const baseY = Number(node.attrs.offsetY ?? 0);
  const zoomEl = dom.closest('[data-rte-zoom]');
  const zoom = Number(zoomEl?.getAttribute('data-rte-zoom') ?? 1) || 1;

  const apply = (x: number, y: number, history: boolean): void => {
    const current = view.state.doc.nodeAt(pos);
    if (!current) return;
    const tr = view.state.tr.setNodeMarkup(pos, undefined, {
      ...current.attrs,
      offsetX: Math.max(0, Math.round(x)),
      offsetY: Math.max(0, Math.round(y)),
    });
    if (!history) tr.setMeta('addToHistory', false);
    view.dispatch(tr);
  };

  const onMove = (moveEvent: MouseEvent): void => {
    apply(
      baseX + (moveEvent.clientX - startX) / zoom,
      baseY + (moveEvent.clientY - startY) / zoom,
      false,
    );
  };
  const onUp = (): void => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    const current = view.state.doc.nodeAt(pos);
    if (!current) return;
    const finalX = Number(current.attrs.offsetX ?? 0);
    const finalY = Number(current.attrs.offsetY ?? 0);
    if (finalX === baseX && finalY === baseY) return;
    apply(baseX, baseY, false);
    apply(finalX, finalY, true);
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

function cssStyleString(style: RichTextStyle): string {
  return Object.entries(richTextStyleToCss(style))
    .map(([key, value]) => {
      const prop = key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
      return `${prop}: ${String(value)}`;
    })
    .join('; ');
}

/** Visible text body of the shape: plain legacy text or one styled span per rich run */
function shapeTextHtmlSpec(spec: DocShapeAttrs): DOMOutputSpec {
  const base = docShapeTextBaseStyle(spec);
  const rich = Boolean(spec.textRuns && spec.textRuns.length > 0);
  const justify =
    spec.textAlign === 'left' ? 'flex-start' : spec.textAlign === 'right' ? 'flex-end' : 'center';
  const containerStyle = [
    `font-size: ${spec.textSize}px`,
    `color: ${spec.textColor}`,
    spec.textBold ? 'font-weight: 700' : '',
    spec.textItalic ? 'font-style: italic' : '',
    // Rich runs carry their own decoration; a decoration on the container would propagate through
    // spans that explicitly turn underline/strike off.
    !rich && spec.textUnderline && spec.textStrike
      ? 'text-decoration: underline line-through'
      : !rich && spec.textUnderline
        ? 'text-decoration: underline'
        : !rich && spec.textStrike
          ? 'text-decoration: line-through'
          : '',
    `text-align: ${spec.textAlign}`,
    `justify-content: ${justify}`,
  ]
    .filter(Boolean)
    .join('; ');
  const attrs = { class: 'rte-shape-text', style: containerStyle };
  if (!rich) return ['div', attrs, spec.text] as DOMOutputSpec;
  const children = docShapeTextRuns(spec).map(
    (run) =>
      [
        'span',
        {
          class: 'rte-shape-run',
          style: cssStyleString(mergeRichTextStyle(base, styleOfRun(run))),
        },
        run.text,
      ] as DOMOutputSpec,
  );
  return ['div', attrs, ...children] as DOMOutputSpec;
}

export const DocShape = Node.create({
  name: 'docShape',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    // Every attribute is serialized by renderHTML itself (as `data-shape-*`), so the default
    // attribute rendering must be suppressed — otherwise the HTML also carries raw
    // `prst="…"` / `adj="[object Object]"` noise that no parser reads.
    const hidden = (defaultValue: unknown) => ({ default: defaultValue, renderHTML: () => ({}) });
    return {
      shapeId: hidden(null),
      prst: hidden('roundRect'),
      adj: hidden(null),
      width: hidden(DEFAULT_SHAPE_SIZE.width),
      height: hidden(DEFAULT_SHAPE_SIZE.height),
      rotation: hidden(0),
      fill: hidden(DEFAULT_SHAPE_FILL),
      stroke: hidden(DEFAULT_SHAPE_STROKE),
      strokeWidth: hidden(1),
      dash: hidden(null),
      layer: hidden('inline'),
      offsetX: hidden(null),
      offsetY: hidden(null),
      text: hidden(''),
      textSize: hidden(14),
      textColor: hidden('#FFFFFF'),
      textBold: hidden(false),
      textItalic: hidden(false),
      textUnderline: hidden(false),
      textStrike: hidden(false),
      textRuns: hidden(null),
      textAlign: hidden('center'),
      align: hidden('left'),
      name: hidden(null),
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-doc-shape]',
        getAttrs: (el) => {
          const spec = readShapeSpec(el as Element);
          return spec ? { ...spec } : false;
        },
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    const spec = shapeSpec(node.attrs as Partial<DocShapeAttrs>);
    const dash = spec.dash ? DASH_ARRAY[spec.dash] : null;
    // The node is an atom with no content: the SVG is the visible body, the data-* attributes are
    // the only thing the draft and the docx writer read back.
    return [
      'div',
      mergeAttributes(HTMLAttributes, shapeDomAttributes(spec)),
      [
        `${SVG_NS} svg`,
        {
          class: 'rte-shape-svg',
          width: String(spec.width),
          height: String(spec.height),
          viewBox: `0 0 ${spec.width} ${spec.height}`,
          'aria-hidden': 'true',
        },
        [
          'path',
          {
            d: shapePathOf(spec),
            fill: spec.fill || 'none',
            stroke: spec.stroke || 'none',
            'stroke-width': String(spec.strokeWidth),
            ...(dash ? { 'stroke-dasharray': dash } : {}),
          },
        ],
      ],
      ...(spec.text ? [shapeTextHtmlSpec(spec)] : []),
    ];
  },

  addCommands() {
    return {
      insertDocShape:
        (options?: { prst?: string; width?: number; height?: number; text?: string }) =>
        ({ state, dispatch }) => {
          const spec = shapeSpec({
            shapeId: createShapeId(),
            prst: options?.prst ?? 'roundRect',
            width: options?.width ?? DEFAULT_SHAPE_SIZE.width,
            height: options?.height ?? DEFAULT_SHAPE_SIZE.height,
            text: options?.text ?? '',
          });
          const node = state.schema.nodes[this.name].create(spec);
          // After the current block, never mid-paragraph: splitting text around an atom leaves the
          // caret on the wrong side of the shape (same reasoning as page/section breaks)
          const { $from } = state.selection;
          const pos = $from.depth > 0 ? $from.after(1) : $from.pos;
          const tr = state.tr.insert(pos, node);
          if (pos + node.nodeSize >= tr.doc.content.size) {
            tr.insert(pos + node.nodeSize, state.schema.nodes.paragraph.create());
          }
          tr.setSelection(NodeSelection.create(tr.doc, pos));
          dispatch?.(tr.scrollIntoView());
          return true;
        },

      /**
       * 在指定文档位置插入形状（"在画布上拖拽绘制"用）。
       * 形状是 inline 流的一部分，落点只能精确到"哪个块之后"；拖拽框出来的尺寸照实写入，
       * 这样用户画多大就是多大，而不是插入后再拖手柄。
       */
      insertDocShapeAt:
        (options: {
          prst?: string;
          width?: number;
          height?: number;
          pos?: number;
          text?: string;
        }) =>
        ({ state, dispatch }) => {
          const spec = shapeSpec({
            shapeId: createShapeId(),
            prst: options?.prst ?? 'roundRect',
            width: options?.width ?? DEFAULT_SHAPE_SIZE.width,
            height: options?.height ?? DEFAULT_SHAPE_SIZE.height,
            text: options?.text ?? '',
          });
          const node = state.schema.nodes[this.name].create(spec);
          const anchor = Math.max(
            0,
            Math.min(options?.pos ?? state.selection.from, state.doc.content.size),
          );
          const $pos = state.doc.resolve(anchor);
          const pos = $pos.depth > 0 ? $pos.after(1) : $pos.pos;
          const tr = state.tr.insert(pos, node);
          if (pos + node.nodeSize >= tr.doc.content.size) {
            tr.insert(pos + node.nodeSize, state.schema.nodes.paragraph.create());
          }
          tr.setSelection(NodeSelection.create(tr.doc, pos));
          dispatch?.(tr.scrollIntoView());
          return true;
        },

      updateDocShape:
        (attrs: Partial<DocShapeAttrs>) =>
        ({ state, tr }) => {
          const found = findSelectedShape(state);
          if (!found) return false;
          const current = nodeSpec(found.node);
          tr.setNodeMarkup(found.pos, undefined, { ...current, ...attrs });
          keepShapeSelected(tr, found.pos);
          return true;
        },

      removeDocShape:
        () =>
        ({ state, tr }) => {
          const found = findSelectedShape(state);
          if (!found) return false;
          tr.delete(found.pos, found.pos + found.node.nodeSize);
          return true;
        },

      setDocShapeLayer:
        (layer: ImageLayer) =>
        ({ state, tr, view }) => {
          const found = findSelectedShape(state);
          if (!found) return false;
          const spec = nodeSpec(found.node);
          const attrs: Partial<DocShapeAttrs> = { layer };
          if (layer === 'front' || layer === 'behind') {
            const dom = view.nodeDOM(found.pos) as HTMLElement | null;
            const viewport = (view.dom as HTMLElement).getBoundingClientRect();
            const rect = dom?.getBoundingClientRect();
            const zoomEl = dom?.closest('[data-rte-zoom]');
            const zoom = Number(zoomEl?.getAttribute('data-rte-zoom') ?? 1) || 1;
            attrs.offsetX =
              spec.offsetX ??
              (rect ? Math.max(0, Math.round((rect.left - viewport.left) / zoom)) : 0);
            attrs.offsetY =
              spec.offsetY ??
              (rect ? Math.max(0, Math.round((rect.top - viewport.top) / zoom)) : 0);
          } else {
            attrs.offsetX = null;
            attrs.offsetY = null;
          }
          tr.setNodeMarkup(found.pos, undefined, { ...spec, ...attrs });
          keepShapeSelected(tr, found.pos);
          return true;
        },
    };
  },

  addProseMirrorPlugins() {
    // Floating shapes (in front of / behind text) are absolutely positioned, so a click does not
    // reliably hit them via the selection system: select on mousedown, then drag the offset.
    return [
      new Plugin({
        key: shapeDragKey,
        props: {
          handleDOMEvents: {
            mousedown(view, domEvent) {
              const event = domEvent as MouseEvent;
              if (event.button !== 0 || event.defaultPrevented) return false;
              const target = event.target as HTMLElement | null;
              const dom = target?.closest?.('.rte-shape-node[data-layer]') as HTMLElement | null;
              if (!dom) return false;
              const pos = view.posAtDOM(dom, 0);
              const node = view.state.doc.nodeAt(pos);
              if (!node || node.type.name !== 'docShape') return false;
              event.preventDefault();
              const tr = view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos));
              tr.setMeta('addToHistory', false);
              view.dispatch(tr);
              dragShapeOffset(view, event, pos, dom);
              return true;
            },
          },
        },
      }),
    ];
  },
});

function nodeSpec(node: PmNode): DocShapeAttrs {
  return shapeSpec(node.attrs as Partial<DocShapeAttrs>);
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    docShape: {
      /** Insert a preset shape after the current block */
      insertDocShape: (options?: {
        prst?: string;
        width?: number;
        height?: number;
        text?: string;
      }) => ReturnType;
      /** Insert a preset shape at a specific document position (drag-to-draw) */
      insertDocShapeAt: (options: {
        prst?: string;
        width?: number;
        height?: number;
        pos?: number;
        text?: string;
      }) => ReturnType;
      /** Update attributes of the selected shape */
      updateDocShape: (attrs: Partial<DocShapeAttrs>) => ReturnType;
      /** Delete the selected shape */
      removeDocShape: () => ReturnType;
      /** Move the selected shape between the six anchor modes */
      setDocShapeLayer: (layer: ImageLayer) => ReturnType;
    };
  }
}

/** Exposed for the overlay: does this preset expose adjustment handles? */
export function hasShapeAdjustments(prst: string): boolean {
  return shapeAdjustments(prst).length > 0;
}

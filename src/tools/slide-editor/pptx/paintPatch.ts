/**
 * Paint patch for the pptxgen channel (M2-2).
 *
 * pptxgenjs owns layout, order, charts and tables — the parts it gets right — but its paint model is a
 * subset: a solid fill and at most one outer shadow. Gradient / pattern fills and glow / soft edge /
 * inner shadow were previously routed to the hand-written writer (which then turned charts into gray
 * placeholders). This module keeps pptxgenjs for structure and re-paints only the shapes it would
 * have flattened, using the serializers from `write.ts` so both channels share one implementation.
 *
 * Addressing: `markers.ts` makes pptxgenjs write `p:cNvPr/@name="syn:<elementId>"`; the patch runs
 * before name restoration, so the marker is still there.
 *
 * Fail-safe: an element that cannot be located or rebuilt keeps the bytes pptxgenjs wrote (old
 * behaviour) and is reported in `failures` — a broken patch must never produce a broken package.
 */
import { normalizeBackground } from '../core';
import type {
  ImageElement,
  PlaceholderRef,
  ShapeElement,
  Slide,
  SlideBackground,
  SlideElement,
  TableElement,
  TextBody,
  TextElement,
  TextVert,
} from '../model/types';
import { elementIdFromMarker, markerOwnerId } from './markers';
import {
  imageBlipFillXml,
  imageFramePaintXml,
  imageOutlinePaintXml,
  slideBackgroundPaintXml,
  spPrPaintXml,
  tableBodyXml,
  textBodyXml,
} from './write';

export interface PaintPatchFailure {
  elementId?: string;
  reason: string;
}

export interface PaintPatchResult {
  xml: string;
  /** Shapes whose paint was replaced */
  patched: number;
  /** Replaced nothing because something did not line up (kept pptxgenjs bytes) */
  failures: PaintPatchFailure[];
}

/**
 * What the pptxgen channel hands back to the exporter (M2-3).
 *
 * A failed patch is *not* an export failure — the element keeps pptxgenjs' bytes and the package stays
 * valid — but it is a silent downgrade unless it reaches the loss ledger. The caller passes a
 * mutable object, fills it during `postProcess`, and reports the count afterwards.
 */
export interface PptxExportDiagnostics {
  paintPatchFailures: PaintPatchFailure[];
  /**
   * Hand-written channel only: chart element ids whose `ppt/charts` part could not be generated, so
   * they were written as the gray "Chart: …" box. Runtime-only (the document cannot predict whether
   * pptxgenjs will be available), so it is reported through `analyzeExport({ chartFallbacks })`.
   */
  chartFallbacks: string[];
}

/**
 * Whether pptxgenjs would flatten this element's paint. Only these are touched — every other shape
 * keeps the bytes pptxgenjs wrote, so the patch cannot change what already looked right.
 */
export function needsPaintPatch(element: SlideElement): boolean {
  if (element.type !== 'shape' && element.type !== 'text') return false;
  const fill = element.fill;
  // Picture fill is patched too: pptxgenjs would paint the fallback colour (M3-4 injects the rels)
  if (fill && (fill.type === 'gradient' || fill.type === 'pattern' || fill.type === 'image')) {
    return true;
  }
  return Boolean(element.glow || element.softEdge || element.innerShadow);
}

/**
 * Whether pptxgenjs' `p:pic` loses part of the model (M3-1).
 *
 * `addImage` takes data/x/y/w/h/rotate/flip/transparency only, so crop, brightness/contrast, a clip
 * shape, rounding, outline and every effect are dropped silently. Opacity is excluded: pptxgenjs
 * already writes `a:alphaModFix` for it.
 */
export function needsPicturePatch(element: SlideElement): boolean {
  if (element.type !== 'image') return false;
  return Boolean(
    element.crop ||
    element.adjust ||
    element.clipShape ||
    element.cornerRadius ||
    element.stroke ||
    element.shadow ||
    element.glow ||
    element.softEdge ||
    element.innerShadow,
  );
}

/** `<p:sp>` blocks in a slide part. `p:sp` never nests inside itself (`p:grpSp` holds them) */
const SHAPE_BLOCK = /<p:sp>[\s\S]*?<\/p:sp>/g;
const SHAPE_PROPERTIES = /<p:spPr(\s[^>]*)?>([\s\S]*?)<\/p:spPr>/;
const GEOMETRY_TAGS = ['a:prstGeom', 'a:custGeom'];

/** Index just past the geometry element (xfrm/geom stay as pptxgenjs wrote them) */
function endOfGeometry(inner: string): number {
  let end = -1;
  for (const tag of GEOMETRY_TAGS) {
    const close = inner.indexOf(`</${tag}>`);
    if (close >= 0) end = Math.max(end, close + `</${tag}>`.length);
    const selfClosing = new RegExp(`<${tag}\\b[^>]*/>`).exec(inner);
    if (selfClosing) end = Math.max(end, selfClosing.index + selfClosing[0].length);
  }
  return end;
}

/** Replace everything after the geometry with the model's paint (fill → line → effects) */
export function repaintShapeBlock(
  block: string,
  element: ShapeElement | TextElement,
  relMap?: Map<string, string>,
): string {
  const match = SHAPE_PROPERTIES.exec(block);
  if (!match) throw new Error('p:sp 缺少 p:spPr');
  const inner = match[2];
  const geometryEnd = endOfGeometry(inner);
  if (geometryEnd < 0) throw new Error('p:spPr 里找不到 a:prstGeom / a:custGeom，无法定位绘制段');

  const spPr = `<p:spPr${match[1] ?? ''}>${inner.slice(0, geometryEnd)}${spPrPaintXml(element, relMap)}</p:spPr>`;
  const start = match.index;
  return block.slice(0, start) + spPr + block.slice(start + match[0].length);
}

/**
 * Whether the pptxgen channel loses the text direction (M3-3). `addText` has no `vert` option, so
 * `a:bodyPr/@vert` is missing and a vertical text box comes back horizontal. `horz` is the default
 * and needs no attribute.
 */
export function needsTextVertPatch(element: SlideElement): boolean {
  return element.type === 'text' && Boolean(element.body?.vert && element.body.vert !== 'horz');
}

/**
 * Whether pptxgenjs loses the placeholder reference (M4-3). `addText` knows nothing about `p:ph`, so an
 * imported title/body would come back as an ordinary text box: no layout inheritance, no "click to add
 * title" prompt, and PowerPoint stops treating it as a placeholder at all.
 */
export function needsPlaceholderPatch(element: SlideElement): boolean {
  return Boolean(element.placeholder);
}

const PLACEHOLDER_TAG = /<p:ph\b[^>]*\/>/;
const EMPTY_NV_PR = /<p:nvPr(\s[^>]*)?\/>/;
const NV_PR_OPEN = /<p:nvPr(\s[^>]*)?>/;

/**
 * Write `<p:ph type="…" idx="…"/>` into the shape's `p:nvPr` (first child per CT_ApplicationNonVisual).
 *
 * Replaces an existing reference when there is one — pptxgenjs never writes it, but a block may already
 * carry it if a table cell or another writer got there first.
 */
export function setPlaceholderRef(block: string, ref: PlaceholderRef): string {
  const attributes = ` type="${ref.kind}"${ref.index ? ` idx="${ref.index}"` : ''}`;
  const tag = `<p:ph${attributes}/>`;

  const existing = PLACEHOLDER_TAG.exec(block);
  if (existing) {
    return block.slice(0, existing.index) + tag + block.slice(existing.index + existing[0].length);
  }

  const empty = EMPTY_NV_PR.exec(block);
  if (empty) {
    return `${block.slice(0, empty.index)}<p:nvPr>${tag}</p:nvPr>${block.slice(empty.index + empty[0].length)}`;
  }

  const open = NV_PR_OPEN.exec(block);
  if (!open) throw new Error('形状缺少 p:nvPr，无法写入 p:ph');
  const at = open.index + open[0].length;
  return block.slice(0, at) + tag + block.slice(at);
}

const TEXT_BODY = /<p:txBody>[\s\S]*?<\/p:txBody>/;
/** `a:bodyPr` open tag: attributes first, then either `/>` or `>` (lazy so `/>` is not eaten) */
const BODY_PROPS_OPEN = /<a:bodyPr(\s[^>]*?)?(\/?)>/;

/** Set `a:bodyPr/@vert`, replacing an existing one (a vertical box may already say `vert="horz"`) */
export function setBodyVert(block: string, vert: TextVert): string {
  const body = TEXT_BODY.exec(block);
  if (!body) throw new Error('文本框缺少 p:txBody');
  const txBody = body[0];
  const open = BODY_PROPS_OPEN.exec(txBody);
  if (!open) throw new Error('p:txBody 缺少 a:bodyPr');

  const attrs = (open[1] ?? '').replace(/\s+vert="[^"]*"/g, '');
  const rebuilt = `<a:bodyPr${attrs} vert="${vert}"${open[2] ?? ''}>`;
  const patchedBody =
    txBody.slice(0, open.index) + rebuilt + txBody.slice(open.index + open[0].length);
  return block.slice(0, body.index) + patchedBody + block.slice(body.index + txBody.length);
}

/**
 * Whether pptxgenjs would write a text body the model cannot survive (M5-4).
 *
 * pptxgenjs' text pipeline is per *run*, not per paragraph: `genXmlTextBody` writes a `<a:pPr>` for
 * every text object inside a line, and the exporter's `splitMergedParagraphs` repair therefore turned
 * each run of a paragraph into a paragraph of its own ("plain / bold / italic…" one style per line).
 * It also flattens `baseline` to superscript/subscript presets, drops `fontScale`/`lnSpcReduction`
 * from `a:normAutofit`, and turns a hard break into an extra paragraph. Every text element with
 * content is rebuilt from the model with the same serializer the hand-written channel uses.
 */
export function needsTextBodyPatch(element: SlideElement): boolean {
  if (element.type !== 'text' && element.type !== 'shape') return false;
  return (element.body?.paragraphs.length ?? 0) > 0;
}

/** Replace a shape's whole `p:txBody` with the model's paragraphs/runs/bodyPr */
export function replaceTextBody(block: string, body: TextBody): string {
  const match = TEXT_BODY.exec(block);
  if (!match) throw new Error('文本框缺少 p:txBody');
  return (
    block.slice(0, match.index) +
    textBodyXml(body, 'p') +
    block.slice(match.index + match[0].length)
  );
}

/** `p:pic` blocks; `p:pic` never nests inside itself either */
const PICTURE_BLOCK = /<p:pic>[\s\S]*?<\/p:pic>/g;
const NVPICPR = /<p:nvPicPr>[\s\S]*?<\/p:nvPicPr>/;

/** `p:graphicFrame` blocks (tables and charts); they never nest */
const GRAPHIC_FRAME_BLOCK = /<p:graphicFrame>[\s\S]*?<\/p:graphicFrame>/g;
const TABLE_BLOCK = /<a:tbl>[\s\S]*?<\/a:tbl>/;

/**
 * 用模型重写表格内容（M6-1）。
 *
 * pptxgenjs 的 `addTable` 给每个单元格写死 `sz="1200"`（源文件的 18pt 变 12pt）、只认整表一个边框色
 * （逐边 noFill 丢失）、单元格文字只能是一条字符串（一段里混排的加粗会整格变粗）。表格骨架
 * （graphicFrame 的位置/尺寸/名称）仍由 pptxgenjs 生成，只把 `<a:tbl>` 换成 `write.ts` 的序列化结果，
 * 与手写通道共用同一份实现。
 */
export function replaceTableBody(block: string, element: TableElement): string {
  const match = TABLE_BLOCK.exec(block);
  if (!match) throw new Error('graphicFrame 缺少 a:tbl');
  return (
    block.slice(0, match.index) + tableBodyXml(element) + block.slice(match.index + match[0].length)
  );
}

/** `p:sp` needs `p:cNvSpPr` where `p:pic` has `p:cNvPicPr`; the `p:cNvPr` (id/name/descr/hlink) is kept */
function nvSpPrFromPicture(nvPicPr: string): string {
  const cNvPr =
    /<p:cNvPr\b[\s\S]*?<\/p:cNvPr>/.exec(nvPicPr)?.[0] ?? /<p:cNvPr\b[^>]*\/>/.exec(nvPicPr)?.[0];
  if (!cNvPr) throw new Error('p:pic 缺少 p:cNvPr');
  return `<p:nvSpPr>${cNvPr}<p:cNvSpPr/><p:nvPr/></p:nvSpPr>`;
}

/**
 * Rebuild a picture's paint (M3-1) from the model, keeping pptxgenjs' `a:xfrm` and blip relationship.
 *
 * `clipShape` turns the picture into a shape with a picture fill — the representation PowerPoint itself
 * uses — because a `p:pic` cannot clip to a preset geometry.
 */
export function repaintPictureBlock(block: string, element: ImageElement): string {
  const embed = /<a:blip\b[^>]*\br:embed="([^"]+)"/.exec(block)?.[1];
  if (!embed) throw new Error('p:pic 缺少 a:blip@r:embed，无法保留图片关系');
  const xfrm = /<a:xfrm\b[\s\S]*?<\/a:xfrm>/.exec(block)?.[0];
  if (!xfrm) throw new Error('p:pic 缺少 a:xfrm');

  const nvPicPr = NVPICPR.exec(block)?.[0];
  if (!nvPicPr) throw new Error('p:pic 缺少 p:nvPicPr');

  if (element.clipShape) {
    return [
      '<p:sp>',
      nvSpPrFromPicture(nvPicPr),
      // 形状的填充是 a:blipFill；p:pic 的直接子元素必须是 p:blipFill（写错 PowerPoint 会删掉这张图）
      `<p:spPr>${xfrm}<a:prstGeom prst="${element.clipShape}"><a:avLst/></a:prstGeom>${imageBlipFillXml(element, element.crop, embed)}${imageOutlinePaintXml(element)}</p:spPr>`,
      '</p:sp>',
    ].join('');
  }

  return [
    '<p:pic>',
    nvPicPr,
    imageBlipFillXml(element, element.crop, embed, 'p'),
    `<p:spPr>${xfrm}${imageFramePaintXml(element)}</p:spPr>`,
    '</p:pic>',
  ].join('');
}

/** Options of `patchSlidePaint`; picture fills need the slide's injected media relationships (M3-4) */
export interface PaintPatchOptions {
  /** mediaId → `rId` for picture fills on this slide (`planPictureFillMedia`) */
  relMap?: Map<string, string>;
}

/** `patchBackground` also needs to know whether a plain solid colour is worth writing */
interface BackgroundPatchOptions extends PaintPatchOptions {
  /**
   * Write the fill even when it is a solid colour. pptxgenjs writes a solid page background itself,
   * so slides skip it — but it never writes one on a slide master (`defineSlideMaster`'s `background`
   * is ignored in 3.12), so master parts must write even a plain colour.
   */
  includeSolid?: boolean;
}

/**
 * `p:bg` for a gradient / pattern / picture page background. pptxgenjs writes `p:bg` only for solid
 * colours on slides, so anything richer needs the element inserted right after `<p:cSld>` (or the
 * solid one it wrote replaced).
 *
 * A picture background needs the part's injected media relationship: without it `fillXml` can only
 * emit `a:noFill`, so the existing colour stays and the loss is reported instead of silently
 * turning the page white.
 */
function patchBackground(
  xml: string,
  background: SlideBackground | undefined,
  options: BackgroundPatchOptions,
  failures: PaintPatchFailure[],
): string {
  const fill = normalizeBackground(background);
  if (!fill || fill.type === 'none') return xml;
  if (fill.type === 'solid' && !options.includeSolid) return xml;
  if (fill.type === 'image' && !options.relMap?.has(fill.mediaId)) {
    failures.push({ reason: `页面背景图片缺少媒体关系（M3-4）：${fill.mediaId}` });
    return xml;
  }
  const paint = slideBackgroundPaintXml(background, options.relMap);
  if (!paint) return xml;
  const block = `<p:bg><p:bgPr>${paint}<a:effectLst/></p:bgPr></p:bg>`;

  const existing = /<p:bg>[\s\S]*?<\/p:bg>/.exec(xml);
  if (existing) {
    return xml.slice(0, existing.index) + block + xml.slice(existing.index + existing[0].length);
  }
  const container = /<p:cSld(\s[^>]*)?>/.exec(xml);
  if (!container) return xml;
  const at = container.index + container[0].length;
  return xml.slice(0, at) + block + xml.slice(at);
}

/** Patch one slide part: page background, then every marked shape / picture / text pptxgenjs would flatten */
export function patchSlidePaint(
  xml: string,
  slide: Slide,
  options: PaintPatchOptions = {},
): PaintPatchResult {
  const byId = new Map<string, SlideElement>();
  const walk = (elements: SlideElement[]): void => {
    for (const element of elements) {
      byId.set(element.id, element);
      if (element.type === 'group') walk(element.children);
    }
  };
  walk(slide.elements ?? []);

  let patched = 0;
  const failures: PaintPatchFailure[] = [];

  const markedId = (block: string): string | undefined =>
    elementIdFromMarker(/<p:cNvPr[^>]*\bname="([^"]*)"/.exec(block)?.[1]);

  const next = xml.replace(SHAPE_BLOCK, (block) => {
    const marker = markedId(block);
    if (!marker) return block;

    // 形状的叠加文本框（`syn:<id>#text`）：坐标和形状本体都由 pptxgenjs 写好，这里只换文字
    const id = markerOwnerId(marker);
    const element = byId.get(id);
    if (!element) return block;

    if (marker !== id) {
      if (element.type !== 'shape' || !element.body) return block;
      try {
        return replaceTextBody(block, element.body);
      } catch (error) {
        failures.push({
          elementId: id,
          reason: error instanceof Error ? error.message : String(error),
        });
        return block;
      }
    }

    let out = block;
    let touched = false;
    const fail = (error: unknown): void => {
      failures.push({
        elementId: id,
        reason: error instanceof Error ? error.message : String(error),
      });
    };

    if ((element.type === 'shape' || element.type === 'text') && needsPaintPatch(element)) {
      const fill = element.fill;
      if (fill?.type === 'image' && !options.relMap?.has(fill.mediaId)) {
        // 没有关系就没有 r:embed；`fillXml` 会退化成 noFill，等于静默丢图，宁可保留 pptxgenjs 原样并记账
        failures.push({ elementId: id, reason: `图片填充缺少媒体关系（M3-4）：${fill.mediaId}` });
      } else {
        try {
          out = repaintShapeBlock(out, element, options.relMap);
          touched = true;
        } catch (error) {
          fail(error);
        }
      }
    }

    // M5-4：pptxgenjs 的文本是"每个 run 一个段落"的写法，整段按模型重写。
    // 形状的文字在叠加文本框里（`syn:<id>#text`，见上面的分支），形状本体没有 p:txBody。
    if (element.type === 'text' && needsTextBodyPatch(element)) {
      const body = element.body;
      if (body) {
        try {
          out = replaceTextBody(out, body);
          touched = true;
        } catch (error) {
          fail(error);
        }
      }
    }

    // M4-3：`addText` 不写 `p:ph`，占位符会退化成普通文本框（丢布局继承与编辑提示）
    if (needsPlaceholderPatch(element) && element.placeholder) {
      try {
        out = setPlaceholderRef(out, element.placeholder);
        touched = true;
      } catch (error) {
        fail(error);
      }
    }

    // M3-3：`addText` 没有 vert 选项，竖排/旋转文本框在骨架里都是横排
    if (element.type === 'text' && needsTextVertPatch(element)) {
      const vert = element.body.vert;
      if (vert) {
        try {
          out = setBodyVert(out, vert);
          touched = true;
        } catch (error) {
          fail(error);
        }
      }
    }

    if (touched) patched += 1;
    return out;
  });

  const withPictures = next.replace(PICTURE_BLOCK, (block) => {
    const id = markedId(block);
    if (!id) return block;
    const element = byId.get(id);
    if (!element || !needsPicturePatch(element) || element.type !== 'image') return block;

    try {
      const repainted = repaintPictureBlock(block, element);
      patched += 1;
      return repainted;
    } catch (error) {
      failures.push({
        elementId: id,
        reason: error instanceof Error ? error.message : String(error),
      });
      return block;
    }
  });

  const withTables = withPictures.replace(GRAPHIC_FRAME_BLOCK, (block) => {
    const marker = markedId(block);
    if (!marker) return block;
    const id = markerOwnerId(marker);
    const element = byId.get(id);
    if (!element || element.type !== 'table') return block;
    try {
      patched += 1;
      return replaceTableBody(block, element);
    } catch (error) {
      failures.push({
        elementId: id,
        reason: error instanceof Error ? error.message : String(error),
      });
      return block;
    }
  });

  return {
    xml: patchBackground(withTables, slide.background, options, failures),
    patched,
    failures,
  };
}

/**
 * `p:bg` patch for a container part (slide master in practice).
 *
 * pptxgenjs ignores `defineSlideMaster({ background })` entirely — it writes no `p:bg` on the master,
 * whatever the fill is — so this writes every non-empty background, plain solid colours included.
 * The caller injects the media relationship first and reports whatever this could not rebuild.
 */
export function patchPartBackground(
  xml: string,
  background: SlideBackground | undefined,
  options: PaintPatchOptions = {},
): { xml: string; failures: PaintPatchFailure[] } {
  const failures: PaintPatchFailure[] = [];
  return {
    xml: patchBackground(xml, background, { ...options, includeSolid: true }, failures),
    failures,
  };
}

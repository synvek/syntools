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
import type { ShapeElement, Slide, SlideElement, TextElement } from '../model/types';
import { elementIdFromMarker } from './markers';
import { slideBackgroundPaintXml, spPrPaintXml } from './write';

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
}

/**
 * Whether pptxgenjs would flatten this element's paint. Only these are touched — every other shape
 * keeps the bytes pptxgenjs wrote, so the patch cannot change what already looked right.
 */
export function needsPaintPatch(element: SlideElement): boolean {
  if (element.type !== 'shape' && element.type !== 'text') return false;
  const fill = element.fill;
  if (fill && (fill.type === 'gradient' || fill.type === 'pattern')) return true;
  return Boolean(element.glow || element.softEdge || element.innerShadow);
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
export function repaintShapeBlock(block: string, element: ShapeElement | TextElement): string {
  const match = SHAPE_PROPERTIES.exec(block);
  if (!match) throw new Error('p:sp 缺少 p:spPr');
  const inner = match[2];
  const geometryEnd = endOfGeometry(inner);
  if (geometryEnd < 0) throw new Error('p:spPr 里找不到 a:prstGeom / a:custGeom，无法定位绘制段');

  const spPr = `<p:spPr${match[1] ?? ''}>${inner.slice(0, geometryEnd)}${spPrPaintXml(element)}</p:spPr>`;
  const start = match.index;
  return block.slice(0, start) + spPr + block.slice(start + match[0].length);
}

/**
 * `p:bg` for a gradient / pattern page background. pptxgenjs writes `p:bg` only for solid colours, so a
 * gradient needs the element inserted right after `<p:cSld>`.
 */
function patchBackground(xml: string, slide: Slide): string {
  const fill = normalizeBackground(slide.background);
  if (!fill || fill.type === 'none' || fill.type === 'solid') return xml;
  const paint = slideBackgroundPaintXml(slide.background);
  if (!paint) return xml;
  const background = `<p:bg><p:bgPr>${paint}<a:effectLst/></p:bgPr></p:bg>`;

  const existing = /<p:bg>[\s\S]*?<\/p:bg>/.exec(xml);
  if (existing) {
    return (
      xml.slice(0, existing.index) + background + xml.slice(existing.index + existing[0].length)
    );
  }
  const container = /<p:cSld(\s[^>]*)?>/.exec(xml);
  if (!container) return xml;
  const at = container.index + container[0].length;
  return xml.slice(0, at) + background + xml.slice(at);
}

/** Patch one slide part: page background, then every marked shape pptxgenjs would flatten */
export function patchSlidePaint(xml: string, slide: Slide): PaintPatchResult {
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

  const next = xml.replace(SHAPE_BLOCK, (block) => {
    const marker = /<p:cNvPr[^>]*\bname="([^"]*)"/.exec(block)?.[1];
    const id = elementIdFromMarker(marker);
    if (!id) return block;

    const element = byId.get(id);
    if (!element || !needsPaintPatch(element)) return block;
    if (element.type !== 'shape' && element.type !== 'text') return block;
    if (element.fill?.type === 'image') {
      // A picture fill needs a blip relationship on the slide part (M3-4); leave pptxgenjs' output
      failures.push({ elementId: id, reason: '图片填充需要 media 关系（M3-4）' });
      return block;
    }

    try {
      const repainted = repaintShapeBlock(block, element);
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

  return { xml: patchBackground(next, slide), patched, failures };
}

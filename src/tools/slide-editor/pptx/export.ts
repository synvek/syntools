import JSZip from 'jszip';
import type { ToolResult } from '@/core/types';
import { normalizeBackground } from '../core';
import { createLayout, createMaster } from '../model/factory';
import { hasSections as documentHasSections } from '../model/sections';
import { extensionForMime, mediaKind } from '../model/media';
import type { SlideDoc, SlideElement } from '../model/types';
import {
  appXml,
  contentTypes,
  coreXml,
  notesSlideRels,
  notesSlideXml,
  presentationRels,
  presentationXml,
  rootRels,
  slideLayoutRels,
  slideLayoutXml,
  slideMasterRels,
  slideMasterXml,
  themeXml,
} from './templates';
import {
  MEDIA_POSTER_FALLBACK_ID,
  type ElementLink,
  elementXml,
  resetShapeIds,
  setElementLinks,
  slideRelsXml,
  slideXml,
} from './write';
import { actionOf } from '../model/action';
import { attachCommentsToPackage } from './comments';

/**
 * PPTX export dispatcher: SlideDoc → an OPC package that PowerPoint / WPS / LibreOffice can open.
 *
 * Two channels:
 * - `pptxgen` (default): goes through pptxgenjs for natively editable charts, masters, table merges and
 *   run-level spacing/baseline/highlight/hyperlinks; pptxgenjs is imported dynamically, costing nothing up front.
 * - `legacy` (compatibility / fallback): uses the hand-written DrawingML writer, behaving exactly like v1.
 *
 * If the default channel fails, it falls back to legacy automatically, so "export" never becomes completely
 * unusable just because the new engine hit unexpected data.
 */

export type SlideExportErrorCode = 'EMPTY' | 'EXPORT_FAILED';

/** Export channel */
export type PptxExportChannel = 'pptxgen' | 'legacy';

/** Export options: compatibility mode forces the hand-written channel */
export interface PptxExportOptions {
  channel?: PptxExportChannel;
}

interface MediaEntry {
  mediaId: string;
  fileName: string;
  bytes: Uint8Array;
  /** 写入 slide rels 的关系类型：图片、视频、音频各有自己的 Type */
  type: 'image' | 'video' | 'audio';
}

/**
 * 1×1 透明 PNG：没有封面的视频也要有 `a:blip`，否则 `p:pic` 不合法。
 * 约 70 字节，每份含无封面视频的文档只多一个部件。
 */
const FALLBACK_POSTER_BYTES = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  ),
  (char) => char.charCodeAt(0),
);

/**
 * Media ids an element tree references: `p:pic` images *and* picture fills (P2-S4.2).
 *
 * Both end up as `<a:blip r:embed>` in the package, so a fill missing from this set would export a
 * shape whose picture fill silently turns into noFill.
 */
function referencedMediaIds(elements: SlideElement[], into = new Set<string>()): Set<string> {
  for (const element of elements) {
    if (element.type === 'image') into.add(element.mediaId);
    if (element.type === 'video' || element.type === 'audio') {
      into.add(element.mediaId);
      // 视频的封面（缺省用兜底透明 PNG）也要进包，p:pic 的 blipFill 不能为空
      if (element.type === 'video') into.add(element.posterMediaId ?? MEDIA_POSTER_FALLBACK_ID);
    }
    if (element.type === 'group') referencedMediaIds(element.children, into);
    if ((element.type === 'shape' || element.type === 'text') && element.fill?.type === 'image') {
      into.add(element.fill.mediaId);
    }
  }
  return into;
}

/** Collect the media actually referenced by the document (de-duplicated by mediaId) */
function collectMedia(doc: SlideDoc): MediaEntry[] {
  const used = new Set<string>();
  for (const slide of doc.slides) referencedMediaIds(slide.elements, used);
  const entries: MediaEntry[] = [];
  let index = 1;
  for (const [mediaId, asset] of Object.entries(doc.media)) {
    if (!used.has(mediaId)) continue;
    if (!asset.bytes) continue;
    const kind = mediaKind(asset);
    const ext = extensionForMime(asset.mime);
    entries.push({
      mediaId,
      // 图片沿用 imageN 的既有命名（外部脚本和测试都按它找文件）；音视频用 mediaN 更好辨认
      fileName: `${kind === 'image' ? 'image' : 'media'}${index}.${ext}`,
      bytes: asset.bytes,
      type: kind,
    });
    index += 1;
  }
  // 兜底封面不在 doc.media 里：只有真的被无封面视频引用时才追加
  if (used.has(MEDIA_POSTER_FALLBACK_ID)) {
    entries.push({
      mediaId: MEDIA_POSTER_FALLBACK_ID,
      fileName: `image${index}.png`,
      bytes: FALLBACK_POSTER_BYTES,
      type: 'image',
    });
  }
  return entries;
}

/** 导航类动作 → `ppaction://hlinkshowjump?jump=…`（PowerPoint 的固定取值） */
const NAV_JUMP: Record<'first' | 'last' | 'next' | 'prev', string> = {
  first: 'firstslide',
  last: 'lastslide',
  next: 'nextslide',
  prev: 'previousslide',
};

/**
 * M2-6：把元素的单击动作翻译成 `cNvPr/a:hlinkClick` 与 slide 关系。
 *
 * - `url` → 外部 hyperlink 关系；
 * - `slide` → 内部 slide 关系 + `ppaction://hlinksldjump`（PowerPoint 真的会跳）；
 * - 导航 → 只有 action，没有关系；
 * - `playMedia` → 不写：没有 `p:timing` 时 PowerPoint 点了不会有任何反应，写出来只是一个死动作。
 */
function planActionLinks(
  elements: SlideElement[],
  slides: SlideDoc['slides'],
  firstRId: number,
): {
  links: Map<string, ElementLink>;
  rels: { rId: string; target: string; slide?: boolean }[];
  playMedia: number;
} {
  const links = new Map<string, ElementLink>();
  const rels: { rId: string; target: string; slide?: boolean }[] = [];
  let next = firstRId;
  let playMedia = 0;

  const walk = (list: SlideElement[]) => {
    for (const element of list) {
      const action = actionOf(element);
      if (action) {
        if (action.type === 'url' && action.url.trim()) {
          const rId = `rId${next++}`;
          links.set(element.id, { rId });
          rels.push({ rId, target: action.url.trim() });
        } else if (action.type === 'slide') {
          const target = slides.findIndex((slide) => slide.id === action.slideId);
          if (target >= 0) {
            const rId = `rId${next++}`;
            links.set(element.id, { rId, action: 'ppaction://hlinksldjump' });
            rels.push({ rId, target: `slide${target + 1}.xml`, slide: true });
          }
        } else if (action.type === 'playMedia') {
          playMedia += 1;
        } else if (action.type !== 'url') {
          links.set(element.id, {
            action: `ppaction://hlinkshowjump?jump=${NAV_JUMP[action.type]}`,
          });
        }
      }
      if (element.type === 'group') walk(element.children);
    }
  };

  walk(elements);
  return { links, rels, playMedia };
}

/** mediaId used by each slide → rId (from rId2; rId1 is always the layout) */
function relMapFor(
  slideElements: SlideDoc['slides'][number]['elements'],
  mediaEntries: MediaEntry[],
): Map<string, string> {
  const map = new Map<string, string>();
  mediaEntries.forEach((entry, index) => map.set(entry.mediaId, `rId${index + 2}`));
  const referenced = referencedMediaIds(slideElements);
  const result = new Map<string, string>();
  for (const [mediaId, rId] of map) {
    if (referenced.has(mediaId)) result.set(mediaId, rId);
  }
  return result;
}

/**
 * pptxgenjs writes no `p:transition` / `p:timing` at all, so any document with a transition or an
 * entrance animation has to go through the hand-written channel (P2-5.4). This is a hard routing
 * rule, not a fallback: the alternative would be losing the motion silently.
 */
export function hasSlideMotion(doc: SlideDoc): boolean {
  return doc.slides.some(
    (slide) =>
      Boolean(slide.transition && slide.transition.type !== 'none') ||
      (slide.animations?.length ?? 0) > 0,
  );
}

/**
 * `true` when the deck has sections: `p14:sectionLst` only exists in the hand-written channel, because
 * pptxgenjs cannot write extension lists. Same hard routing rule as motion — no silent loss.
 */
export function hasSections(doc: SlideDoc): boolean {
  return documentHasSections(doc.sections);
}

/**
 * 动画或节**单独**把文档推去手写通道时，会连带降级的元素数量（原生图表 / 公式在手写通道里只是占位框）。
 * 只统计"本来会走 pptxgen"的文档 —— 已经因为 avLst/custGeom 走手写通道的文档不用重复提示。
 */
export function legacyChannelDegradations(doc: SlideDoc): number {
  if ((!hasSlideMotion(doc) && !hasSections(doc)) || requiresLegacy(doc)) return 0;
  let count = 0;
  const walk = (elements: SlideElement[]): void => {
    for (const element of elements) {
      if (element.type === 'chart' || element.type === 'formula') count += 1;
      else if (element.type === 'group') walk(element.children);
    }
  };
  for (const slide of doc.slides) walk(slide.elements);
  return count;
}

/**
 * pptxgenjs does not expose shape adjustment values (`a:avLst`) or connector bindings
 * (`a:stCxn`/`a:endCxn`), so documents that use them must go through the hand-written channel.
 */
function requiresLegacy(doc: SlideDoc): boolean {
  /**
   * P2-S4: pptxgenjs has no pattern fill — it would degrade to the foreground colour without a
   * trace. Table cells only carry a solid colour string, so they cannot hit this path.
   */
  const hasUnsupportedFill = (element: SlideElement): boolean => {
    if (element.type !== 'shape' && element.type !== 'text') return false;
    // Pattern degrades to the foreground colour; a picture fill has no API at all and needs a blip
    // relationship only the hand-written writer allocates.
    return element.fill?.type === 'pattern' || element.fill?.type === 'image';
  };
  const walk = (elements: SlideElement[]): boolean =>
    elements.some((element) => {
      // pptxgenjs 没有媒体 API（只有 addImage）：走它等于把视频静默丢掉，必须强制手写通道
      if (element.type === 'video' || element.type === 'audio') return true;
      // M2-6：pptxgenjs 的外链 API 只认 URL；跳转页 / 导航 / 播放媒体它一律不认识，会静默变成没动作
      const action = actionOf(element);
      if (action && action.type !== 'url') return true;
      // pptxgenjs has no glow/effect API beyond a single shadow; a glow would silently disappear
      if (element.glow) return true;
      // pptxgenjs cannot express a soft edge either: same silent-loss trap as glow
      if (element.softEdge) return true;
      // ...and it has no inner shadow concept at all (its single `shadow` is always an outer one)
      if (element.innerShadow) return true;
      if (hasUnsupportedFill(element)) return true;
      if (element.type === 'shape') {
        // pptxgenjs has no path API, so custom geometry must go through the legacy writer
        if (element.geom.custGeom && element.geom.custGeom.length > 0) return true;
        return element.geom.adj !== undefined && Object.keys(element.geom.adj).length > 0;
      }
      if (element.type === 'line') {
        return Boolean(element.startCxn?.shapeId || element.endCxn?.shapeId);
      }
      if (element.type === 'group') return walk(element.children);
      return false;
    });
  // pptxgenjs has no API for `p:sld@show`, so a hidden slide would come back visible
  if (doc.slides.some((slide) => slide.hidden)) return true;
  return [...doc.slides, ...doc.masters, ...doc.layouts].some(
    (container) =>
      walk(container.elements) || normalizeBackground(container.background)?.type === 'pattern',
  );
}

/**
 * Export entry point.
 *
 * `channel` defaults to `pptxgen`; when that channel returns EXPORT_FAILED it falls back to legacy automatically.
 * Both channels share the `EMPTY` check: an empty document has nothing to export either way.
 */
/**
 * Comments are written after the channel finishes: neither pptxgenjs nor the hand-written writer knows
 * about `p:cmLst`, and doing it once here keeps both channels consistent (M0-6).
 */
async function withComments(
  result: ToolResult<Uint8Array>,
  doc: SlideDoc,
): Promise<ToolResult<Uint8Array>> {
  if (!result.ok) return result;
  return { ok: true, value: await attachCommentsToPackage(result.value, doc) };
}

export async function exportPptx(
  doc: SlideDoc,
  options: PptxExportOptions = {},
): Promise<ToolResult<Uint8Array>> {
  if (!doc.slides || doc.slides.length === 0) return { ok: false, error: 'EMPTY' };

  if (
    options.channel !== 'legacy' &&
    !hasSlideMotion(doc) &&
    !hasSections(doc) &&
    !requiresLegacy(doc)
  ) {
    const { exportPptxPptxGen } = await import('./exportPptxgen');
    const result = await exportPptxPptxGen(doc);
    if (result.ok) return withComments(result, doc);
    // An empty document needs no fallback (legacy returns EMPTY too); other failures fall back
    if (result.error !== 'EMPTY') return withComments(await exportPptxLegacy(doc), doc);
    return result;
  }
  return withComments(await exportPptxLegacy(doc), doc);
}

/** Hand-written channel: explicit DrawingML (compatibility mode) */
export async function exportPptxLegacy(doc: SlideDoc): Promise<ToolResult<Uint8Array>> {
  if (doc.slides.length === 0) return { ok: false, error: 'EMPTY' };
  const zip = new JSZip();
  const mediaEntries = collectMedia(doc);

  // Master/layout content used to be dropped entirely (an empty master + blank layout were written), so importing
  // and re-exporting lost the logo, slide numbers and other shared elements. Each part is now written from real content.
  const masters = doc.masters.length > 0 ? doc.masters : [createMaster()];
  const layouts = doc.layouts.length > 0 ? doc.layouts : [createLayout()];
  const masterIndexById = new Map(masters.map((master, index) => [master.id, index]));
  // A layout whose master can't be found attaches to the first master, avoiding a dangling rel
  const layoutMasterIndex = layouts.map((layout) => masterIndexById.get(layout.masterId) ?? 0);

  // Master/layout elements may reference images; use an empty relMap: media ships with slides only, master images aren't inlined yet
  const emptyRelMap = new Map<string, string>();
  const masterShapes = (index: number) =>
    (masters[index]?.elements ?? [])
      .filter((element) => element.visible !== false)
      .map((element) => elementXml(element, emptyRelMap))
      .join('');

  zip.file('_rels/.rels', rootRels());
  zip.file('docProps/core.xml', coreXml(doc.name || 'presentation'));
  zip.file('docProps/app.xml', appXml(doc.slides.length, doc.name || 'presentation'));
  zip.file('ppt/presentation.xml', presentationXml(doc.slides.length, doc, masters.length));
  zip.file('ppt/_rels/presentation.xml.rels', presentationRels(doc.slides.length, masters.length));
  zip.file('ppt/theme/theme1.xml', themeXml(doc.theme));

  masters.forEach((_master, index) => {
    zip.file(
      `ppt/slideMasters/slideMaster${index + 1}.xml`,
      slideMasterXml(layouts.length, masterShapes(index)),
    );
    zip.file(
      `ppt/slideMasters/_rels/slideMaster${index + 1}.xml.rels`,
      slideMasterRels(layouts.length),
    );
  });
  layouts.forEach((layout, index) => {
    const shapes = (layout.elements ?? [])
      .filter((element) => element.visible !== false)
      .map((element) => elementXml(element, emptyRelMap))
      .join('');
    zip.file(
      `ppt/slideLayouts/slideLayout${index + 1}.xml`,
      slideLayoutXml(layout.name || doc.name || 'Title Slide', 'blank', shapes),
    );
    zip.file(
      `ppt/slideLayouts/_rels/slideLayout${index + 1}.xml.rels`,
      slideLayoutRels(layoutMasterIndex[index]),
    );
  });

  for (const entry of mediaEntries) {
    zip.file(`ppt/media/${entry.fileName}`, entry.bytes);
  }

  const layoutIndexById = new Map(layouts.map((layout, index) => [layout.id, index]));
  // Slides with notes need extra notesSlide parts, mirrored into [Content_Types].xml
  const notesSlides = doc.slides
    .map((slide, index) => ({ slide, number: index + 1 }))
    .filter((entry) => Boolean(entry.slide.notes?.trim()));
  const notesNumbers = notesSlides.map((entry) => entry.number);
  // [Content_Types].xml needs the notes count, so compute it before writing
  zip.file('[Content_Types].xml', contentTypes(doc, layouts.length, masters.length, notesNumbers));

  resetShapeIds();
  doc.slides.forEach((slide, index) => {
    // Hidden elements are not exported, matching canvas rendering
    const elements = slide.elements.filter((element) => element.visible !== false);
    const relMap = relMapFor(elements, mediaEntries);
    const rels = mediaEntries
      .filter((entry) => relMap.has(entry.mediaId))
      .map((entry) => ({
        rId: relMap.get(entry.mediaId) as string,
        target: entry.fileName,
        type: entry.type,
      }));
    // M2-6：动作关系排在媒体之后，notes 再排在动作之后，三段 rId 不能重叠
    const actionLinks = planActionLinks(elements, doc.slides, rels.length + 2);
    const notes = slide.notes?.trim()
      ? {
          rId: `rId${rels.length + actionLinks.rels.length + 2}`,
          target: `notesSlide${index + 1}.xml`,
        }
      : null;
    setElementLinks(actionLinks.links);
    zip.file(
      `ppt/slides/slide${index + 1}.xml`,
      slideXml(
        elements,
        relMap,
        slide.background,
        {
          transition: slide.transition,
          animations: slide.animations,
        },
        slide.hidden,
      ),
    );
    zip.file(
      `ppt/slides/_rels/slide${index + 1}.xml.rels`,
      slideRelsXml(rels, layoutIndexById.get(slide.layoutId ?? '') ?? 0, notes, actionLinks.rels),
    );
  });
  // 动作关系是"当前页"的临时状态，导出结束必须清掉，避免影响后续单元素写入
  setElementLinks(undefined);

  for (const entry of notesSlides) {
    zip.file(
      `ppt/notesSlides/notesSlide${entry.number}.xml`,
      notesSlideXml(entry.slide.notes ?? ''),
    );
    zip.file(
      `ppt/notesSlides/_rels/notesSlide${entry.number}.xml.rels`,
      notesSlideRels(entry.number),
    );
  }

  const buffer = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });
  return { ok: true, value: new Uint8Array(buffer) };
}

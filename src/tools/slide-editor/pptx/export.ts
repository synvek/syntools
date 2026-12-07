import JSZip from 'jszip';
import type { ToolResult } from '@/core/types';
import { normalizeBackground } from '../core';
import { createLayout, createMaster } from '../model/factory';
import { extensionForMime, mediaKind } from '../model/media';
import { resolveExportChannel } from './capabilities';
import type { PptxExportDiagnostics } from './paintPatch';
import type { ChartElement, SlideBackground, SlideDoc, SlideElement } from '../model/types';
import {
  appXml,
  chartRelsXml,
  contentTypes,
  coreXml,
  notesMasterRels,
  notesMasterXml,
  notesSlideRels,
  notesSlideXml,
  presPropsXml,
  presentationRels,
  presentationXml,
  rootRels,
  slideLayoutRels,
  slideLayoutXml,
  slideMasterRels,
  slideMasterXml,
  slideLayoutIdBase,
  tableStylesXml,
  themeXml,
  viewPropsXml,
} from './templates';
import {
  MEDIA_POSTER_FALLBACK_ID,
  type ElementLink,
  chartRelKey,
  elementXml,
  resetShapeIds,
  setElementLinks,
  setRunHyperlinks,
  slideBackgroundPaintXml,
  slideRelsXml,
  slideXml,
} from './write';
import { actionOf } from '../model/action';
import { attachCommentsToPackage } from './comments';
import { collectIconElements, collectIconMedia, iconElementKey } from './iconRaster';
import type { ChartPart, ChartPartSource } from './chartParts';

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

/** Bytes plus what the channel could not paint faithfully (currently: skipped paint patches) */
export interface PptxExportResult {
  bytes: Uint8Array;
  /** Channel that actually produced these bytes (a pptxgen failure falls back to legacy) */
  channel: PptxExportChannel;
  diagnostics: PptxExportDiagnostics;
}

export type { PptxExportDiagnostics } from './paintPatch';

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

/** Every chart element (groups included) in document order */
function collectChartElements(elements: SlideElement[], into: ChartElement[] = []): ChartElement[] {
  for (const element of elements) {
    if (element.type === 'chart') into.push(element);
    else if (element.type === 'group') collectChartElements(element.children, into);
  }
  return into;
}

/**
 * Charts that can become a native part: visible and carrying at least one series.
 *
 * A chart with no series has nothing to plot — pptxgenjs would emit no part, and the caller would
 * lose the 1:1 part/relationship mapping, so it is left to the gray fallback deliberately.
 */
function collectChartSources(doc: SlideDoc): ChartPartSource[] {
  const sources: ChartPartSource[] = [];
  for (const slide of doc.slides) {
    for (const element of collectChartElements(slide.elements)) {
      if (element.visible === false || element.series.length === 0) continue;
      sources.push({ id: element.id, element });
    }
  }
  return sources;
}

/**
 * Generate `ppt/charts/*` parts through the pptxgen channel's chart writer (`chartParts.ts`).
 *
 * Never throws: on any failure the charts keep the gray fallback box and their ids land in `fallbacks`
 * so the export report can say what was lost.
 */
async function buildChartPartsSafely(
  sources: readonly ChartPartSource[],
  fallbacks: string[],
): Promise<ChartPart[]> {
  if (sources.length === 0) return [];
  let parts: ChartPart[] = [];
  try {
    const { buildChartParts } = await import('./chartParts');
    parts = await buildChartParts(sources);
  } catch {
    parts = [];
  }
  if (parts.length === sources.length) return parts;
  // Partial output would desync rIds from elements; drop it and report every chart instead
  for (const source of sources) fallbacks.push(source.id);
  return [];
}

/**
 * Media ids a page background references. A picture background is a `p:bgPr/a:blipFill` on the slide
 * part, so it needs the same media + relationship treatment as a picture fill — without it the
 * background exported as `a:noFill`, i.e. a blank page.
 */
function backgroundMediaId(
  background: SlideBackground | undefined,
  into: Set<string>,
): Set<string> {
  const fill = normalizeBackground(background);
  if (fill?.type === 'image') into.add(fill.mediaId);
  return into;
}

/** Collect the media actually referenced by the document (de-duplicated by mediaId) */
function collectMedia(doc: SlideDoc): MediaEntry[] {
  const used = new Set<string>();
  for (const slide of doc.slides) {
    referencedMediaIds(slide.elements, used);
    backgroundMediaId(slide.background, used);
  }
  // Master/layout backgrounds become `p:bg` on their own parts, so their media must be packaged too.
  // Their *elements* stay out: those parts are still written with an empty relMap (no element media
  // rels yet), so packaging their pictures would only add unreferenced files.
  for (const container of [...doc.masters, ...doc.layouts]) {
    backgroundMediaId(container.background, used);
  }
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

/**
 * Image relationships for one layout/master part background.
 *
 * Media files live once in `ppt/media/*`, but a `r:embed` is always part-level: the slide-layout and
 * slide-master parts need their own relationship entries, or their `p:bg` picture fill degrades to
 * `a:noFill` exactly like the slide-level one used to.
 */
function backgroundRels(
  background: SlideBackground | undefined,
  mediaEntries: MediaEntry[],
  firstRId: number,
): { relMap: Map<string, string>; rels: { rId: string; target: string }[] } {
  const relMap = new Map<string, string>();
  const rels: { rId: string; target: string }[] = [];
  const used = backgroundMediaId(background, new Set<string>());
  if (used.size === 0) return { relMap, rels };
  for (const entry of mediaEntries) {
    if (!used.has(entry.mediaId) || entry.type !== 'image') continue;
    const rId = `rId${firstRId + rels.length}`;
    relMap.set(entry.mediaId, rId);
    rels.push({ rId, target: entry.fileName });
  }
  return { relMap, rels };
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

/**
 * M4-1：run 级超链接 → 外部关系（同一页相同 URL 只开一条；`RunStyle.hyperlink` 是字符串，
 * 内部跳转走元素级 `action`，不在这里）。
 */
function planRunHyperlinks(
  elements: SlideElement[],
  firstRId: number,
): { links: Map<string, string>; rels: { rId: string; target: string }[] } {
  const links = new Map<string, string>();
  const rels: { rId: string; target: string }[] = [];
  let next = firstRId;

  const walk = (list: SlideElement[]): void => {
    for (const element of list) {
      if (element.type === 'group') {
        walk(element.children);
        continue;
      }
      if (element.type !== 'text') continue;
      for (const paragraph of element.body?.paragraphs ?? []) {
        for (const run of paragraph.runs ?? []) {
          const url = run.style?.hyperlink?.trim();
          if (!url || links.has(url)) continue;
          const rId = `rId${next++}`;
          links.set(url, rId);
          rels.push({ rId, target: url });
        }
      }
    }
  };

  walk(elements);
  return { links, rels };
}

/**
 * Media relationships of one slide: `rId2`… in the order the media appear in `mediaEntries`.
 *
 * The ids must stay **compact** (one per referenced media) because icons, action links, run hyperlinks and
 * the notesSlide all continue numbering from `rels.length + 2`. Numbering by the global media index left
 * holes as soon as a slide referenced a later media only, and the next segment then reused a live id —
 * a video slide with notes ended up with two `rId4`s, which PowerPoint reports as a damaged file.
 */
function slideMediaRels(
  slideElements: SlideDoc['slides'][number]['elements'],
  mediaEntries: MediaEntry[],
  background?: SlideBackground,
): {
  relMap: Map<string, string>;
  rels: { rId: string; target: string; type?: 'image' | 'video' | 'audio' | 'chart' }[];
} {
  const referenced = backgroundMediaId(background, referencedMediaIds(slideElements));
  const relMap = new Map<string, string>();
  const rels: { rId: string; target: string; type?: 'image' | 'video' | 'audio' | 'chart' }[] = [];
  for (const entry of mediaEntries) {
    if (!referenced.has(entry.mediaId)) continue;
    const rId = `rId${rels.length + 2}`;
    relMap.set(entry.mediaId, rId);
    rels.push({ rId, target: entry.fileName, type: entry.type });
  }
  return { relMap, rels };
}

/**
 * Routing lives in `capabilities.ts` (feature × channel matrix), which is also what the export
 * report reads — so "which channel" and "what does it lose" can never drift apart.
 */
export { analyzeExport, hasSections, hasSlideMotion, resolveExportChannel } from './capabilities';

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

/**
 * Export with the channel's diagnostics attached.
 *
 * A patch that could not rebuild a shape must not fail the export (the pptxgenjs bytes are kept), but
 * it must reach the report — otherwise "gradient flattened to a solid" is silent again (M2-3). Callers
 * that only need bytes use `exportPptx`.
 */
export async function exportPptxWithDiagnostics(
  doc: SlideDoc,
  options: PptxExportOptions = {},
): Promise<ToolResult<PptxExportResult>> {
  if (!doc.slides || doc.slides.length === 0) return { ok: false, error: 'EMPTY' };

  // 手写通道不跑补漆，诊断只有"图表部件生成失败"这一项
  const legacy = async (): Promise<ToolResult<PptxExportResult>> => {
    const chartFallbacks: string[] = [];
    const result = await withComments(await exportPptxLegacy(doc, { chartFallbacks }), doc);
    return result.ok
      ? {
          ok: true,
          value: {
            bytes: result.value,
            channel: 'legacy',
            diagnostics: { paintPatchFailures: [], chartFallbacks },
          },
        }
      : result;
  };

  if (resolveExportChannel(doc, options) === 'pptxgen') {
    const { exportPptxPptxGen } = await import('./exportPptxgen');
    const diagnostics: PptxExportDiagnostics = { paintPatchFailures: [], chartFallbacks: [] };
    const result = await exportPptxPptxGen(doc, diagnostics);
    if (result.ok) {
      const commented = await withComments(result, doc);
      return commented.ok
        ? { ok: true, value: { bytes: commented.value, channel: 'pptxgen', diagnostics } }
        : commented;
    }
    // An empty document needs no fallback (legacy returns EMPTY too); other failures fall back
    if (result.error !== 'EMPTY') return legacy();
    return result;
  }

  return legacy();
}

export async function exportPptx(
  doc: SlideDoc,
  options: PptxExportOptions = {},
): Promise<ToolResult<Uint8Array>> {
  const result = await exportPptxWithDiagnostics(doc, options);
  return result.ok ? { ok: true, value: result.value.bytes } : result;
}

/** Hand-written channel: explicit DrawingML (compatibility mode) */
export async function exportPptxLegacy(
  doc: SlideDoc,
  diagnostics?: { chartFallbacks: string[] },
): Promise<ToolResult<Uint8Array>> {
  if (doc.slides.length === 0) return { ok: false, error: 'EMPTY' };
  const zip = new JSZip();
  const mediaEntries = collectMedia(doc);
  // M4-2：图标在浏览器里栅格化成 PNG 后与图片一样入包；无 canvas 时返回空表，写出侧退化为占位框
  const iconEntries = await collectIconMedia(doc, mediaEntries.length + 1);
  // 原生图表：手写通道没有图表 XML 生成器，图表部件由 pptxgenjs 生成后并入（chartParts.ts）。
  // 生成失败不阻断导出：这些图表退回灰色占位框，并记入诊断，由导出报告说明。
  const chartSources = collectChartSources(doc);
  const chartParts = await buildChartPartsSafely(chartSources, diagnostics?.chartFallbacks ?? []);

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

  // Slides with notes need extra notesSlide parts (+ one notes master), mirrored into [Content_Types].xml
  const notesSlides = doc.slides
    .map((slide, index) => ({ slide, number: index + 1 }))
    .filter((entry) => Boolean(entry.slide.notes?.trim()));
  const notesNumbers = notesSlides.map((entry) => entry.number);
  const hasNotesMaster = notesSlides.length > 0;

  zip.file('_rels/.rels', rootRels());
  zip.file('docProps/core.xml', coreXml(doc.name || 'presentation'));
  zip.file('docProps/app.xml', appXml(doc.slides.length, doc.name || 'presentation'));
  zip.file(
    'ppt/presentation.xml',
    presentationXml(doc.slides.length, doc, masters.length, hasNotesMaster),
  );
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    presentationRels(doc.slides.length, masters.length, hasNotesMaster),
  );
  zip.file('ppt/presProps.xml', presPropsXml());
  zip.file('ppt/viewProps.xml', viewPropsXml());
  zip.file('ppt/tableStyles.xml', tableStylesXml());
  // 一母版一主题：多个母版共用 theme1.xml 时，PowerPoint 存盘会把它们复制成 theme1/theme2… 造成差异
  masters.forEach((_, index) => {
    zip.file(`ppt/theme/theme${index + 1}.xml`, themeXml(doc.theme));
  });
  // 备注母版同样要独占一份主题，否则 PowerPoint 一样会拆包重写
  if (hasNotesMaster) {
    const notesThemeIndex = masters.length + 1;
    zip.file(`ppt/theme/theme${notesThemeIndex}.xml`, themeXml(doc.theme));
    zip.file('ppt/notesMasters/notesMaster1.xml', notesMasterXml());
    zip.file('ppt/notesMasters/_rels/notesMaster1.xml.rels', notesMasterRels(notesThemeIndex));
  }

  // 每套母版只认领自己名下的版式；`p:sldLayoutId/@id` 还要全篇唯一，所以起点随已写版式数递增
  const layoutsOfMaster = masters.map(() => [] as number[]);
  layoutMasterIndex.forEach((masterIndex, layoutIndex) => {
    layoutsOfMaster[masterIndex].push(layoutIndex);
  });
  let layoutIdBase = slideLayoutIdBase(masters.length);
  masters.forEach((master, index) => {
    const owned = layoutsOfMaster[index];
    // M4-1：母版上的 run 超链接也要有关系，否则按能力账本"支持"却写不出去
    const runLinks = planRunHyperlinks(master.elements ?? [], owned.length + 2);
    // rId 顺序：版式 1..N → 主题 N+1 → 超链接 → 背景图片，彼此不能重叠
    const background = backgroundRels(
      master.background,
      mediaEntries,
      owned.length + 2 + runLinks.rels.length,
    );
    setRunHyperlinks(runLinks.links);
    zip.file(
      `ppt/slideMasters/slideMaster${index + 1}.xml`,
      slideMasterXml(
        owned.length,
        masterShapes(index),
        layoutIdBase,
        slideBackgroundPaintXml(master.background, background.relMap),
      ),
    );
    layoutIdBase += owned.length;
    setRunHyperlinks(undefined);
    zip.file(
      `ppt/slideMasters/_rels/slideMaster${index + 1}.xml.rels`,
      slideMasterRels(
        owned.map((layoutIndex) => `slideLayout${layoutIndex + 1}.xml`),
        runLinks.rels,
        index + 1,
        background.rels,
      ),
    );
  });
  layouts.forEach((layout, index) => {
    const runLinks = planRunHyperlinks(layout.elements ?? [], 2);
    // rId 顺序：母版 rId1 → 超链接 → 背景图片
    const background = backgroundRels(layout.background, mediaEntries, 2 + runLinks.rels.length);
    setRunHyperlinks(runLinks.links);
    const shapes = (layout.elements ?? [])
      .filter((element) => element.visible !== false)
      .map((element) => elementXml(element, emptyRelMap))
      .join('');
    setRunHyperlinks(undefined);
    zip.file(
      `ppt/slideLayouts/slideLayout${index + 1}.xml`,
      slideLayoutXml(
        layout.name || doc.name || 'Title Slide',
        'blank',
        shapes,
        slideBackgroundPaintXml(layout.background, background.relMap),
      ),
    );
    zip.file(
      `ppt/slideLayouts/_rels/slideLayout${index + 1}.xml.rels`,
      slideLayoutRels(layoutMasterIndex[index], runLinks.rels, background.rels),
    );
  });

  for (const entry of mediaEntries) {
    zip.file(`ppt/media/${entry.fileName}`, entry.bytes);
  }
  for (const entry of iconEntries.values()) {
    zip.file(`ppt/media/${entry.fileName}`, entry.bytes);
  }
  // 图表部件：chartN.xml 恒用 rId1 指向同号工作簿，所以图号与工作簿号必须一致（chartRelsXml 负责对齐）
  const chartPartIndex = new Map<string, number>();
  chartParts.forEach((part, index) => {
    const number = index + 1;
    chartPartIndex.set(part.id, number);
    zip.file(`ppt/charts/chart${number}.xml`, part.xml);
    zip.file(`ppt/charts/_rels/chart${number}.xml.rels`, chartRelsXml(number));
    zip.file(`ppt/embeddings/Microsoft_Excel_Worksheet${number}.xlsx`, part.workbook);
  });

  const layoutIndexById = new Map(layouts.map((layout, index) => [layout.id, index]));
  // 只声明包里真正写出的媒体扩展名：PowerPoint 另存会把没用到的 Default 全裁掉
  const mediaExtensions = [
    ...mediaEntries.map((entry) => entry.fileName),
    ...[...iconEntries.values()].map((entry) => entry.fileName),
  ].map((fileName) => fileName.split('.').pop() ?? '');
  // 图表的内嵌工作簿是 `ppt/embeddings/*.xlsx`，缺 Default 时 PowerPoint 报"内容有问题"
  if (chartParts.length > 0) mediaExtensions.push('xlsx');
  zip.file(
    '[Content_Types].xml',
    contentTypes(doc, layouts.length, masters.length, notesNumbers, {
      notesMaster: hasNotesMaster,
      presProps: true,
      viewProps: true,
      tableStyles: true,
      mediaExtensions,
      chartCount: chartParts.length,
    }),
  );

  resetShapeIds();
  doc.slides.forEach((slide, index) => {
    // Hidden elements are not exported, matching canvas rendering
    const elements = slide.elements.filter((element) => element.visible !== false);
    const { relMap, rels } = slideMediaRels(elements, mediaEntries, slide.background);
    // M4-2：本页用到的图标也占图片关系（排在真实媒体之后）；同一页相同的图标共用一条关系与一份媒体
    for (const icon of collectIconElements(elements)) {
      const entry = iconEntries.get(iconElementKey(icon));
      if (!entry || relMap.has(entry.mediaId)) continue;
      const rId = `rId${2 + rels.length}`;
      relMap.set(entry.mediaId, rId);
      rels.push({ rId, target: entry.fileName, type: 'image' });
    }
    // M2-6：动作关系排在媒体之后；M4-1：run 超链接再排在动作之后；notes 最后，四段 rId 不能重叠
    const actionLinks = planActionLinks(elements, doc.slides, rels.length + 2);
    const runLinks = planRunHyperlinks(elements, rels.length + actionLinks.rels.length + 2);
    const notes = slide.notes?.trim()
      ? {
          rId: `rId${rels.length + actionLinks.rels.length + runLinks.rels.length + 2}`,
          target: `notesSlide${index + 1}.xml`,
        }
      : null;
    // 图表关系排在 notes 之后：每张图表一条 `chart` Type，指向 `../charts/chartN.xml`
    let nextRelId =
      rels.length + actionLinks.rels.length + runLinks.rels.length + 2 + (notes ? 1 : 0);
    for (const chart of collectChartElements(elements)) {
      const number = chartPartIndex.get(chart.id);
      if (number === undefined) continue;
      const rId = `rId${nextRelId++}`;
      relMap.set(chartRelKey(chart.id), rId);
      rels.push({ rId, target: `chart${number}.xml`, type: 'chart' });
    }
    setElementLinks(actionLinks.links);
    setRunHyperlinks(runLinks.links);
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
      slideRelsXml(rels, layoutIndexById.get(slide.layoutId ?? '') ?? 0, notes, [
        ...actionLinks.rels,
        ...runLinks.rels,
      ]),
    );
  });
  // 动作/超链接关系是"当前页"的临时状态，导出结束必须清掉，避免影响后续单元素写入
  setElementLinks(undefined);
  setRunHyperlinks(undefined);

  for (const entry of notesSlides) {
    zip.file(
      `ppt/notesSlides/notesSlide${entry.number}.xml`,
      notesSlideXml(entry.slide.notes ?? ''),
    );
    zip.file(
      `ppt/notesSlides/_rels/notesSlide${entry.number}.xml.rels`,
      notesSlideRels(entry.number, hasNotesMaster),
    );
  }

  const buffer = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });
  return { ok: true, value: new Uint8Array(buffer) };
}

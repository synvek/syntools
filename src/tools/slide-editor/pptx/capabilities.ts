/**
 * Export capability matrix.
 *
 * Two writers ship PPTX: `pptxgen` (pptxgenjs, natively editable charts / tables / text runs) and
 * `legacy` (hand-written DrawingML, full paint control; charts come from pptxgenjs' chart-part writer). Each has
 * features it cannot express, and until now only *some* of them were routed explicitly — a gradient
 * fill or an image crop simply disappeared without a word.
 *
 * This module is the single source of truth for "what does each channel do with this feature?", so:
 * - `hasBlockingFeature` answers the routing question (pptxgen cannot represent it at all → legacy);
 * - `analyzeExport` answers the reporting question (what will the chosen channel lose?);
 * - the export report and the Fidelity dialog read the same list, so nothing degrades silently.
 *
 * Master list of the underlying implementation gaps: `plan/slide-editor/EXPORT-FIDELITY-PLAN.md` §2.1.
 * Since the paint patch (M2-2) gradient/pattern paint and shape effects are `full` on *both* channels,
 * so `blocking` now only covers gaps the patch cannot reach — otherwise a padded document would be
 * pushed away from the channel that draws its charts.
 */
import type { FidelityIssue, FidelitySeverity } from '@/core/fidelity';
import { normalizeBackground } from '../core';
import { actionOf } from '../model/action';
import { hasSections as documentHasSections } from '../model/sections';
import type { SlideDoc, SlideElement } from '../model/types';

export type ExportChannel = 'pptxgen' | 'legacy';

/** `full` = identical to the canvas, `degraded` = approximate, `dropped` = not written at all */
export type FeatureSupport = 'full' | 'degraded' | 'dropped';

/**
 * What kind of loss a feature causes:
 * - `data`: content itself disappears or becomes a placeholder (chart → gray frame, video → gone)
 * - `semantic`: structure or interaction is simplified (group flattened, link dead)
 * - `visual`: it still looks like an object, but not like the canvas (gradient → solid)
 */
export type LossKind = 'data' | 'semantic' | 'visual';

export type FeatureId =
  | 'gradientFill'
  | 'gradientBackground'
  | 'patternFill'
  | 'imageFill'
  | 'imageBackground'
  | 'glow'
  | 'softEdge'
  | 'innerShadow'
  | 'unsupportedEffect'
  | 'paintPatch'
  | 'imageCrop'
  | 'imageAdjust'
  | 'imageClipShape'
  | 'imageFrame'
  | 'group'
  | 'vertText'
  | 'media'
  | 'actionNonUrl'
  | 'connectorBinding'
  | 'customGeometry'
  | 'adjustValues'
  | 'hiddenSlide'
  | 'motion'
  | 'sections'
  | 'patternBackground'
  | 'chart'
  | 'chartFallback'
  | 'icon'
  | 'runHyperlink'
  | 'formula'
  | 'placeholderRef'
  | 'placeholderElement'
  | 'masterObject';

export interface FeatureSpec {
  id: FeatureId;
  /** English label used in `FidelityIssue.detail` (untranslated, like element names) */
  label: string;
  kind: LossKind;
  pptxgen: FeatureSupport;
  legacy: FeatureSupport;
  /**
   * `true` when pptxgen cannot represent the feature at all and legacy can — a hard routing rule.
   * Every entry here reproduces a check that used to live in `requiresLegacy()`.
   */
  blocking: boolean;
}

/**
 * The matrix. Comments carry the reason, because a future reader will otherwise "fix" a `dropped`
 * into a `degraded` and silently reintroduce the loss this table exists to prevent.
 */
export const EXPORT_FEATURES: readonly FeatureSpec[] = [
  // pptxgenjs' fill API only knows solid/none, but `paintPatch.ts` rewrites the `p:spPr` paint after
  // pptxgenjs writes the part (M2-2) — so the bytes match the hand-written channel
  {
    id: 'gradientFill',
    label: 'gradient fill',
    kind: 'visual',
    pptxgen: 'full',
    legacy: 'full',
    blocking: false,
  },
  // Same patch, `patchBackground` inserts `p:bg` where pptxgenjs only writes solid colours
  {
    id: 'gradientBackground',
    label: 'gradient background',
    kind: 'visual',
    pptxgen: 'full',
    legacy: 'full',
    blocking: false,
  },
  // Repainted as `a:pattFill` by the same patch; a picture fill still needs a blip rel (M3-4)
  {
    id: 'patternFill',
    label: 'pattern fill',
    kind: 'visual',
    pptxgen: 'full',
    legacy: 'full',
    blocking: false,
  },
  // pptxgenjs would paint the fallback colour; `paintPatch` writes `a:blipFill` and M3-4 adds the
  // media part + slide relationship + [Content_Types] entry that `r:embed` needs
  {
    id: 'imageFill',
    label: 'picture fill',
    kind: 'visual',
    pptxgen: 'full',
    legacy: 'full',
    blocking: false,
  },
  // Picture page background: `patchBackground` writes `p:bg/a:blipFill` for the pptxgen channel (the
  // same M3-4 relationship injection applies) and `slideXml` writes it directly with the slide relMap
  {
    id: 'imageBackground',
    label: 'picture background',
    kind: 'visual',
    pptxgen: 'full',
    legacy: 'full',
    blocking: false,
  },
  // pptxgenjs itself writes only one outer shadow, but the patch appends `a:effectLst` to `p:spPr`
  { id: 'glow', label: 'glow', kind: 'visual', pptxgen: 'full', legacy: 'full', blocking: false },
  {
    id: 'softEdge',
    label: 'soft edge',
    kind: 'visual',
    pptxgen: 'full',
    legacy: 'full',
    blocking: false,
  },
  {
    id: 'innerShadow',
    label: 'inner shadow',
    kind: 'visual',
    pptxgen: 'full',
    legacy: 'full',
    blocking: false,
  },
  // `addImage` takes data/x/y/w/h/rotate/flip/transparency only, but the `p:pic` patch (M3-1)
  // rebuilds `a:blipFill` + `p:spPr` from the same serializers the hand-written channel uses
  {
    id: 'imageCrop',
    label: 'image crop',
    kind: 'visual',
    pptxgen: 'full',
    legacy: 'full',
    blocking: false,
  },
  {
    id: 'imageAdjust',
    label: 'image brightness',
    kind: 'visual',
    pptxgen: 'full',
    legacy: 'full',
    blocking: false,
  },
  // `clipShape` has no `p:pic` form at all: the patch rewrites the picture as a shape + picture fill
  {
    id: 'imageClipShape',
    label: 'image clip shape',
    kind: 'visual',
    pptxgen: 'full',
    legacy: 'full',
    blocking: false,
  },
  {
    id: 'imageFrame',
    label: 'image corner/stroke',
    kind: 'visual',
    pptxgen: 'full',
    legacy: 'full',
    blocking: false,
  },
  /**
   * Runtime-only entry (M2-3): the paint patch could not rebuild an element, so its pptxgenjs bytes
   * were kept — that element silently falls back to "gradient flattened / effects gone". It is not
   * derivable from the document, so `collectFeatureCounts` always reports 0 and only
   * `analyzeExport(doc, { paintPatchFailures })` can raise it. Legacy never needs the patch.
   */
  {
    id: 'paintPatch',
    label: 'paint patch fallback',
    kind: 'visual',
    pptxgen: 'dropped',
    legacy: 'full',
    blocking: false,
  },
  // Effects on an object that has no `p:spPr` to hold `a:effectLst` at all (chart, table, connector,
  // placeholder): both channels still draw the object, neither can carry the effect
  {
    id: 'unsupportedEffect',
    label: 'effect on unsupported object',
    kind: 'visual',
    pptxgen: 'dropped',
    legacy: 'dropped',
    blocking: false,
  },
  // pptxgenjs has no grouping concept: children are promoted to top-level shapes
  {
    id: 'group',
    label: 'group',
    kind: 'semantic',
    pptxgen: 'degraded',
    legacy: 'full',
    blocking: false,
  },
  // `addText` has no vert option, but the patch sets `a:bodyPr/@vert` afterwards (M3-3)
  {
    id: 'vertText',
    label: 'vertical text',
    kind: 'visual',
    pptxgen: 'full',
    legacy: 'full',
    blocking: false,
  },
  // No media API (`addImage` only) — a video would be silently dropped
  {
    id: 'media',
    label: 'video/audio',
    kind: 'data',
    pptxgen: 'dropped',
    legacy: 'full',
    blocking: true,
  },
  // pptxgenjs' hyperlink API is URL-only: slide jumps / navigation / play-media die silently
  {
    id: 'actionNonUrl',
    label: 'non-URL action',
    kind: 'semantic',
    pptxgen: 'dropped',
    legacy: 'full',
    blocking: true,
  },
  // `a:stCxn`/`a:endCxn` have no pptxgenjs API (the line still draws, the binding is lost)
  {
    id: 'connectorBinding',
    label: 'connector binding',
    kind: 'semantic',
    pptxgen: 'degraded',
    legacy: 'full',
    blocking: true,
  },
  {
    id: 'customGeometry',
    label: 'custom geometry',
    kind: 'visual',
    pptxgen: 'degraded',
    legacy: 'full',
    blocking: true,
  },
  {
    id: 'adjustValues',
    label: 'shape adjust values',
    kind: 'visual',
    pptxgen: 'degraded',
    legacy: 'full',
    blocking: true,
  },
  // `p:sld@show` is not writable through pptxgenjs → a hidden slide would come back visible
  {
    id: 'hiddenSlide',
    label: 'hidden slide',
    kind: 'data',
    pptxgen: 'dropped',
    legacy: 'full',
    blocking: true,
  },
  // No `p:transition` / `p:timing` at all
  {
    id: 'motion',
    label: 'animation',
    kind: 'data',
    pptxgen: 'dropped',
    legacy: 'full',
    blocking: true,
  },
  // `p14:sectionLst` is an extension list; pptxgenjs cannot write those
  {
    id: 'sections',
    label: 'sections',
    kind: 'semantic',
    pptxgen: 'dropped',
    legacy: 'full',
    blocking: true,
  },
  // `a:pattFill` inside `p:bg`, written by the same post-processor
  {
    id: 'patternBackground',
    label: 'pattern background',
    kind: 'visual',
    pptxgen: 'full',
    legacy: 'full',
    blocking: false,
  },
  // Native chart: pptxgenjs writes it directly; the hand-written channel borrows pptxgenjs' chart part
  // writer (`chartParts.ts`) and injects `ppt/charts/chartN.xml` + the embedded workbook, so a document
  // that has to go through legacy (media / bound connectors / motion) no longer loses its charts.
  {
    id: 'chart',
    label: 'native chart',
    kind: 'data',
    pptxgen: 'full',
    legacy: 'full',
    blocking: false,
  },
  /**
   * 手写通道写不出原生图表的两种情况：图表部件生成失败（pptxgenjs 不可用 / 数据非法，运行时才知道），
   * 以及母版/版式上的图表（这些部件没有图表关系，只能画灰框）。前者由
   * `analyzeExport(doc, { chartFallbacks })` 传入，后者由 `collectFeatureCounts` 直接计数。
   */
  {
    id: 'chartFallback',
    label: 'chart fallback',
    kind: 'data',
    pptxgen: 'full',
    legacy: 'dropped',
    blocking: false,
  },
  // Both channels rasterize the built-in SVG to a PNG (M4-2, `iconRaster.ts`): still an approximations,
  // since the vector is gone, but the icon is no longer missing from the slide
  {
    id: 'icon',
    label: 'icon',
    kind: 'data',
    pptxgen: 'degraded',
    legacy: 'degraded',
    blocking: false,
  },
  // Both channels write `a:hlinkClick` per run: pptxgenjs natively, the hand-written writer since M4-1
  // (relationship planned per slide/master/layout by `export.ts`)
  {
    id: 'runHyperlink',
    label: 'run hyperlink',
    kind: 'semantic',
    pptxgen: 'full',
    legacy: 'full',
    blocking: false,
  },
  // Degraded identically by both channels — reported, never a routing argument
  {
    id: 'formula',
    label: 'equation',
    kind: 'visual',
    pptxgen: 'degraded',
    legacy: 'degraded',
    blocking: false,
  },
  /**
   * A slide shape that *is* a placeholder (`p:ph type/idx`, inherited from an imported deck): both
   * channels write the reference — the hand-written writer inline, pptxgenjs by the `p:sp` patch (M4-3)
   * — so PowerPoint keeps treating it as a title/body instead of a plain text box.
   */
  {
    id: 'placeholderRef',
    label: 'placeholder shape',
    kind: 'semantic',
    pptxgen: 'full',
    legacy: 'full',
    blocking: false,
  },
  // Degraded *content* box (SmartArt/OLE/chart that failed to parse): still a labelled rectangle, and it
  // was never a deck placeholder, so it deliberately gets no `p:ph`
  {
    id: 'placeholderElement',
    label: 'placeholder',
    kind: 'semantic',
    pptxgen: 'degraded',
    legacy: 'degraded',
    blocking: false,
  },
  // Master/layout shapes are limited to rect/text/image/line by `defineSlideMaster`
  {
    id: 'masterObject',
    label: 'master object',
    kind: 'visual',
    pptxgen: 'dropped',
    legacy: 'full',
    blocking: false,
  },
];

/** Element types `defineSlideMaster` can render; anything else on a master is skipped */
const MASTER_SAFE_TYPES = new Set<SlideElement['type']>(['shape', 'text', 'image', 'line']);

const FEATURE_BY_ID = new Map<FeatureId, FeatureSpec>(
  EXPORT_FEATURES.map((spec) => [spec.id, spec]),
);

/** Weight per loss kind, used to pick the cheaper channel */
const LOSS_WEIGHT: Record<LossKind, number> = { data: 10, semantic: 3, visual: 1 };

/** `data` losses are reported as `loss`; structure/appearance differences as `warning` */
const FIDELITY_SEVERITY: Record<LossKind, FidelitySeverity> = {
  data: 'loss',
  semantic: 'warning',
  visual: 'warning',
};

export interface ExportLoss {
  feature: FeatureId;
  label: string;
  kind: LossKind;
  count: number;
}

export interface ExportAnalysis {
  /** Channel the exporter will actually use for this document */
  channel: ExportChannel;
  /** Fewest weighted losses (advisory until the paint patch lands — see D6) */
  recommended: ExportChannel;
  /** Losses of `channel` */
  losses: ExportLoss[];
  byChannel: Record<ExportChannel, ExportLoss[]>;
  /** Sum of `losses[].count`, i.e. how many items the report talks about */
  total: number;
}

/**
 * pptxgenjs writes no `p:transition` / `p:timing` at all, so any document with a transition or an
 * entrance animation has to go through the hand-written channel (P2-5.4).
 */
export function hasSlideMotion(doc: SlideDoc): boolean {
  return doc.slides.some(
    (slide) =>
      Boolean(slide.transition && slide.transition.type !== 'none') ||
      (slide.animations?.length ?? 0) > 0,
  );
}

/** `p14:sectionLst` only exists in the hand-written channel */
export function hasSections(doc: SlideDoc): boolean {
  return documentHasSections(doc.sections);
}

/** Count every feature occurrence in the document (slides + masters + layouts, groups included) */
export function collectFeatureCounts(doc: SlideDoc): Record<FeatureId, number> {
  const counts = Object.fromEntries(EXPORT_FEATURES.map((spec) => [spec.id, 0])) as Record<
    FeatureId,
    number
  >;

  const walk = (elements: SlideElement[], onMaster: boolean): void => {
    for (const element of elements) {
      if (onMaster && !MASTER_SAFE_TYPES.has(element.type)) counts.masterObject += 1;

      // Shape/text are repainted by `paintPatch` (M2-2) and pictures by the `p:pic` patch (M3-1), so
      // their effects survive both channels. Everything else (chart, table, connector, placeholder)
      // has no `p:spPr` to hold `a:effectLst` → each effect is a loss shared by both channels.
      const paintable =
        element.type === 'shape' || element.type === 'text' || element.type === 'image';
      if (paintable) {
        if (element.glow) counts.glow += 1;
        if (element.softEdge) counts.softEdge += 1;
        if (element.innerShadow) counts.innerShadow += 1;
      } else {
        if (element.glow) counts.unsupportedEffect += 1;
        if (element.softEdge) counts.unsupportedEffect += 1;
        if (element.innerShadow) counts.unsupportedEffect += 1;
        // 外阴影在形状/文本框/图片上都写得出来，只有这类没有 spPr 的对象两通道都丢
        if (element.shadow) counts.unsupportedEffect += 1;
      }

      const action = actionOf(element);
      if (action && action.type !== 'url') counts.actionNonUrl += 1;

      if (element.type === 'group') {
        counts.group += 1;
        walk(element.children, onMaster);
        continue;
      }

      switch (element.type) {
        case 'shape':
        case 'text': {
          const fill = element.fill;
          if (fill?.type === 'gradient') counts.gradientFill += 1;
          if (fill?.type === 'pattern') counts.patternFill += 1;
          if (fill?.type === 'image') counts.imageFill += 1;
          break;
        }
        default:
          break;
      }

      if (element.type === 'text') {
        if (element.body?.vert && element.body.vert !== 'horz') counts.vertText += 1;
        const linked = element.body?.paragraphs?.some((paragraph) =>
          paragraph.runs?.some((run) => Boolean(run.style?.hyperlink)),
        );
        if (linked) counts.runHyperlink += 1;
      }

      if (element.type === 'shape') {
        if (element.geom.custGeom && element.geom.custGeom.length > 0) counts.customGeometry += 1;
        if (element.geom.adj !== undefined && Object.keys(element.geom.adj).length > 0) {
          counts.adjustValues += 1;
        }
      }

      if (element.type === 'line' && (element.startCxn?.shapeId || element.endCxn?.shapeId)) {
        counts.connectorBinding += 1;
      }

      if (element.type === 'image') {
        if (element.crop) counts.imageCrop += 1;
        if (element.adjust && (element.adjust.brightness || element.adjust.contrast)) {
          counts.imageAdjust += 1;
        }
        if (element.clipShape) counts.imageClipShape += 1;
        if (element.cornerRadius || element.stroke) counts.imageFrame += 1;
      }

      // 手写通道只能给**幻灯片**上的图表写 `ppt/charts` 部件（母版/版式部件没有图表关系）
      if (element.type === 'chart') {
        if (onMaster) counts.chartFallback += 1;
        else counts.chart += 1;
      }
      if (element.type === 'icon') counts.icon += 1;
      if (element.type === 'formula') counts.formula += 1;
      if (element.type === 'placeholder') counts.placeholderElement += 1;
      // 真正的占位符（标题/正文…）：`p:ph` 丢失后 PowerPoint 只当普通文本框，属于语义降级
      if (element.placeholder) counts.placeholderRef += 1;
      if (element.type === 'video' || element.type === 'audio') counts.media += 1;
    }
  };

  const countBackground = (background: SlideDoc['slides'][number]['background']): void => {
    const fill = normalizeBackground(background);
    if (fill?.type === 'gradient') counts.gradientBackground += 1;
    if (fill?.type === 'pattern') counts.patternBackground += 1;
    // 页级写在自己的部件上；版式/母版写在各自主件（pptxgen 通道没有版式部件，平铺到页上）
    if (fill?.type === 'image') counts.imageBackground += 1;
  };

  for (const slide of doc.slides) {
    countBackground(slide.background);
    walk(slide.elements ?? [], false);
  }
  for (const container of [...doc.masters, ...doc.layouts]) {
    countBackground(container.background);
    walk(container.elements ?? [], true);
  }

  if (doc.slides.some((slide) => slide.hidden)) counts.hiddenSlide += 1;
  if (hasSlideMotion(doc)) counts.motion += 1;
  if (hasSections(doc)) counts.sections += 1;

  return counts;
}

/** Losses of one channel, derived from an already-collected count map (single document walk) */
function lossesFromCounts(counts: Record<FeatureId, number>, channel: ExportChannel): ExportLoss[] {
  const order: LossKind[] = ['data', 'semantic', 'visual'];
  return EXPORT_FEATURES.filter((spec) => spec[channel] !== 'full' && counts[spec.id] > 0)
    .map((spec) => ({
      feature: spec.id,
      label: spec.label,
      kind: spec.kind,
      count: counts[spec.id],
    }))
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}

/** pptxgen cannot represent something in this document at all → the export must go through legacy */
function blockedFromCounts(counts: Record<FeatureId, number>): boolean {
  return EXPORT_FEATURES.some(
    (spec) => spec.blocking && spec.pptxgen !== 'full' && counts[spec.id] > 0,
  );
}

/** Weighted loss score; `Infinity` when pptxgen is disqualified by a blocking feature */
function scoreOf(losses: ExportLoss[], blocked: boolean): number {
  if (blocked) return Number.POSITIVE_INFINITY;
  return losses.reduce((sum, loss) => sum + LOSS_WEIGHT[loss.kind] * loss.count, 0);
}

/** Losses a specific channel would incur, most severe first */
export function lossesFor(doc: SlideDoc, channel: ExportChannel): ExportLoss[] {
  return lossesFromCounts(collectFeatureCounts(doc), channel);
}

/** `true` when the document contains something pptxgen cannot express at all */
export function hasBlockingFeature(doc: SlideDoc): boolean {
  return blockedFromCounts(collectFeatureCounts(doc));
}

/**
 * Channel that loses the least for this document (M5-1: the ledger now *is* the routing rule, not an
 * advisory hint). `pptxgen` wins ties — it is the pipeline with native charts/tables and the patch layer.
 */
function recommendedFromCounts(counts: Record<FeatureId, number>): ExportChannel {
  const blocked = blockedFromCounts(counts);
  const pptxgen = scoreOf(lossesFromCounts(counts, 'pptxgen'), blocked);
  const legacy = scoreOf(lossesFromCounts(counts, 'legacy'), false);
  return legacy < pptxgen ? 'legacy' : 'pptxgen';
}

/**
 * Channel the exporter will use: an explicit `options.channel` always wins (compatibility mode), the
 * default follows the loss ledger — a document whose master shapes or unsupported objects survive only
 * in the hand-written writer now goes there automatically.
 */
export function resolveExportChannel(
  doc: SlideDoc,
  options: { channel?: ExportChannel } = {},
): ExportChannel {
  if (options.channel) return options.channel;
  return recommendedFromCounts(collectFeatureCounts(doc));
}

/** Options for `analyzeExport`; `channel` and the runtime diagnostics are independent */
export interface ExportAnalysisOptions {
  channel?: ExportChannel;
  /**
   * M2-3: elements the paint patch could not rebuild during the export that just ran. Not derivable
   * from the document, so the caller passes what `PptxExportDiagnostics` collected; each one becomes
   * a `paintPatch` loss, so a skipped patch can never be silent.
   */
  paintPatchFailures?: number;
  /**
   * 手写通道里没能生成 `ppt/charts` 部件、退回灰色占位框的图表个数（`PptxExportDiagnostics.chartFallbacks`）。
   * 和 `paintPatchFailures` 一样是运行时的，文档本身推不出来。
   */
  chartFallbacks?: number;
}

/** Full analysis: chosen channel, its losses, and which channel would lose less */
export function analyzeExport(doc: SlideDoc, options: ExportAnalysisOptions = {}): ExportAnalysis {
  const counts = collectFeatureCounts(doc);
  const failures = options.paintPatchFailures ?? 0;
  if (failures > 0) counts.paintPatch = failures;
  const chartFallbacks = options.chartFallbacks ?? 0;
  if (chartFallbacks > 0) counts.chartFallback += chartFallbacks;
  const byChannel: Record<ExportChannel, ExportLoss[]> = {
    pptxgen: lossesFromCounts(counts, 'pptxgen'),
    legacy: lossesFromCounts(counts, 'legacy'),
  };
  const recommended = recommendedFromCounts(counts);
  // 运行时失败只影响 `recommended`：`channel` 是「实际产出字节的通道」，补漆失败发生在 pptxgen
  // 跑完之后，不能反过来把报告改成 legacy（调用方要传真实通道，见 `PptxExportResult.channel`）
  const channel: ExportChannel = options.channel ?? resolveExportChannel(doc);
  const losses = byChannel[channel];
  return {
    channel,
    recommended,
    losses,
    byChannel,
    total: losses.reduce((sum, loss) => sum + loss.count, 0),
  };
}

/**
 * Adapt the ledger to the shared Fidelity dialog: one issue for content that did not survive and one
 * for structure/appearance differences, with the feature names (untranslated) as `detail`.
 */
export function toFidelityIssues(analysis: ExportAnalysis): FidelityIssue[] {
  const buckets = new Map<FidelitySeverity, { count: number; labels: string[] }>();
  for (const loss of analysis.losses) {
    const severity = FIDELITY_SEVERITY[loss.kind];
    const bucket = buckets.get(severity) ?? { count: 0, labels: [] };
    bucket.count += loss.count;
    bucket.labels.push(`${loss.label} ×${loss.count}`);
    buckets.set(severity, bucket);
  }
  return [...buckets.entries()].map(([severity, bucket]) => ({
    code: severity === 'loss' ? 'slide.exportContentLoss' : 'slide.exportAppearanceLoss',
    severity,
    count: bucket.count,
    messageKey:
      severity === 'loss' ? 'tools.slide.exportContentLoss' : 'tools.slide.exportAppearanceLoss',
    detail: bucket.labels.join(', '),
  }));
}

/** Lookup helper for the UI / tests */
export function featureSpec(id: FeatureId): FeatureSpec | undefined {
  return FEATURE_BY_ID.get(id);
}

import { normalizeBackground } from '../core';
import {
  ALPHA_UNIT,
  EMU_PER_PX,
  pxToEmu,
  pxToPt,
  ptToHundredthsPt,
} from '../../../core/drawing/geometry';
import { buildTimeline } from '../model/animation';
import { siteToOoxml } from '../model/connectors';
import { edgeColorOf, tableStyleOf } from '../model/tableStyle';
import type {
  AnimationEffect,
  AnimationStep,
  AudioElement,
  ChartElement,
  Fill,
  FormulaElement,
  GlowStyle,
  IconElement,
  ImageElement,
  InnerShadowStyle,
  LineElement,
  Paragraph,
  RunStyle,
  ShadowStyle,
  SoftEdgeStyle,
  ShapeElement,
  SlideBackground,
  SlideElement,
  SlideTransition,
  SlideTransitionType,
  Stroke,
  TableCell,
  TableElement,
  TextAlign,
  TextBody,
  TextElement,
  VideoElement,
} from '../model/types';
import { escapeXml } from './templates';
// P3-1.0: geometry strings come from the kernel so docx (wps:wsp) and xlsx (xdr:sp) share them
import { frameGeomXml, geomXml } from '../../../core/drawing/drawingml';
import { dashPresetName } from './color';
import { iconElementKey, iconMediaId } from './iconRaster';

/**
 * relMap key for a chart part.
 *
 * Charts are not media: their `r:id` points at `ppt/charts/chartN.xml`, not `ppt/media/*`. The legacy
 * channel generates those parts through pptxgenjs (`chartParts.ts`) and hands the rId over through
 * `relMap`, so `elementXml` stays a pure string builder.
 */
export function chartRelKey(elementId: string): string {
  return `chart:${elementId}`;
}

/**
 * SlideElement → DrawingML strings.
 *
 * Why hand-written strings instead of an XMLBuilder: PowerPoint is zero-tolerance about child element
 * order, and explicit template order is more controllable and easier to assert in unit tests than "object key order".
 */

let idSeq = 1;
/** Stable internal element id → DrawingML cNvPr id, so connectors can reference shapes written later */
const shapeIdByElement = new Map<string, number>();

function nextShapeId(): number {
  idSeq += 1;
  return idSeq;
}

function shapeIdFor(elementId: string | undefined): number {
  if (!elementId) return nextShapeId();
  const existing = shapeIdByElement.get(elementId);
  if (existing !== undefined) return existing;
  const id = nextShapeId();
  shapeIdByElement.set(elementId, id);
  return id;
}

export function resetShapeIds(): void {
  idSeq = 1;
  shapeIdByElement.clear();
  elementLinks = undefined;
}

/**
 * M2-6：`a:hlinkClick` 是 `cNvPr` 的**子元素**，不是属性。
 *
 * 关系与 action 分开存：外部链接需要 `r:id`（指向 hyperlink 关系），
 * 跳转页需要 `r:id` + `action="ppaction://hlinksldjump"`，
 * 而「下一页/上一页」这类导航只有 `action="ppaction://hlinkshowjump?jump=…"`、不需要关系。
 */
export interface ElementLink {
  rId?: string;
  action?: string;
}

let elementLinks: Map<string, ElementLink> | undefined;

/** 导出每页前调用；与 `resetShapeIds` 一样是"一次导出一份全局状态"的既有模式 */
export function setElementLinks(links?: Map<string, ElementLink>): void {
  elementLinks = links;
}

/** M4-1：run 级超链接 url → `rId`，由导出器按页规划（同一页相同 URL 共用一条关系） */
let runHyperlinks: Map<string, string> | undefined;

export function setRunHyperlinks(links?: Map<string, string>): void {
  runHyperlinks = links;
}

function cNvPrXml(elementId: string | undefined, id: number, name: string): string {
  const link = elementId ? elementLinks?.get(elementId) : undefined;
  const head = `<p:cNvPr id="${id}" name="${escapeXml(name)}"`;
  if (!link) return `${head}/>`;
  const attrs = `${link.rId ? ` r:id="${link.rId}"` : ''}${link.action ? ` action="${escapeXml(link.action)}"` : ''}`;
  return `${head}><a:hlinkClick${attrs}/></p:cNvPr>`;
}

/** cNvPr id already assigned to an element, or undefined when it wasn't written (hidden/deleted) */
export function shapeIdOf(elementId: string): number | undefined {
  return shapeIdByElement.get(elementId);
}

/**
 * Lock element inside `p:cNvSpPr` / `p:cNvPicPr` / …
 *
 * PowerPoint's Selection Pane "Lock" is `noSelect="1"` on the family's lock node; omitting it let a
 * locked shape come back fully editable after a save/reopen round-trip.
 *
 * `attributes` are extra lock flags (`noChangeAspect="1"` 之类) and MUST be space-separated: writing
 * them straight after the tag name produced `<a:picLocksnoChangeAspect="1"/>`, which is not even
 * well-formed XML — PowerPoint asked to repair the package and dropped the whole slide.
 */
function locksXml(lockTag: string, locked: boolean | undefined, attributes = ''): string {
  const attrs = attributes.trim() ? ` ${attributes.trim()}` : '';
  return `<a:${lockTag}${attrs}${locked ? ' noSelect="1"' : ''}/>`;
}

/** `p:cNv*` holder; stays self-closing when it carries no child, so ordinary elements keep their XML */
function cNvHolder(tag: string, child: string, attributes = ''): string {
  const attrs = attributes ? ` ${attributes}` : '';
  return child ? `<p:${tag}${attrs}>${child}</p:${tag}>` : `<p:${tag}${attrs}/>`;
}

/* --------------------------- 切换与动画（P2-5.4） --------------------------- */

/**
 * `p:transition` / `p:timing` 是 `pptxgenjs` 完全没有的部分（它不写动画），
 * 因此这两块由手写通道产出：`slideXml` 在 `p:clrMapOvr` 之后按 ECMA-376 的顺序追加。
 *
 * 只写模型里真实存在的切换与入场（M2-5 后是 6 种切换 + 4 种入场），每一种都同时有播放层实现，
 * 否则就回到"模型说有、播放不出来"的老问题。
 * 元素用 `spid` 指向 `p:cNvPr id`，所以动画必须落在**同一次导出**里已经分配过 id 的元素上；
 * 隐藏元素不参与导出，它们的动画在这里一并丢弃（不产生指向不存在形状的 timing 节点）。
 */

/**
 * `spd` 只有 fast/med/slow 三档（精确时长在 p14 扩展里，不写就退回三档），
 * 因此这里的阈值必须与导入侧的 `SPEED_TO_MS`（200/400/800）严格互逆 ——
 * 否则「导出 800ms → 导入 400ms」这种量化误差会在往返测试里变成静默漂移。
 */
function transitionSpeed(duration: number): 'fast' | 'med' | 'slow' {
  if (duration <= 200) return 'fast';
  if (duration <= 400) return 'med';
  return 'slow';
}

/**
 * 切换类型 → `p:transition` 子元素。全部是 ECMA-376 标准节点，PowerPoint 打开即可识别；
 * `dir` / `orient` 取值与本工具播放层的方向保持一致（从左进入 / 水平拆分 / 由内放大）。
 */
const TRANSITION_EFFECT: Record<Exclude<SlideTransitionType, 'none'>, string> = {
  fade: '<p:fade/>',
  push: '<p:push dir="l"/>',
  wipe: '<p:wipe dir="l"/>',
  split: '<p:split orient="horz"/>',
  cover: '<p:cover dir="l"/>',
  zoom: '<p:zoom dir="in"/>',
};

export function transitionXml(transition?: SlideTransition): string {
  if (!transition || transition.type === 'none') return '';
  const effect = TRANSITION_EFFECT[transition.type];
  const advClick = transition.advanceOnClick ? '1' : '0';
  return `<p:transition spd="${transitionSpeed(transition.duration)}" advClick="${advClick}">${effect}</p:transition>`;
}

/** 飞入的起始偏移（相对形状宽度的比例）；PowerPoint 自带 Fly In 的观感约 1/4 页宽 */
const FLY_START_FORMULA = '#ppt_x-0.25';

/**
 * 入场效果 → (`presetID`, `presetSubtype`)。数值取自 PowerPoint 自产文件，导入侧 `timingImport.ts`
 * 用同一张表回读，两边必须一起改，否则往返会静默丢效果。
 */
const EFFECT_PRESET: Record<AnimationEffect, { presetId: number; presetSubtype: number }> = {
  fadeIn: { presetId: 10, presetSubtype: 0 },
  flyIn: { presetId: 2, presetSubtype: 4 },
  /** Wipe 的 subtype 4 = 从左擦除，与播放层的 clip 方向一致 */
  wipeIn: { presetId: 22, presetSubtype: 4 },
  appear: { presetId: 1, presetSubtype: 0 },
};

/**
 * `p:timing`：把 `buildTimeline` 的「单击分组」翻译成 mainSeq 下的 par 树。
 *
 * 层级与 PowerPoint 自己写出来的一致：
 * `par(等待单击) > par(delay=0) > par(单个效果，nodeType=clickEffect/withEffect/afterEffect)`。
 * 同一组内各效果用 `p:cond delay`（相对本组起点，毫秒）表达先后，与播放层共用同一份时间线。
 */
export function timingXml(animations?: readonly AnimationStep[]): string {
  if (!animations || animations.length === 0) return '';
  // 先按已分配 spid 过滤，再做分组：隐藏元素的动画不能进时间线，否则组数是错的
  const playable = animations.filter((step) => shapeIdOf(step.elementId) !== undefined);
  if (playable.length === 0) return '';

  const groups = buildTimeline(playable);
  let idSeqTiming = 3; // 1 = tmRoot, 2 = mainSeq
  const nextId = (): number => {
    idSeqTiming += 1;
    return idSeqTiming;
  };

  const leafXml = (step: AnimationStep, start: number, nodeType: string): string => {
    const spid = shapeIdOf(step.elementId) as number;
    const effect = EFFECT_PRESET[step.effect];
    const set =
      `<p:set><p:cBhvr><p:cTn id="${nextId()}" dur="1" fill="hold">` +
      '<p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn>' +
      `<p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl>` +
      '<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst>' +
      '</p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set>';
    // 每种效果只写它自己的那一种补间：飞入靠位移，再叠淡入会与 PowerPoint 的 Fly In 不一致；
    // appear 没有补间（上面的 set 已经让它可见），多写一个 animEffect 反而会让它变成"淡入"。
    let motion: string;
    if (step.effect === 'appear') {
      motion = '';
    } else if (step.effect === 'flyIn') {
      motion =
        '<p:anim calcmode="lin" valueType="num"><p:cBhvr additive="base">' +
        `<p:cTn id="${nextId()}" dur="${step.duration}" fill="hold"/>` +
        `<p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl>` +
        '<p:attrNameLst><p:attrName>ppt_x</p:attrName></p:attrNameLst></p:cBhvr>' +
        `<p:tavLst><p:tav tm="0"><p:val><p:strVal val="${FLY_START_FORMULA}"/></p:val></p:tav></p:tavLst>` +
        '</p:anim>';
    } else {
      const filter = step.effect === 'wipeIn' ? 'wipe(left)' : 'fade';
      motion =
        `<p:animEffect transition="in" filter="${filter}"><p:cBhvr>` +
        `<p:cTn id="${nextId()}" dur="${step.duration}"/>` +
        `<p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl>` +
        '</p:cBhvr></p:animEffect>';
    }
    return (
      '<p:par>' +
      `<p:cTn id="${nextId()}" presetID="${effect.presetId}" presetClass="entr" ` +
      `presetSubtype="${effect.presetSubtype}" fill="hold" grpId="0" nodeType="${nodeType}">` +
      `<p:stCondLst><p:cond delay="${start}"/></p:stCondLst>` +
      `<p:childTnLst>${set}${motion}</p:childTnLst>` +
      '</p:cTn></p:par>'
    );
  };

  const groupXml = groups
    .map((group) => {
      const steps = group.steps
        .map(({ step, start }, index) => {
          const trigger = step.trigger;
          const nodeType =
            index === 0
              ? 'clickEffect'
              : trigger === 'withPrevious'
                ? 'withEffect'
                : trigger === 'afterPrevious'
                  ? 'afterEffect'
                  : 'clickEffect';
          return leafXml(step, start, nodeType);
        })
        .join('');
      return (
        '<p:par>' +
        `<p:cTn id="${nextId()}" fill="hold">` +
        '<p:stCondLst><p:cond delay="indefinite"/></p:stCondLst>' +
        '<p:childTnLst><p:par>' +
        `<p:cTn id="${nextId()}" fill="hold">` +
        '<p:stCondLst><p:cond delay="0"/></p:stCondLst>' +
        `<p:childTnLst>${steps}</p:childTnLst>` +
        '</p:cTn></p:par></p:childTnLst>' +
        '</p:cTn></p:par>'
      );
    })
    .join('');

  // bldLst 声明每个参与构建的形状（grpId 与上面 cTn 的 grpId 对应）
  const buildIds = [...new Set(playable.map((step) => shapeIdOf(step.elementId) as number))];
  const bldLst =
    '<p:bldLst>' +
    buildIds.map((spid) => `<p:bldP spid="${spid}" grpId="0" build="allAtOnce"/>`).join('') +
    '</p:bldLst>';

  return [
    '<p:timing><p:tnLst><p:par>' +
      '<p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst>',
    '<p:seq concurrent="1" nextAc="seek">' +
      '<p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>',
    groupXml,
    '</p:childTnLst></p:cTn>',
    '<p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst>',
    '<p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst>',
    '</p:seq></p:childTnLst></p:cTn></p:par></p:tnLst>',
    bldLst,
    '</p:timing>',
  ].join('');
}

const ALIGN_ATTR: Record<TextAlign, string> = {
  left: 'l',
  center: 'ctr',
  right: 'r',
  justify: 'just',
};

function xfrmXml(
  element: {
    x: number;
    y: number;
    width: number;
    height: number;
    rotation?: number;
    flipX?: boolean;
    flipY?: boolean;
  },
  tag = 'a:xfrm',
): string {
  const attrs = [
    element.rotation ? ` rot="${Math.round((element.rotation ?? 0) * 60000)}"` : '',
    element.flipX ? ' flipH="1"' : '',
    element.flipY ? ' flipV="1"' : '',
  ].join('');
  return [
    `<${tag}${attrs}>`,
    `<a:off x="${pxToEmu(element.x)}" y="${pxToEmu(element.y)}"/>`,
    `<a:ext cx="${pxToEmu(element.width)}" cy="${pxToEmu(element.height)}"/>`,
    `</${tag}>`,
  ].join('');
}

/**
 * DrawingML has no element-level opacity, so the element's `opacity` is folded into the paint
 * alpha here — otherwise a semi-transparent object would export fully opaque.
 */
function fillXml(fill: Fill | undefined, opacity = 1, relMap?: Map<string, string>): string {
  if (!fill || fill.type === 'none') return '<a:noFill/>';
  const factor = Math.min(1, Math.max(0, opacity));
  if (fill.type === 'solid') {
    const hex = fill.color.replace(/^#/, '').toUpperCase();
    const alpha = (fill.alpha ?? 1) * factor;
    const alphaXml = alpha < 1 ? `<a:alpha val="${Math.round(alpha * 100000)}"/>` : '';
    return `<a:solidFill><a:srgbClr val="${hex}">${alphaXml}</a:srgbClr></a:solidFill>`;
  }
  if (fill.type === 'pattern') {
    // a:pattFill order is fgClr → bgClr; the element opacity scales both inks so a 50% shape stays
    // visually consistent with its solid/gradient siblings
    const ink = (color: string): string => {
      const alphaXml = factor < 1 ? `<a:alpha val="${Math.round(factor * 100000)}"/>` : '';
      return `<a:srgbClr val="${color.replace(/^#/, '').toUpperCase()}">${alphaXml}</a:srgbClr>`;
    };
    return `<a:pattFill prst="${fill.prst}"><a:fgClr>${ink(fill.fgColor)}</a:fgClr><a:bgClr>${ink(fill.bgColor)}</a:bgClr></a:pattFill>`;
  }
  if (fill.type === 'image') {
    // The picture itself is a relationship on the slide part, so a fill without a media rel cannot
    // be written at all — degrade to noFill instead of emitting a dangling r:embed
    const rId = relMap?.get(fill.mediaId);
    if (!rId) return '<a:noFill/>';
    const alpha = (fill.alpha ?? 1) * factor;
    const alphaXml = alpha < 1 ? `<a:alphaModFix amt="${Math.round(alpha * 100000)}"/>` : '';
    const body =
      fill.mode === 'tile'
        ? `<a:tile tx="0" ty="0" sx="${Math.round((fill.scale ?? 100) * 1000)}" sy="${Math.round((fill.scale ?? 100) * 1000)}" flip="none" algn="tl"/>`
        : '<a:stretch><a:fillRect/></a:stretch>';
    return `<a:blipFill rotWithShape="1"><a:blip r:embed="${rId}">${alphaXml}</a:blip>${body}</a:blipFill>`;
  }
  const stopAlpha = factor < 1 ? `<a:alpha val="${Math.round(factor * 100000)}"/>` : '';
  const stops = fill.stops
    .map(
      (stop) =>
        `<a:gs pos="${Math.round(stop.offset * 100000)}"><a:srgbClr val="${stop.color.replace(/^#/, '').toUpperCase()}">${stopAlpha}</a:srgbClr></a:gs>`,
    )
    .join('');
  return `<a:gradFill rotWithShape="1"><a:gsLst>${stops}</a:gsLst><a:lin ang="${Math.round((fill.angle ?? 0) * 60000)}" scaled="0"/><a:tileRect/></a:gradFill>`;
}

function strokeXml(
  stroke: Stroke | undefined,
  ends?: { head?: LineElement['head']; tail?: LineElement['tail'] },
  opacity = 1,
): string {
  // "No stroke" means the a:ln element is absent: emitting <a:noFill/> here put a second fill
  // property into a:spPr (right after the fill), which the schema does not allow
  if (!stroke) return '';
  // `stroke.width` is canvas px (the importer converts `a:ln@w` with 12700 EMU/pt × 96/72), so it has
  // to go back out through the same factor. Multiplying by 12700 alone wrote every stroke 33 % wide.
  const width = Math.max(1, Math.round(pxToEmu(stroke.width)));
  const color = stroke.color.replace(/^#/, '').toUpperCase();
  const head = ends?.head ? `<a:headEnd type="${ends.head}"/>` : '';
  const tail = ends?.tail ? `<a:tailEnd type="${ends.tail}"/>` : '';
  // A dash pattern used to be flattened to "solid" on export, losing dashes on every round-trip
  const dash = dashPresetName(stroke.dash) ?? 'solid';
  const alpha = (stroke.alpha ?? 1) * Math.min(1, Math.max(0, opacity));
  const alphaXml = alpha < 1 ? `<a:alpha val="${Math.round(alpha * 100000)}"/>` : '';
  return `<a:ln w="${width}" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="${color}">${alphaXml}</a:srgbClr></a:solidFill><a:prstDash val="${dash}"/>${head}${tail}</a:ln>`;
}

function runXml(text: string, style: RunStyle | undefined): string {
  const attrs = [
    'lang="zh-CN"',
    'altLang="en-US"',
    'dirty="0"',
    // The model stores canvas px; a:sz is 1/100 pt, so 20 px must become sz="1500", not "2000"
    style?.size ? `sz="${ptToHundredthsPt(pxToPt(style.size))}"` : '',
    // `false` is meaningful too: it turns off a bold/italic inherited from p:txStyles, so it has to
    // be written explicitly (`b="0"`) instead of being dropped as "not set"
    style?.bold === undefined ? '' : style.bold ? 'b="1"' : 'b="0"',
    style?.italic === undefined ? '' : style.italic ? 'i="1"' : 'i="0"',
    style?.underline ? 'u="sng"' : '',
    // ST_TextStrikeType 只有 noStrike / sngStrike / dblStrike；写成 "sng" 不合 schema，
    // PowerPoint 会判定整包损坏并"修复"（删除线被丢成 noStrike，标题带 Repaired）
    style?.strike ? 'strike="sngStrike"' : '',
    // Letter spacing (a:spc, unit 1/100 pt) and baseline (unit 0.1%)
    style?.spacing ? `spc="${ptToHundredthsPt(style.spacing)}"` : '',
    // The model stores the raw ST_Percentage value (30000 = 30%), so it is written verbatim
    typeof style?.baseline === 'number' && style.baseline !== 0
      ? `baseline="${Math.round(style.baseline)}"`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  const parts: string[] = [];
  if (style?.color) {
    parts.push(
      `<a:solidFill><a:srgbClr val="${style.color.replace(/^#/, '').toUpperCase()}"/></a:solidFill>`,
    );
  }
  // CT_TextCharacterProperties order: fill → highlight → latin/ea/cs. Highlight used to be written
  // after a:latin, which is out of schema order.
  if (style?.highlight) {
    parts.push(
      `<a:highlight><a:srgbClr val="${style.highlight.replace(/^#/, '').toUpperCase()}"/></a:highlight>`,
    );
  }
  // The model has a single typeface per run, so it fills all three OOXML slots — otherwise a CJK
  // font chosen by the user would only apply to Latin glyphs and silently fall back for East Asian
  if (style?.font) {
    const face = escapeXml(style.font);
    parts.push(`<a:latin typeface="${face}"/><a:ea typeface="${face}"/><a:cs typeface="${face}"/>`);
  }
  // M4-1：run 级超链接要一条外部关系（`r:id`）。关系由 `export.ts` 每页规划后经 `setRunHyperlinks`
  // 注入 —— 拿不到 rId（例如母版里没规划）时不写，避免写出悬空引用
  const hyperlink = style?.hyperlink?.trim();
  const hyperlinkRId = hyperlink ? runHyperlinks?.get(hyperlink) : undefined;
  if (hyperlinkRId) parts.push(`<a:hlinkClick r:id="${hyperlinkRId}"/>`);
  const children =
    parts.length > 0 ? `<a:rPr ${attrs}>${parts.join('')}</a:rPr>` : `<a:rPr ${attrs}/>`;
  // A hard line break (Shift+Enter) is `a:br` in DrawingML — a literal LF inside `a:t` is not a
  // break for PowerPoint and would collapse on the way back in.
  const lines = text.split('\n');
  if (lines.length === 1) {
    const space = /^\s|\s$/.test(text) ? ' xml:space="preserve"' : '';
    return `<a:r>${children}<a:t${space}>${escapeXml(text)}</a:t></a:r>`;
  }
  const breakXml = `<a:br>${children}</a:br>`;
  return lines
    .map((line, index) => {
      const br = index === 0 ? '' : breakXml;
      if (line === '') return br;
      const space = /^\s|\s$/.test(line) ? ' xml:space="preserve"' : '';
      return `${br}<a:r>${children}<a:t${space}>${escapeXml(line)}</a:t></a:r>`;
    })
    .join('');
}

function paragraphXml(paragraph: Paragraph): string {
  const pPrAttrs = [];
  if (paragraph.align) pPrAttrs.push(`algn="${ALIGN_ATTR[paragraph.align]}"`);
  if (paragraph.indent) pPrAttrs.push(`marL="${pxToEmu(paragraph.indent)}"`);
  // Numbered lists (buAutoNum, Arabic numerals) and bullets are mutually exclusive
  const bullet = paragraph.numbering
    ? '<a:buClrTx/><a:buSzPct val="100000"/><a:buFontTx/><a:buAutoNum type="arabicPeriod"/>'
    : paragraph.bullet
      ? '<a:buClrTx/><a:buSzPct val="100000"/><a:buFontTx/><a:buChar char="•"/>'
      : '';
  // a:spcPct is in 1/1000 of a percent (100000 = 100%); the model stores a multiplier
  const lnSpc = paragraph.lineSpacing
    ? `<a:lnSpc><a:spcPct val="${Math.round(paragraph.lineSpacing * 100000)}"/></a:lnSpc>`
    : '';
  // a:spcPts is in 1/100 pt while the model stores canvas px
  const spcBef = paragraph.spaceBefore
    ? `<a:spcBef><a:spcPts val="${Math.round(pxToPt(paragraph.spaceBefore) * 100)}"/></a:spcBef>`
    : '';
  const spcAft = paragraph.spaceAfter
    ? `<a:spcAft><a:spcPts val="${Math.round(pxToPt(paragraph.spaceAfter) * 100)}"/></a:spcAft>`
    : '';
  // Child order is fixed by CT_TextParagraphProperties (lnSpc → spcBef → spcAft → bullet …).
  // This used to be a `||` chain, so only the first non-empty child was ever written: a paragraph
  // with both line spacing and bullets lost the spacing, and a paragraph with spacing lost its list.
  const pPrChild = `${lnSpc}${spcBef}${spcAft}${bullet}`;
  const pPrAttrsText = pPrAttrs.length > 0 ? ` ${pPrAttrs.join(' ')}` : '';
  const pPr = pPrAttrs.length > 0 || pPrChild ? `<a:pPr${pPrAttrsText}>${pPrChild}</a:pPr>` : '';
  const runs = paragraph.runs.map((run) => runXml(run.text, run.style)).join('');
  return `<a:p>${pPr}${runs}</a:p>`;
}

function bodyXml(body: TextBody): string {
  const anchors = { top: 't', middle: 'ctr', bottom: 'b' } as const;
  const margins = body.margins ?? { left: 9, top: 5, right: 9, bottom: 5 };
  const wrap = body.wrap === false ? ' wrap="none"' : '';
  const anchor = ` anchor="${anchors[body.anchor ?? 'top']}"`;
  const vert = body.vert && body.vert !== 'horz' ? ` vert="${escapeXml(body.vert)}"` : '';
  const attrs = [
    `lIns="${pxToEmu(margins.left)}"`,
    `tIns="${pxToEmu(margins.top)}"`,
    `rIns="${pxToEmu(margins.right)}"`,
    `bIns="${pxToEmu(margins.bottom)}"`,
  ].join(' ');
  // a:normAutofit ("shrink text on overflow") is what the pptxgen channel writes for fit:'shrink';
  // using spAutoFit here made the same model mean "resize shape" on one channel and "shrink" on the other.
  // fontScale / lnSpcReduction are PowerPoint's precomputed shrink; dropping them on export made the
  // next open shrink the text again from 100 %.
  const autofitAttrs = [
    body.fontScale && body.fontScale !== 1
      ? `fontScale="${Math.round(body.fontScale * 100000)}"`
      : '',
    body.lineSpacingReduction
      ? `lnSpcReduction="${Math.round(body.lineSpacingReduction * 100000)}"`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  const autoFit =
    body.autoFit === 'autofit'
      ? `<a:normAutofit${autofitAttrs ? ` ${autofitAttrs}` : ''}/>`
      : '<a:noAutofit/>';
  return `<a:bodyPr ${attrs}${wrap}${anchor}${vert}>${autoFit}</a:bodyPr>`;
}

/** Shadow → a:outerShdw (inside spPr's effectLst) */
function outerShdwXml(shadow: ShadowStyle): string {
  const alpha = Math.round((shadow.opacity ?? 1) * ALPHA_UNIT);
  const dist = Math.round(Math.sqrt(shadow.offsetX ** 2 + shadow.offsetY ** 2) * EMU_PER_PX);
  // `dir` counts clockwise from 3 o'clock (ST_PositiveFixedAngle), like `a:lin@ang`
  const dir = Math.round((Math.atan2(shadow.offsetY, shadow.offsetX) * 60000 * 180) / Math.PI);
  return [
    `<a:outerShdw blurRad="${pxToEmu(shadow.blur)}" dist="${dist}" dir="${dir}" rotWithShape="0">`,
    `<a:srgbClr val="${hexOf(shadow.color)}"><a:alpha val="${alpha}"/></a:srgbClr>`,
    '</a:outerShdw>',
  ].join('');
}

/**
 * Inner shadow → a:innerShdw (P2-S3.3). Same polar `dist`/`dir` encoding as `a:outerShdw`, minus
 * `algn` / `rotWithShape`: the effect is clipped to the silhouette, so it cannot be aligned outside.
 */
function innerShdwXml(inner: InnerShadowStyle): string {
  const alpha = Math.round((inner.opacity ?? 1) * ALPHA_UNIT);
  const dist = Math.round(Math.sqrt(inner.offsetX ** 2 + inner.offsetY ** 2) * EMU_PER_PX);
  const dir = Math.round((Math.atan2(inner.offsetY, inner.offsetX) * 60000 * 180) / Math.PI);
  return [
    `<a:innerShdw blurRad="${pxToEmu(inner.blur)}" dist="${dist}" dir="${dir}">`,
    `<a:srgbClr val="${hexOf(inner.color)}"><a:alpha val="${alpha}"/></a:srgbClr>`,
    '</a:innerShdw>',
  ].join('');
}

function glowXml(glow: GlowStyle): string {
  const alpha = Math.round((glow.opacity ?? 1) * ALPHA_UNIT);
  return [
    `<a:glow rad="${pxToEmu(Math.max(0, glow.radius))}">`,
    `<a:srgbClr val="${hexOf(glow.color)}"><a:alpha val="${alpha}"/></a:srgbClr>`,
    '</a:glow>',
  ].join('');
}

/** `a:softEdge`: the silhouette fades out over `rad` (EMU, like every other effect length) */
function softEdgeXml(softEdge: SoftEdgeStyle): string {
  return `<a:softEdge rad="${pxToEmu(Math.max(0, softEdge.radius))}"/>`;
}

function hexOf(color: string): string {
  return color.replace(/^#/, '').toUpperCase();
}

/**
 * `a:effectLst` for an element. Child order is fixed by the schema
 * (blur → fillOverlay → glow → innerShdw → outerShdw → prstShdw → reflection → softEdge),
 * so glow has to come before the shadow even though the panel lists shadow first.
 */
function effectLstXml(element: {
  shadow?: ShadowStyle;
  glow?: GlowStyle;
  softEdge?: SoftEdgeStyle;
  innerShadow?: InnerShadowStyle;
}): string {
  const parts: string[] = [];
  if (element.glow) parts.push(glowXml(element.glow));
  // innerShdw sits between glow and outerShdw in the schema; swapping them makes PowerPoint drop
  // the whole effect list (the file still opens, which is why this needs a test)
  if (element.innerShadow) parts.push(innerShdwXml(element.innerShadow));
  if (element.shadow) parts.push(outerShdwXml(element.shadow));
  // softEdge is the last child the schema allows, after every shadow variant
  if (element.softEdge) parts.push(softEdgeXml(element.softEdge));
  return parts.length > 0 ? `<a:effectLst>${parts.join('')}</a:effectLst>` : '';
}

/**
 * Paint subtree of `a:spPr` (fill → line → effects, the schema order) for the pptxgen
 * post-processing patch (M2-2).
 *
 * pptxgenjs can express a solid fill and one outer shadow; everything else it would flatten, so the
 * post-processor re-paints those shapes with the exact serializers used by the hand-written channel —
 * one implementation, two writers.
 */
export function spPrPaintXml(
  element: ShapeElement | TextElement,
  relMap?: Map<string, string>,
): string {
  const opacity = element.opacity ?? 1;
  return [
    fillXml(element.fill, opacity, relMap),
    strokeXml(element.stroke, undefined, opacity),
    effectLstXml(element),
  ].join('');
}

/**
 * `p:bgPr` fill for the page background (also used by the post-processing patch for gradient /
 * pattern / picture backgrounds).
 *
 * `relMap` is required for a picture background: without the slide's image relationship `fillXml`
 * can only degrade to `a:noFill`, which is exactly how a picture background used to vanish on export.
 */
export function slideBackgroundPaintXml(
  background: SlideBackground | undefined,
  relMap?: Map<string, string>,
): string {
  const fill = normalizeBackground(background);
  return fill && fill.type !== 'none' ? fillXml(fill, 1, relMap) : '';
}

/** Full txBody (namespace-qualified: shapes/tables/image text boxes use different prefixes) */
export function textBodyXml(body: TextBody, prefix: 'p' | 'a'): string {
  const paragraphs = body.paragraphs.length > 0 ? body.paragraphs : [{ runs: [{ text: '' }] }];
  return `<${prefix}:txBody>${bodyXml(body)}<a:lstStyle/>${paragraphs.map(paragraphXml).join('')}</${prefix}:txBody>`;
}

function shapeXml(
  element: ShapeElement,
  body: TextBody | undefined,
  relMap?: Map<string, string>,
): string {
  const id = shapeIdFor(element.id);
  const parts = [
    `<p:nvSpPr>${cNvPrXml(element.id, id, element.name ?? `Shape ${id}`)}${cNvHolder('cNvSpPr', locksXml('spLocks', element.locked))}`,
    element.placeholder
      ? `<p:nvPr><p:ph type="${escapeXml(element.placeholder.kind)}"${element.placeholder.index ? ` idx="${escapeXml(element.placeholder.index)}"` : ''}/></p:nvPr>`
      : '<p:nvPr/>',
    '</p:nvSpPr>',
    `<p:spPr>${xfrmXml(element)}${geomXml(element.geom)}${fillXml(element.fill, element.opacity ?? 1, relMap)}${strokeXml(element.stroke, undefined, element.opacity ?? 1)}${effectLstXml(element)}</p:spPr>`,
  ];
  if (body) parts.push(textBodyXml(body, 'p'));
  return `<p:sp>${parts.join('')}</p:sp>`;
}

function textXml(element: TextElement, relMap?: Map<string, string>): string {
  const id = shapeIdFor(element.id);
  return [
    '<p:sp>',
    `<p:nvSpPr>${cNvPrXml(element.id, id, element.name ?? `Text ${id}`)}${cNvHolder('cNvSpPr', locksXml('spLocks', element.locked), 'txBox="1"')}`,
    element.placeholder
      ? `<p:nvPr><p:ph type="${escapeXml(element.placeholder.kind)}"${element.placeholder.index ? ` idx="${escapeXml(element.placeholder.index)}"` : ''}/></p:nvPr>`
      : '<p:nvPr/>',
    '</p:nvSpPr>',
    `<p:spPr>${xfrmXml(element)}${frameGeomXml(element.width, element.height, element.cornerRadius)}${fillXml(element.fill, element.opacity ?? 1, relMap)}${strokeXml(element.stroke, undefined, element.opacity ?? 1)}${effectLstXml(element)}</p:spPr>`,
    textBodyXml(element.body, 'p'),
    '</p:sp>',
  ].join('');
}

/** 把 -100~100 的调整值夹到合法区间并取整；缺省 / 非数字 = 0（原样） */
function clampAdjust(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.max(-100, Math.min(100, Math.round(value)));
}

/**
 * `p:pic` 的绘制参数。抽出来是因为两条通道要写同一份字节：
 * 手写通道直接生成 `p:pic`，pptxgen 通道则由 `paintPatch` 替换该图片的绘制子树（M3-1）。
 */
export type PicturePaintSource = Pick<
  ImageElement,
  | 'opacity'
  | 'adjust'
  | 'width'
  | 'height'
  | 'cornerRadius'
  | 'stroke'
  | 'shadow'
  | 'glow'
  | 'softEdge'
  | 'innerShadow'
>;

/**
 * Blip fill of a picture: crop (`a:srcRect`), transparency (`a:alphaModFix`) and
 * brightness/contrast (`a:lum`, after `alphaModFix` per CT_Blip).
 *
 * `wrapper` 决定前缀而不是随手写 `a:`：图片填充长在 `p:spPr` 里，名字是 `a:blipFill`；
 * 而 `p:pic` 的直接子元素按 schema 是 `p:blipFill`。写错前缀 PowerPoint 不会报错，而是把整张图
 * 当成损坏内容丢掉（打开后标题带 Repaired、图片消失），所以两处必须分开。
 */
export function imageBlipFillXml(
  element: Pick<PicturePaintSource, 'opacity' | 'adjust'>,
  crop: ImageElement['crop'],
  rId: string,
  wrapper: 'a' | 'p' = 'a',
): string {
  const srcRect = crop
    ? `<a:srcRect l="${Math.round(crop.left * 100000)}" t="${Math.round(crop.top * 100000)}" r="${Math.round(crop.right * 100000)}" b="${Math.round(crop.bottom * 100000)}"/>`
    : '';
  // Picture transparency is a:alphaModFix on the blip; without it a faded image exported opaque
  const opacity = Math.min(1, Math.max(0, element.opacity ?? 1));
  const alphaXml = opacity < 1 ? `<a:alphaModFix amt="${Math.round(opacity * 100000)}"/>` : '';
  // 亮度/对比度（M2-2）：a:lum 是 CT_Blip 的合法子元素，且排在 alphaModFix 之后
  const bright = clampAdjust(element.adjust?.brightness);
  const contrast = clampAdjust(element.adjust?.contrast);
  const lumXml =
    bright === 0 && contrast === 0 ? '' : `<a:lum bright="${bright}%" contrast="${contrast}%"/>`;
  return `<${wrapper}:blipFill rotWithShape="1"><a:blip r:embed="${rId}">${alphaXml}${lumXml}</a:blip>${srcRect}<a:stretch><a:fillRect/></a:stretch></${wrapper}:blipFill>`;
}

/** Outline (`a:ln`) + effects (`a:effectLst`) of a picture; the clip-shape form brings its own geometry */
export function imageOutlinePaintXml(element: PicturePaintSource): string {
  return [strokeXml(element.stroke), effectLstXml(element)].join('');
}

/**
 * Frame paint of a picture: rounding (`a:prstGeom`) → outline → effects.
 *
 * Shared with the pptxgen channel's `paintPatch`, so a picture frame cannot mean two different things
 * in the two writers (previously rounding/outline were forced to a plain rect and effects were lost).
 */
export function imageFramePaintXml(element: PicturePaintSource): string {
  return [
    frameGeomXml(element.width, element.height, element.cornerRadius),
    imageOutlinePaintXml(element),
  ].join('');
}

function imageXml(element: ImageElement, rId: string): string {
  const id = shapeIdFor(element.id);

  // 裁剪为形状：写成"形状 + 图片填充"，这是 PowerPoint 自己对这类图片的内部表示
  if (element.clipShape) {
    return [
      '<p:sp>',
      `<p:nvSpPr>${cNvPrXml(element.id, id, element.name ?? `Image ${id}`)}${cNvHolder('cNvSpPr', locksXml('spLocks', element.locked))}<p:nvPr/></p:nvSpPr>`,
      // spPr 子元素顺序：a:xfrm → a:prstGeom → 填充 → a:ln → a:effectLst
      `<p:spPr>${xfrmXml(element)}<a:prstGeom prst="${element.clipShape}"><a:avLst/></a:prstGeom>${imageBlipFillXml(element, element.crop, rId)}${imageOutlinePaintXml(element)}</p:spPr>`,
      '</p:sp>',
    ].join('');
  }

  return [
    '<p:pic>',
    `<p:nvPicPr>${cNvPrXml(element.id, id, element.name ?? `Image ${id}`)}${cNvHolder('cNvPicPr', locksXml('picLocks', element.locked, 'noChangeAspect="1"'))}<p:nvPr/></p:nvPicPr>`,
    imageBlipFillXml(element, element.crop, rId, 'p'),
    // A picture frame keeps its rounding, outline and effects (previously forced to a plain rect)
    `<p:spPr>${xfrmXml(element)}${imageFramePaintXml(element)}</p:spPr>`,
    '</p:pic>',
  ].join('');
}

/**
 * 无封面媒体用的兜底封面 id：1×1 透明 PNG，由 `export.ts` 写进 `ppt/media`。
 * `a:blipFill` 是 `p:pic` 的必需子元素，缺了 PowerPoint 会判定文件损坏。
 */
export const MEDIA_POSTER_FALLBACK_ID = '__slide_media_poster__';

/**
 * 视频 / 音频（M2-1）：PowerPoint 把媒体存成「`p:pic` + `a:videoFile`/`a:audioFile`」。
 *
 * - `a:videoFile r:link` 指向媒体关系（Type=`.../video`）；2010+ 还要 `p14:media r:embed`
 *   指向同一文件的 media 关系，这里用派生 id `<rId>-media`，由 `slideRelsXml` 补一条。
 * - `p:blipFill` 用封面图（或兜底透明 PNG），否则 p:pic 不合法。
 * - 自动播放要写 `p:timing` 的媒体节点；本轮只保证**点击播放**，时间线差异记在计划偏差里。
 */
function mediaXml(
  element: VideoElement | AudioElement,
  mediaRId: string,
  posterRId: string,
): string {
  const id = shapeIdFor(element.id);
  const isVideo = element.type === 'video';
  const fileTag = isVideo ? 'a:videoFile' : 'a:audioFile';
  const kindLabel = isVideo ? 'Video' : 'Audio';
  const name = escapeXml(element.name ?? `${kindLabel} ${id}`);
  return [
    '<p:pic>',
    `<p:nvPicPr><p:cNvPr id="${id}" name="${name}"><a:hlinkClick r:id="" action="ppaction://media"/></p:cNvPr>${cNvHolder('cNvPicPr', locksXml('picLocks', element.locked, 'noChangeAspect="1"'))}<p:nvPr><${fileTag} r:link="${mediaRId}"/><p:extLst><p:ext uri="{DAA4B4D4-6D71-4841-9C94-3DE7FCFB9230}"><p14:media xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" r:embed="${mediaRId}-media"/></p:ext></p:extLst></p:nvPr></p:nvPicPr>`,
    `<p:blipFill><a:blip r:embed="${posterRId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>`,
    // 媒体框固定矩形几何：旋转/翻转由 a:xfrm 承载
    `<p:spPr>${xfrmXml(element)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>`,
    '</p:pic>',
  ].join('');
}

function lineXml(element: LineElement): string {
  const first = element.points;
  const flipH = (first[2] ?? 0) < 0;
  const flipV = (first[3] ?? 0) < 0;
  const id = shapeIdFor(element.id);
  const startId = element.startCxn?.shapeId
    ? shapeIdByElement.get(element.startCxn.shapeId)
    : undefined;
  const endId = element.endCxn?.shapeId ? shapeIdByElement.get(element.endCxn.shapeId) : undefined;
  // CT_NonVisualConnectorProperties 的顺序是 cxnSpLocks → stCxn → endCxn → extLst：锁节点写到最后
  // 属于乱序，PowerPoint 同样会要求修复
  const cxnInner = `${locksXml('cxnSpLocks', element.locked)}${startId !== undefined ? `<a:stCxn id="${startId}" idx="${siteToOoxml(element.startCxn?.site)}"/>` : ''}${endId !== undefined ? `<a:endCxn id="${endId}" idx="${siteToOoxml(element.endCxn?.site)}"/>` : ''}`;
  const cxnPr = cNvHolder('cNvCxnSpPr', cxnInner);
  return [
    '<p:cxnSp>',
    `<p:nvCxnSpPr>${cNvPrXml(element.id, id, element.name ?? `Line ${id}`)}${cxnPr}<p:nvPr/></p:nvCxnSpPr>`,
    // Elbow routing is carried by the preset geometry: writing prst="line" always collapsed a
    // bent connector into a straight one
    `<p:spPr>${xfrmXml({ ...element, flipX: flipH, flipY: flipV })}<a:prstGeom prst="${element.route === 'elbow' ? 'bentConnector3' : 'line'}"><a:avLst/></a:prstGeom>${strokeXml(element.stroke ?? { color: '#000000', width: 1 }, { head: element.head, tail: element.tail }, element.opacity ?? 1)}</p:spPr>`,
    '</p:cxnSp>',
  ].join('');
}

/**
 * Cell borders (M2-3)：逐边输出，显式关掉的边写 `<a:noFill/>`。
 *
 * `a:tcPr` 的子元素顺序固定为 lnL → lnR → lnT → lnB，缺一个就少一条边；
 * 写 noFill 而不是省略，是因为省略表示"继承表格样式"，PowerPoint 会自己补一条线。
 *
 * 继承样式的表（`styleId` 有值）反过来：只写单元格显式声明的边，其余边整条省略 —— 否则烘焙出来的
 * 灰边框会盖掉表样式自己的边框（宽度、颜色都不对，见 M6-1）。
 */
function cellBordersXml(element: TableElement, cell: TableCell): string {
  const sides = [
    ['a:lnL', 'left'],
    ['a:lnR', 'right'],
    ['a:lnT', 'top'],
    ['a:lnB', 'bottom'],
  ] as const;
  const inherited = element.styleId !== undefined;
  return sides
    .map(([tag, side]) => {
      if (inherited && !(side in (cell.borders ?? {}))) return '';
      const color = edgeColorOf(element, cell, side);
      if (!color) return `<${tag}><a:noFill/></${tag}>`;
      return `<${tag} w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="${hexOf(color)}"/></a:solidFill><a:prstDash val="solid"/></${tag}>`;
    })
    .join('');
}

/** Cell background: a:solidFill must follow the four border elements inside a:tcPr */
function cellFillXml(fill: string | undefined): string {
  return fill ? `<a:solidFill><a:srgbClr val="${hexOf(fill)}"/></a:solidFill>` : '';
}

/**
 * 单元格正文。
 *
 * `runs` 优先（导入的混排富文本，例如一段里只有第一个词加粗）；否则按 `text` 拆行、套单元格级
 * 样式。继承样式的表不补默认字号/字色/加粗 —— 那些由表样式给（Medium Style 2 的 18pt、表头白字），
 * 写死反而会让 Page1 的 18pt 变成 12pt（M6-1）。
 */
function tableCellBody(element: TableElement, cell: TableCell, rowIndex: number): TextBody {
  const bake = element.styleId === undefined;
  const spec = tableStyleOf(element.style);
  const isHeader = bake && Boolean(element.headerRow) && rowIndex === 0;
  const base: RunStyle = bake
    ? {
        size: cell.size,
        bold: cell.bold ?? (isHeader ? spec.headerBold : undefined),
        color: cell.color ?? (isHeader ? spec.headerColor : spec.bodyColor),
      }
    : { size: cell.size, bold: cell.bold, color: cell.color };
  const paragraphs: Paragraph[] =
    cell.runs && cell.runs.length > 0
      ? [{ runs: cell.runs, align: cell.align }]
      : cell.text.split('\n').map((line) => ({
          runs: [{ text: line, style: base }],
          align: cell.align,
        }));
  return {
    paragraphs,
    anchor: cell.valign,
    wrap: true,
    autoFit: 'none',
    margins: { left: 5, top: 3, right: 5, bottom: 3 },
  };
}

/**
 * `<a:tbl>` 本体（两种通道共用：手写通道直接拼进 graphicFrame，pptxgen 通道在后处理里替换
 * pptxgenjs 写的那一份 —— 它给每格写死 12pt，还不认逐边边框）。
 */
export function tableBodyXml(element: TableElement): string {
  const rows = element.rows;
  const tableStyle = tableStyleOf(element.style);
  const inherited = element.styleId !== undefined;
  // CT_Table order: a:tblPr → a:tblGrid(a:gridCol*) → a:tr*
  const gridCols = `<a:tblGrid>${element.colWidths
    .map((width) => `<a:gridCol w="${pxToEmu(width)}"/>`)
    .join('')}</a:tblGrid>`;
  const rowsXml = rows
    .map((row, rowIndex) => {
      const height = element.rowHeights[rowIndex] ?? 32;
      const cells = row
        .map((cell) => {
          // Covered cell: OOXML requires the placeholder to remain, carrying hMerge/vMerge markers
          if (cell.covered) {
            const mergeAttr = cell.coveredBy === 'v' ? 'vMerge="1"' : 'hMerge="1"';
            return `<a:tc ${mergeAttr}><a:txBody><a:bodyPr/><a:lstStyle/><a:p/></a:txBody><a:tcPr/></a:tc>`;
          }
          // gridSpan / rowSpan are attributes of a:tc itself (not of tcPr) —
          // they used to be written on tcPr, so PowerPoint ignored the merge and it was lost on round-trip
          const tcAttrs = [
            cell.colSpan && cell.colSpan > 1 ? `gridSpan="${cell.colSpan}"` : '',
            cell.rowSpan && cell.rowSpan > 1 ? `rowSpan="${cell.rowSpan}"` : '',
          ]
            .filter(Boolean)
            .join(' ');
          const tcPrAttrs = [
            `anchor="${cell.valign === 'top' ? 't' : cell.valign === 'bottom' ? 'b' : 'ctr'}"`,
            'marL="68580" marR="68580" marT="34290" marB="34290"',
          ].join(' ');
          // 样式底色只在"自建表"里烘焙；继承样式的表让 PowerPoint 自己按样式着色
          const isHeader = Boolean(element.headerRow) && rowIndex === 0;
          const isBanded = Boolean(element.bandRow) && rowIndex % 2 === 1;
          const fill = inherited
            ? cell.fill
            : (cell.fill ??
              (isHeader
                ? tableStyle.headerFill
                : isBanded
                  ? tableStyle.bandFill
                  : tableStyle.bodyFill));
          // a:tcPr child order is fixed: lnL → lnR → lnT → lnB → fill properties. The cell fill used
          // to be dropped entirely, so every shaded cell turned transparent when exporting
          const tcPr = `<a:tcPr ${tcPrAttrs}>${cellBordersXml(element, cell)}${cellFillXml(fill)}</a:tcPr>`;
          return `<a:tc${tcAttrs ? ` ${tcAttrs}` : ''}>${textBodyXml(tableCellBody(element, cell, rowIndex), 'a')}${tcPr}</a:tc>`;
        })
        .join('');
      return `<a:tr h="${pxToEmu(height)}">${cells}</a:tr>`;
    })
    .join('');
  // Write header/banding from the element's own settings instead of hardcoding (otherwise imported table styles get overwritten);
  // a:tableStyleId 原样保留，内置表样式的表头填充/白字/边框宽度只能靠它
  const tblPrAttrs = `${element.headerRow ? ' firstRow="1"' : ''}${element.bandRow ? ' bandRow="1"' : ''}`;
  const styleIdXml =
    typeof element.styleId === 'string' && element.styleId
      ? `<a:tableStyleId>${escapeXml(element.styleId)}</a:tableStyleId>`
      : '';
  const tblPr = styleIdXml
    ? `<a:tblPr${tblPrAttrs}>${styleIdXml}</a:tblPr>`
    : `<a:tblPr${tblPrAttrs}/>`;
  return `<a:tbl>${tblPr}${gridCols}${rowsXml}</a:tbl>`;
}

function tableXml(element: TableElement): string {
  // Child order of nvGraphicFramePr: p:cNvPr → p:cNvGraphicFramePr → p:nvPr (a missing cNvPr makes parsers fail)
  const id = shapeIdFor(element.id);
  const graphicFrame = [
    '<p:graphicFrame>',
    `<p:nvGraphicFramePr>${cNvPrXml(element.id, id, element.name ?? `Table ${id}`)}${cNvHolder('cNvGraphicFramePr', locksXml('graphicFrameLocks', element.locked, 'noGrp="1"'))}<p:nvPr/></p:nvGraphicFramePr>`,
    xfrmXml(element, 'p:xfrm'),
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">',
    tableBodyXml(element),
    '</a:graphicData></a:graphic>',
    '</p:graphicFrame>',
  ].join('');
  return graphicFrame;
}

/**
 * Native chart: `p:graphicFrame` → `c:chart r:id`, pointing at a `ppt/charts/chartN.xml` part.
 *
 * PowerPoint edits the chart as data as long as that part and its embedded workbook exist; the legacy
 * channel had no chart writer of its own, so the parts come from pptxgenjs (`chartParts.ts`). When the
 * part could not be produced the caller leaves the rId out and `elementXml` falls back to the gray box.
 */
function chartGraphicFrameXml(element: ChartElement, rId: string): string {
  const id = shapeIdFor(element.id);
  return [
    '<p:graphicFrame>',
    `<p:nvGraphicFramePr>${cNvPrXml(element.id, id, element.name ?? `Chart ${id}`)}${cNvHolder('cNvGraphicFramePr', locksXml('graphicFrameLocks', element.locked, 'noGrp="1"'))}<p:nvPr/></p:nvGraphicFramePr>`,
    xfrmXml(element, 'p:xfrm'),
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">',
    `<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rId}"/>`,
    '</a:graphicData></a:graphic>',
    '</p:graphicFrame>',
  ].join('');
}

/**
 * Chart that got no `ppt/charts` part (generation failed, or it has no data) and formula (no channel
 * has a native formula object): a labelled box, so the object never silently disappears from the slide.
 */
function degradedObjectXml(element: ChartElement | FormulaElement): string {
  const pseudo: ShapeElement = {
    id: element.id,
    type: 'shape',
    x: element.x,
    y: element.y,
    width: element.width,
    height: element.height,
    rotation: element.rotation,
    geom: { kind: 'rect', prst: 'rect' },
    fill: { type: 'solid', color: '#F8FAFC' },
    stroke: { color: '#CBD5E1', width: 1 },
    body: {
      paragraphs: [
        {
          runs: [
            {
              text: element.type === 'chart' ? `Chart: ${element.chartType}` : element.latex,
              style:
                element.type === 'chart'
                  ? { size: 14, color: '#64748B' }
                  : {
                      size: element.fontSize ? element.fontSize / 2 : 18,
                      color: element.color,
                    },
            },
          ],
          align: 'center',
        },
      ],
      anchor: 'middle',
      wrap: true,
      autoFit: 'none',
      margins: { left: 8, top: 4, right: 8, bottom: 4 },
    },
  };
  return shapeXml(pseudo, pseudo.body);
}

/** One element → DrawingML (images need relMap to supply rIds) */
export function elementXml(element: SlideElement, relMap: Map<string, string>): string {
  switch (element.type) {
    case 'text':
      return textXml(element, relMap);
    case 'shape':
      return shapeXml(element, element.body, relMap);
    case 'image': {
      const rId = relMap.get(element.mediaId);
      if (!rId) return '';
      return imageXml(element, rId);
    }
    case 'video':
    case 'audio': {
      const rId = relMap.get(element.mediaId);
      if (!rId) return '';
      const posterId = element.type === 'video' ? element.posterMediaId : undefined;
      // 没有封面时用导出侧注入的兜底图；relMap 是手工构造的（单测）时退化成媒体本身，至少结构合法
      const posterRId =
        (posterId ? relMap.get(posterId) : undefined) ??
        relMap.get(MEDIA_POSTER_FALLBACK_ID) ??
        rId;
      return mediaXml(element, rId, posterRId);
    }
    case 'line':
      return lineXml(element);
    case 'table':
      return tableXml(element);
    case 'group': {
      const children = element.children.map((child) => elementXml(child, relMap)).join('');
      return [
        '<p:grpSp>',
        (() => {
          const gid = shapeIdFor(element.id);
          return `<p:nvGrpSpPr>${cNvPrXml(element.id, gid, element.name ?? `Group ${gid}`)}${cNvHolder('cNvGrpSpPr', locksXml('grpSpLocks', element.locked))}<p:nvPr/></p:nvGrpSpPr>`;
        })(),
        // Children are stored relative to the group origin, so the sub-coordinate system starts at (0,0) and spans the group's own size;
        // chExt then equals ext and the scale is 1, so children land in the right page position when written back.
        `<p:grpSpPr><a:xfrm><a:off x="${pxToEmu(element.x)}" y="${pxToEmu(element.y)}"/><a:ext cx="${pxToEmu(element.width)}" cy="${pxToEmu(element.height)}"/><a:chOff x="0" y="0"/><a:chExt cx="${pxToEmu(element.width)}" cy="${pxToEmu(element.height)}"/></a:xfrm></p:grpSpPr>`,
        children,
        '</p:grpSp>',
      ].join('');
    }
    case 'placeholder': {
      // Export placeholder boxes as a gray rect + caption so content isn't lost
      const pseudo: ShapeElement = {
        id: element.id,
        type: 'shape',
        x: element.x,
        y: element.y,
        width: element.width,
        height: element.height,
        rotation: element.rotation,
        geom: { kind: 'rect', prst: 'rect' },
        fill: { type: 'solid', color: '#F1F5F9' },
        stroke: { color: '#94A3B8', width: 1, dash: [6, 4] },
        body: {
          paragraphs: [
            {
              runs: [{ text: element.label, style: { size: 14, color: '#64748B' } }],
              align: 'center',
            },
          ],
          anchor: 'middle',
          wrap: true,
          autoFit: 'none',
          margins: { left: 8, top: 4, right: 8, bottom: 4 },
        },
      };
      return shapeXml(pseudo, pseudo.body);
    }
    case 'chart': {
      const rId = relMap.get(chartRelKey(element.id));
      if (rId) return chartGraphicFrameXml(element, rId);
      return degradedObjectXml(element);
    }
    case 'formula':
      return degradedObjectXml(element);
    case 'icon': {
      // M4-2：图标由 `export.ts` 预先栅格化成 PNG 入包；拿不到就退化为带文案的占位框（不再凭空消失）
      const rId = relMap?.get(iconMediaId(iconElementKey(element)));
      if (!rId) {
        const pseudo: ShapeElement = {
          id: element.id,
          type: 'shape',
          x: element.x,
          y: element.y,
          width: element.width,
          height: element.height,
          rotation: element.rotation,
          geom: { kind: 'rect', prst: 'rect' },
          fill: { type: 'solid', color: '#F1F5F9' },
          stroke: { color: '#94A3B8', width: 1, dash: [6, 4] },
          body: {
            paragraphs: [
              {
                runs: [{ text: `Icon: ${element.iconId}`, style: { size: 12, color: '#64748B' } }],
                align: 'center',
              },
            ],
            anchor: 'middle',
            wrap: true,
            autoFit: 'none',
            margins: { left: 4, top: 2, right: 4, bottom: 2 },
          },
        };
        return shapeXml(pseudo, pseudo.body);
      }
      return iconXml(element, rId);
    }
    default:
      return '';
  }
}

/** 栅格化后的图标就是一张图片：同一个 `p:pic` 骨架，只是 blip 指向注入进来的关系 */
function iconXml(element: IconElement, rId: string): string {
  const id = shapeIdFor(element.id);
  return [
    '<p:pic>',
    `<p:nvPicPr>${cNvPrXml(element.id, id, element.name ?? `Icon ${id}`)}<p:cNvPicPr>${locksXml('picLocks', element.locked, 'noChangeAspect="1"')}</p:cNvPicPr><p:nvPr/></p:nvPicPr>`,
    imageBlipFillXml({ opacity: element.opacity }, undefined, rId, 'p'),
    // 图标固定矩形框；效果（阴影/光晕等）沿用与图片同一套 a:effectLst
    `<p:spPr>${xfrmXml(element)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${effectLstXml(element)}</p:spPr>`,
    '</p:pic>',
  ].join('');
}

const SLIDE_NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

/** Reserve cNvPr ids up-front so a connector can reference a shape that is written later. */
function reserveShapeIds(elements: SlideElement[]): void {
  for (const element of elements) {
    shapeIdFor(element.id);
    if (element.type === 'group') reserveShapeIds(element.children);
  }
}

/** Per-slide motion: transition (≤1) + entrance animations (P2-5) */
export interface SlideMotion {
  transition?: SlideTransition;
  animations?: readonly AnimationStep[];
}

/** Assemble the full slide XML. `hidden` writes `p:sld@show="0"` (M2-4). */
export function slideXml(
  elements: SlideElement[],
  relMap: Map<string, string>,
  background?: SlideBackground,
  motion?: SlideMotion,
  hidden = false,
): string {
  reserveShapeIds(elements);
  const body = elements.map((element) => elementXml(element, relMap)).join('');
  // Backgrounds support solid, gradient, pattern and picture fills; old solid-color strings are
  // normalized here. Picture fills need `relMap` (the slide's image relationships).
  const fill = normalizeBackground(background);
  const bg =
    fill && fill.type !== 'none'
      ? `<p:bg><p:bgPr>${fillXml(fill, 1, relMap)}<a:effectLst/></p:bgPr></p:bg>`
      : '';
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<p:sld ${SLIDE_NS}${hidden ? ' show="0"' : ''}>`,
    '<p:cSld>',
    bg,
    '<p:spTree>',
    '<p:nvGrpSpPr><p:cNvPr id="1" name="Group 1"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>',
    '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>',
    body,
    '</p:spTree>',
    '</p:cSld>',
    '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>',
    // CT_Slide 的子元素顺序固定：cSld → clrMapOvr → transition → timing → extLst
    transitionXml(motion?.transition),
    timingXml(motion?.animations),
    '</p:sld>',
  ].join('');
}

/** Slide rels: layout rId1 + the media used */
/** 媒体关系类型：视频/音频必须用各自的 Type，否则 PowerPoint 不把它们当媒体 */
const MEDIA_REL_TYPES = {
  image: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
  video: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/video',
  audio: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/audio',
} as const;

export const CHART_REL_TYPE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart';

export const HYPERLINK_REL_TYPE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink';
export const SLIDE_REL_TYPE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide';

/**
 * Slide relationships.
 *
 * @param mediaRels  部件关系：媒体（`ppt/media/*`）与图表（`ppt/charts/*`），rIds start at rId2, allocated by relMapFor
 * @param layoutIndex Index of the layout this slide references (multi-layout exports can't all point at slideLayout1)
 * @param notes      Notes relationship; the caller guarantees its rId doesn't clash with media
 * @param links      M2-6 动作关系：外部链接（TargetMode=External）或内部跳转（指向 ../slides/slideN.xml）
 */
export function slideRelsXml(
  mediaRels: { rId: string; target: string; type?: 'image' | 'video' | 'audio' | 'chart' }[],
  layoutIndex = 0,
  notes: { rId: string; target: string } | null = null,
  links: { rId: string; target: string; slide?: boolean }[] = [],
): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout${layoutIndex + 1}.xml"/>`,
    notes
      ? `<Relationship Id="${notes.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/${notes.target}"/>`
      : '',
    links
      .map((link) =>
        link.slide
          ? `<Relationship Id="${link.rId}" Type="${SLIDE_REL_TYPE}" Target="../slides/${link.target}"/>`
          : `<Relationship Id="${link.rId}" Type="${HYPERLINK_REL_TYPE}" Target="${escapeXml(link.target)}" TargetMode="External"/>`,
      )
      .join(''),
    mediaRels
      .map((rel) => {
        const type = rel.type ?? 'image';
        // 图表部件在 `ppt/charts/`，也没有 2010 的 media 伴生关系
        if (type === 'chart') {
          return `<Relationship Id="${rel.rId}" Type="${CHART_REL_TYPE}" Target="../charts/${rel.target}"/>`;
        }
        const primary = `<Relationship Id="${rel.rId}" Type="${MEDIA_REL_TYPES[type]}" Target="../media/${rel.target}"/>`;
        // 音视频还要一条 2010 的 media 关系，供 p14:media 引用（与 videoFile/audioFile 同一文件）
        if (type === 'image') return primary;
        return `${primary}<Relationship Id="${rel.rId}-media" Type="http://schemas.microsoft.com/office/2007/relationships/media" Target="../media/${rel.target}"/>`;
      })
      .join(''),
    '</Relationships>',
  ].join('');
}

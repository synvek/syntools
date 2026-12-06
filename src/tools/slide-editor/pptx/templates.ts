import { pxToEmu } from '../../../core/drawing/geometry';
import type { SlideDoc, SlideTheme } from '../model/types';
import { sectionExtLstXml } from './sections';

/**
 * Hand-written OOXML output (no new dependencies): the fixed skeleton of the pptx package lives here.
 *
 * Note: PowerPoint is extremely strict about DrawingML **child element order**; a wrong order triggers
 * "PowerPoint found a problem with content", so every template follows the schema's CT_ sequence.
 */

export const CONTENT_TYPE_DEFAULTS: Record<string, string> = {
  rels: 'application/vnd.openxmlformats-package.relationships+xml',
  xml: 'application/xml',
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
  // M2-1 媒体：缺了 Default 时 PowerPoint 打开会报"内容有问题"
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
};

const APP = 'application/vnd.openxmlformats-officedocument.presentationml';

const XMLNS = {
  presentationml: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  drawingml: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  relationships: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  packageRelationships: 'http://schemas.openxmlformats.org/package/2006/relationships',
  slideMaster: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  // Sections (P2-S6) need the 2010 extension namespace plus the compatibility marker
  presentationml2010: 'http://schemas.microsoft.com/office/powerpoint/2010/main',
  markupCompatibility: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
};

export const SLIDE_MASTER_TYPE = `${APP}.slideMaster+xml`;
export const SLIDE_LAYOUT_TYPE = `${APP}.slideLayout+xml`;
export const SLIDE_TYPE = `${APP}.slide+xml`;
// 注意：主题部件的内容类型里**没有** `presentationml` 段（ECMA-376 §13.2.4）。
// 写成 `presentationml.theme+xml` 时 PowerPoint 认不出这是主题，母版就等于没有主题，只能"修复"重建。
export const THEME_TYPE = 'application/vnd.openxmlformats-officedocument.theme+xml';
export const PRESENTATION_TYPE = `${APP}.presentation.main+xml`;
export const NOTES_SLIDE_TYPE = `${APP}.notesSlide+xml`;
export const CORE_PROPERTIES_TYPE = 'application/vnd.openxmlformats-package.core-properties+xml';
export const EXTENDED_PROPERTIES_TYPE =
  'application/vnd.openxmlformats-officedocument.extended-properties+xml';

export const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** packageRelationships root element declaration */
export function rootRels(): string {
  return [
    XML_DECLARATION,
    `<Relationships xmlns="${XMLNS.packageRelationships}">`,
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>',
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>',
    '</Relationships>',
  ].join('');
}

/**
 * Speaker notes part (ppt/notesSlides/notesSlideN.xml).
 * Structure: p:notes → p:cSld → p:spTree, with the notes body in the type="body" idx="1" placeholder.
 */
export function notesSlideXml(text: string): string {
  const paragraphs = text.split('\n');
  const body = paragraphs
    .map(
      (line) =>
        `<a:p><a:r><a:rPr lang="en-US" dirty="0"/><a:t>${escapeXml(line)}</a:t></a:r></a:p>`,
    )
    .join('');
  return [
    XML_DECLARATION,
    `<p:notes xmlns:a="${XMLNS.drawingml}" xmlns:r="${XMLNS.relationships}" xmlns:p="${XMLNS.presentationml}">`,
    '<p:cSld>',
    '<p:spTree>',
    '<p:nvGrpSpPr><p:cNvPr id="1" name="Group 1"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>',
    '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>',
    '<p:sp>',
    '<p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>',
    '<p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>',
    '<p:spPr/>',
    `<p:txBody><a:bodyPr/><a:lstStyle/>${body}</p:txBody>`,
    '</p:sp>',
    '</p:spTree>',
    '</p:cSld>',
    '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>',
    '</p:notes>',
  ].join('');
}

/** Rels of the notes part: must point back to the owning slide */
export function notesSlideRels(slideNumber: number): string {
  return [
    XML_DECLARATION,
    `<Relationships xmlns="${XMLNS.packageRelationships}">`,
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${slideNumber}.xml"/>`,
    '</Relationships>',
  ].join('');
}

export function contentTypes(
  doc: SlideDoc,
  layoutCount = 1,
  masterCount = 1,
  notesSlideNumbers: number[] = [],
): string {
  const extensions = new Set<string>(
    Object.keys(CONTENT_TYPE_DEFAULTS).filter((k) => k !== 'rels' && k !== 'xml'),
  );
  const parts = [
    XML_DECLARATION,
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`,
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
  ];
  for (const ext of extensions) {
    parts.push(`<Default Extension="${ext}" ContentType="${CONTENT_TYPE_DEFAULTS[ext]}"/>`);
  }
  parts.push(`<Override PartName="/ppt/presentation.xml" ContentType="${PRESENTATION_TYPE}"/>`);
  // 主题是"一母版一份"：多套母版共用一个主题部件时，PowerPoint 存盘会把它们拆成 theme1/theme2…
  for (let index = 0; index < Math.max(1, masterCount); index += 1) {
    parts.push(
      `<Override PartName="/ppt/theme/theme${index + 1}.xml" ContentType="${THEME_TYPE}"/>`,
    );
  }
  for (let index = 0; index < Math.max(1, masterCount); index += 1) {
    parts.push(
      `<Override PartName="/ppt/slideMasters/slideMaster${index + 1}.xml" ContentType="${SLIDE_MASTER_TYPE}"/>`,
    );
  }
  for (let index = 0; index < Math.max(1, layoutCount); index += 1) {
    parts.push(
      `<Override PartName="/ppt/slideLayouts/slideLayout${index + 1}.xml" ContentType="${SLIDE_LAYOUT_TYPE}"/>`,
    );
  }
  doc.slides.forEach((_, index) => {
    parts.push(
      `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="${SLIDE_TYPE}"/>`,
    );
  });
  for (const number of notesSlideNumbers) {
    parts.push(
      `<Override PartName="/ppt/notesSlides/notesSlide${number}.xml" ContentType="${NOTES_SLIDE_TYPE}"/>`,
    );
  }
  // docProps 不声明时落回 Default 的 `application/xml`，PowerPoint 会当成"非文档属性部件"重写
  parts.push(`<Override PartName="/docProps/core.xml" ContentType="${CORE_PROPERTIES_TYPE}"/>`);
  parts.push(`<Override PartName="/docProps/app.xml" ContentType="${EXTENDED_PROPERTIES_TYPE}"/>`);
  parts.push('</Types>');
  return parts.join('');
}

export function presentationXml(slideCount: number, doc: SlideDoc, masterCount = 1): string {
  const masters = Math.max(1, masterCount);
  // One id per slide, shared by `p:sldIdLst` and the section list (they must reference the same ids)
  const slideIds = Array.from({ length: slideCount }, (_, index) => 256 + index);
  // Sections (P2-S6): `p:extLst` is the last child of `p:presentation`, so it goes after `p:notesSz`
  const sectionExt = sectionExtLstXml(doc, slideIds);
  const sectionNs = sectionExt
    ? ` xmlns:mc="${XMLNS.markupCompatibility}" xmlns:p14="${XMLNS.presentationml2010}" mc:Ignorable="p14"`
    : '';
  return [
    XML_DECLARATION,
    `<p:presentation xmlns:a="${XMLNS.drawingml}" xmlns:r="${XMLNS.relationships}" xmlns:p="${XMLNS.presentationml}"${sectionNs} saveSubsetFonts="true">`,
    '<p:sldMasterIdLst>',
    Array.from(
      { length: masters },
      (_, index) => `<p:sldMasterId id="${SLD_ID_BASE + index}" r:id="rId${index + 1}"/>`,
    ).join(''),
    '</p:sldMasterIdLst>',
    '<p:sldIdLst>',
    slideIds.map((id, index) => `<p:sldId id="${id}" r:id="rId${masters + 1 + index}"/>`).join(''),
    '</p:sldIdLst>',
    `<p:sldSz cx="${pxToEmu(doc.width)}" cy="${pxToEmu(doc.height)}"/>`,
    '<p:notesSz cx="6858000" cy="9144000"/>',
    sectionExt,
    '</p:presentation>',
  ].join('');
}

export function presentationRels(slideCount: number, masterCount = 1): string {
  const masters = Math.max(1, masterCount);
  const lines = [
    XML_DECLARATION,
    `<Relationships xmlns="${XMLNS.packageRelationships}">`,
    Array.from(
      { length: masters },
      (_, index) =>
        `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster${index + 1}.xml"/>`,
    ).join(''),
  ];
  for (let index = 0; index < slideCount; index += 1) {
    lines.push(
      `<Relationship Id="rId${masters + 1 + index}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${index + 1}.xml"/>`,
    );
  }
  lines.push('</Relationships>');
  return lines.join('');
}

/** `p:sldMasterId/@id` / `p:sldLayoutId/@id` 的下界（ST_SlideMasterId / ST_SlideLayoutId） */
export const SLD_ID_BASE = 2147483648;
/** `p:sldLayoutId/@id` 的第一个合法值（单母版时的起点） */
export const SLD_LAYOUT_ID_BASE = SLD_ID_BASE + 1;

/**
 * `p:sldLayoutId/@id` 的起点：母版 id 与版式 id **共用同一编号空间**，PowerPoint 按「下一个未占用」
 * 取号。母版占掉 `2147483648..2147483648+masterCount-1` 后，版式必须从其后起算，
 * 否则第二套母版的 `sldMasterId` 会和第一套母版的 `sldLayoutId` 撞号，PowerPoint 一打开就"修复"。
 */
export function slideLayoutIdBase(masterCount = 1): number {
  return SLD_ID_BASE + Math.max(1, masterCount);
}

/**
 * Master. `extraShapes` is the DrawingML of master elements to write into spTree (generated by the
 * caller via elementXml), placed here rather than importing write.ts to avoid a templates ↔ write cycle.
 *
 * `layoutIdBase` 由调用方按「全局已用版式数」递增传入：`p:sldLayoutId/@id` 在整份演示文稿里必须唯一，
 * 每套母版都从 2147483649 重新起算会让第二套母版与第一套撞 id，PowerPoint 只能靠"修复"重编号。
 */
export function slideMasterXml(
  layoutCount = 1,
  extraShapes = '',
  layoutIdBase = SLD_LAYOUT_ID_BASE,
): string {
  // 0 表示这套母版名下没有版式：`p:sldLayoutIdLst` 在 schema 里可选，写了空表反而不合法
  const relIds = Array.from({ length: Math.max(0, layoutCount) }, (_, index) => `rId${index + 1}`);
  return [
    XML_DECLARATION,
    `<p:sldMaster xmlns:a="${XMLNS.drawingml}" xmlns:r="${XMLNS.relationships}" xmlns:p="${XMLNS.presentationml}">`,
    '<p:cSld>',
    '<p:spTree>',
    '<p:nvGrpSpPr><p:cNvPr id="1" name="Group 1"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>',
    '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>',
    extraShapes,
    '</p:spTree>',
    '</p:cSld>',
    // CT_SlideMaster: cSld → clrMap → sldLayoutIdLst。clrMap 一旦被写进 p:cSld（spTree 之后），
    // 整个包就不合 schema，PowerPoint 打开时一律提示"需要修复"（open 后标题带 Repaired）
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>',
    relIds.length > 0 ? '<p:sldLayoutIdLst>' : '',
    relIds
      .map((rId, index) => `<p:sldLayoutId id="${layoutIdBase + index}" r:id="${rId}"/>`)
      .join(''),
    relIds.length > 0 ? '</p:sldLayoutIdLst>' : '',
    '</p:sldMaster>',
  ].join('');
}

/**
 * Master rels: layouts in order, then the theme (the theme rId must come after every layout).
 *
 * `layoutParts` 是要挂在这套母版下的版式部件名（如 `slideLayout3.xml`）——只列它自己名下的版式：
 * 把别的母版的版式也列进来，会让两个 `p:sldMaster` 同时认领同一个版式，PowerPoint 只能"修复"。
 */
export function slideMasterRels(
  layoutParts: string[],
  links: { rId: string; target: string }[] = [],
  themeIndex = 1,
): string {
  const layouts = layoutParts.map(
    (part, index) =>
      `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/${part}"/>`,
  );
  return [
    XML_DECLARATION,
    `<Relationships xmlns="${XMLNS.packageRelationships}">`,
    ...layouts,
    `<Relationship Id="rId${layoutParts.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme${Math.max(1, themeIndex)}.xml"/>`,
    ...links.map(
      (link) =>
        `<Relationship Id="${link.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(link.target)}" TargetMode="External"/>`,
    ),
    '</Relationships>',
  ].join('');
}

/** Blank layout: only an intrinsic spTree, placeholders are carried by the slide itself */
/** Layout. `extraShapes` is the DrawingML of layout elements to write into spTree */
export function slideLayoutXml(name: string, type: string, extraShapes = ''): string {
  return [
    XML_DECLARATION,
    `<p:sldLayout xmlns:a="${XMLNS.drawingml}" xmlns:r="${XMLNS.relationships}" xmlns:p="${XMLNS.presentationml}" type="${type}" preserve="1">`,
    '<p:cSld name="' + escapeXml(name) + '">',
    '<p:spTree>',
    '<p:nvGrpSpPr><p:cNvPr id="1" name="Group 1"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>',
    '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>',
    extraShapes,
    '</p:spTree>',
    '</p:cSld>',
    '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>',
    '</p:sldLayout>',
  ].join('');
}

export function slideLayoutRels(
  masterIndex = 0,
  links: { rId: string; target: string }[] = [],
): string {
  return [
    XML_DECLARATION,
    `<Relationships xmlns="${XMLNS.packageRelationships}">`,
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster${masterIndex + 1}.xml"/>`,
    ...links.map(
      (link) =>
        `<Relationship Id="${link.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(link.target)}" TargetMode="External"/>`,
    ),
    '</Relationships>',
  ].join('');
}

const SCHEME_ORDER = [
  'dk1',
  'lt1',
  'dk2',
  'lt2',
  'accent1',
  'accent2',
  'accent3',
  'accent4',
  'accent5',
  'accent6',
  'hlink',
  'folHlink',
];

function themeColorEntries(theme: SlideTheme): string {
  return SCHEME_ORDER.map((key) => {
    const color = theme.colors[key] ?? '#000000';
    return `<a:${key}><a:srgbClr val="${color.replace(/^#/, '').toUpperCase()}"/></a:${key}>`;
  }).join('');
}

function fontScheme(theme: SlideTheme): string {
  const fontXml = (fonts: { latin: string; ea?: string; cs?: string }) =>
    `<a:latin typeface="${escapeXml(fonts.latin)}"/><a:ea typeface="${escapeXml(fonts.ea ?? fonts.latin)}"/><a:cs typeface="${escapeXml(fonts.cs ?? fonts.latin)}"/>`;
  return [
    `<a:fontScheme name="${escapeXml(theme.name)}">`,
    `<a:majorFont>${fontXml(theme.majorFont)}</a:majorFont>`,
    `<a:minorFont>${fontXml(theme.minorFont)}</a:minorFont>`,
    '</a:fontScheme>',
  ].join('');
}

/** Minimal usable theme: color scheme + font scheme + three format scheme entries */
export function themeXml(theme: SlideTheme): string {
  return [
    XML_DECLARATION,
    `<a:theme xmlns:a="${XMLNS.drawingml}" name="${escapeXml(theme.name)}">`,
    '<a:themeElements>',
    `<a:clrScheme name="${escapeXml(theme.name)}">${themeColorEntries(theme)}</a:clrScheme>`,
    fontScheme(theme),
    '<a:fmtScheme name="Office">',
    '<a:fillStyleLst>',
    '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>',
    '<a:solidFill><a:schemeClr val="phClr"><a:tint val="95000"/><a:shade val="80000"/></a:schemeClr></a:solidFill>',
    '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>',
    '</a:fillStyleLst>',
    '<a:lnStyleLst>',
    '<a:ln w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>',
    '<a:ln w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>',
    '<a:ln w="19050" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>',
    '</a:lnStyleLst>',
    '<a:effectStyleLst>',
    '<a:effectStyle><a:effectLst/></a:effectStyle>',
    '<a:effectStyle><a:effectLst/></a:effectStyle>',
    '<a:effectStyle><a:effectLst/></a:effectStyle>',
    '</a:effectStyleLst>',
    '<a:bgFillStyleLst>',
    '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>',
    '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>',
    '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>',
    '</a:bgFillStyleLst>',
    '</a:fmtScheme>',
    '</a:themeElements>',
    '<a:objectDefaults/><a:extraClrSchemeLst/>',
    '</a:theme>',
  ].join('');
}

export function coreXml(title: string): string {
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  return [
    XML_DECLARATION,
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    `<dc:title>${escapeXml(title)}</dc:title>`,
    '<dc:creator>SynTools</dc:creator>',
    '<cp:lastModifiedBy>SynTools</cp:lastModifiedBy>',
    `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>`,
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>`,
    '</cp:coreProperties>',
  ].join('');
}

export function appXml(slideCount: number, title: string): string {
  return [
    XML_DECLARATION,
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">',
    '<Application>SynTools</Application>',
    '<Company>SynTools</Company>',
    `<Slides>${slideCount}</Slides>`,
    `<TitlesOfParts><vt:vector size="1" baseType="lpstr"><vt:lpstr>${escapeXml(title)}</vt:lpstr></vt:vector></TitlesOfParts>`,
    '</Properties>',
  ].join('');
}

export { XMLNS };

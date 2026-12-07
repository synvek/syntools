import { pxToEmu } from '../../../core/drawing/geometry';
import type { SlideDoc, SlideTheme } from '../model/types';
import { sectionExtXml } from './sections';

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
  // 图表数据源（`ppt/charts/*` 的 `c:externalData` 指向内嵌工作簿）
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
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
export const NOTES_MASTER_TYPE = `${APP}.notesMaster+xml`;
export const PRES_PROPS_TYPE = `${APP}.presProps+xml`;
export const VIEW_PROPS_TYPE = `${APP}.viewProps+xml`;
export const TABLE_STYLES_TYPE = `${APP}.tableStyles+xml`;
export const CHART_TYPE = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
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

/**
 * Rels of the notes part: back to the owning slide, and to the notes master when the package has one
 * (PowerPoint 靠这条关系把备注页挂到备注母版上；缺了它另存时每页都会被补一条)。
 */
export function notesSlideRels(slideNumber: number, hasNotesMaster = false): string {
  const lines = [XML_DECLARATION, `<Relationships xmlns="${XMLNS.packageRelationships}">`];
  const slideId = hasNotesMaster ? 'rId2' : 'rId1';
  if (hasNotesMaster) {
    lines.push(
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="../notesMasters/notesMaster1.xml"/>',
    );
  }
  lines.push(
    `<Relationship Id="${slideId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${slideNumber}.xml"/>`,
  );
  lines.push('</Relationships>');
  return lines.join('');
}

/** Which optional skeleton parts this package actually carries */
export interface SkeletonParts {
  notesMaster?: boolean;
  presProps?: boolean;
  viewProps?: boolean;
  tableStyles?: boolean;
  /**
   * 实际写进包的媒体扩展名。给了就只声明这些 `Default`（PowerPoint 存盘会把没用到的裁掉，
   * 全量声明在逐部件对比里是纯噪声）；不给则保持全量，兼容不关心媒体的调用方。
   */
  mediaExtensions?: string[];
  /**
   * 手写通道写出的原生图表个数。pptxgenjs 生成图表部件 + 内嵌工作簿后并进包，
   * 这里只负责补 `[Content_Types].xml` 里每个图表部件的 `Override`。
   */
  chartCount?: number;
}

/**
 * Notes master (`ppt/notesMasters/notesMaster1.xml`).
 *
 * 备注页可以没有母版就打开，但 PowerPoint 会在存盘时自己造一个（连同再造一份主题），
 * 逐部件对比因此永远对不上。CT_NotesMaster 的顺序是 cSld → clrMap → notesStyle? → extLst?；
 * 母版里的 body 占位符 `idx="1"` 要和 `notesSlideXml` 的 body 对上，否则备注文字不继承版式。
 */
export function notesMasterXml(): string {
  const levels = Array.from({ length: 9 }, (_, index) => {
    const level = index + 1;
    return [
      `<a:lvl${level}pPr marL="${457200 * index}" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1">`,
      '<a:defRPr sz="1200" kern="1200">',
      '<a:solidFill><a:schemeClr val="tx1"/></a:solidFill>',
      '<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/>',
      '</a:defRPr>',
      `</a:lvl${level}pPr>`,
    ].join('');
  }).join('');
  return [
    XML_DECLARATION,
    `<p:notesMaster xmlns:a="${XMLNS.drawingml}" xmlns:r="${XMLNS.relationships}" xmlns:p="${XMLNS.presentationml}">`,
    '<p:cSld>',
    '<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>',
    '<p:spTree>',
    '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>',
    '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>',
    // 幻灯片缩略图占位符（无文本，所以不带 txBody）
    '<p:sp>',
    '<p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/>',
    '<p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr>',
    '<p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr>',
    '<p:spPr><a:xfrm><a:off x="381000" y="685800"/><a:ext cx="6096000" cy="3429000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>',
    '</p:sp>',
    // 备注正文占位符：idx=1 与 notesSlide 的 body idx 对应
    '<p:sp>',
    '<p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/>',
    '<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>',
    '<p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>',
    '<p:spPr><a:xfrm><a:off x="381000" y="4343400"/><a:ext cx="6096000" cy="2857500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>',
    '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody>',
    '</p:sp>',
    '</p:spTree>',
    '</p:cSld>',
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>',
    `<p:notesStyle>${levels}</p:notesStyle>`,
    '</p:notesMaster>',
  ].join('');
}

/** Rels of the notes master: its own theme part (a theme may not be shared between masters) */
export function notesMasterRels(themeIndex = 1): string {
  return [
    XML_DECLARATION,
    `<Relationships xmlns="${XMLNS.packageRelationships}">`,
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme${Math.max(1, themeIndex)}.xml"/>`,
    '</Relationships>',
  ].join('');
}

/**
 * `ppt/presProps.xml`：PowerPoint 每次存盘都会带上这三个扩展（放弃图片编辑数据 / 默认 DPI / 图表引用方式），
 * 内容本身不参与渲染，但部件缺失时它会在另存时补一个，造成逐部件差异。
 */
export function presPropsXml(): string {
  return [
    XML_DECLARATION,
    `<p:presentationPr xmlns:a="${XMLNS.drawingml}" xmlns:r="${XMLNS.relationships}" xmlns:p="${XMLNS.presentationml}">`,
    '<p:extLst>',
    '<p:ext uri="{E76CE94A-603C-4142-B9EB-6D1370010A27}">',
    `<p14:discardImageEditData xmlns:p14="${XMLNS.presentationml2010}" val="0"/>`,
    '</p:ext>',
    '<p:ext uri="{D31A062A-798A-4329-ABDD-BBA856620510}">',
    `<p14:defaultImageDpi xmlns:p14="${XMLNS.presentationml2010}" val="220"/>`,
    '</p:ext>',
    '<p:ext uri="{FD5EFAAD-0ECE-453E-9831-46B23BE46B34}">',
    '<p15:chartTrackingRefBased xmlns:p15="http://schemas.microsoft.com/office/powerpoint/2012/main" val="0"/>',
    '</p:ext>',
    '</p:extLst>',
    '</p:presentationPr>',
  ].join('');
}

/** `ppt/viewProps.xml`：编辑视图状态（缩放/网格），纯 UI 数据，缺了 PowerPoint 也会补一个 */
export function viewPropsXml(): string {
  return [
    XML_DECLARATION,
    `<p:viewPr xmlns:a="${XMLNS.drawingml}" xmlns:r="${XMLNS.relationships}" xmlns:p="${XMLNS.presentationml}">`,
    '<p:normalViewPr><p:restoredLeft sz="15611"/><p:restoredTop sz="94610"/></p:normalViewPr>',
    '<p:slideViewPr><p:cSldViewPr snapToGrid="0" snapToObjects="1">',
    '<p:cViewPr varScale="1"><p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale><p:origin x="0" y="0"/></p:cViewPr>',
    '<p:guideLst/></p:cSldViewPr></p:slideViewPr>',
    '<p:notesTextViewPr><p:cViewPr><p:scale><a:sx n="1" d="1"/><a:sy n="1" d="1"/></p:scale><p:origin x="0" y="0"/></p:cViewPr></p:notesTextViewPr>',
    '<p:gridSpacing cx="76200" cy="76200"/>',
    '</p:viewPr>',
  ].join('');
}

/** `ppt/tableStyles.xml`：表格样式表；`def` 指向 Office 默认样式，空表即可（PowerPoint 也只写这一行） */
export function tableStylesXml(): string {
  return [
    XML_DECLARATION,
    `<a:tblStyleLst xmlns:a="${XMLNS.drawingml}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`,
  ].join('');
}

/**
 * `p:defaultTextStyle`：文档级默认段落/字符样式。schema 里可选，但 PowerPoint 每次存盘都会补上，
 * 不写的话 round-trip 一定多出这一整段。
 */
export function defaultTextStyleXml(): string {
  const levels = Array.from({ length: 9 }, (_, index) => {
    const level = index + 1;
    return [
      `<a:lvl${level}pPr marL="${457200 * index}" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1">`,
      '<a:defRPr sz="1800" kern="1200">',
      '<a:solidFill><a:schemeClr val="tx1"/></a:solidFill>',
      '<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/>',
      '</a:defRPr>',
      `</a:lvl${level}pPr>`,
    ].join('');
  }).join('');
  return `<p:defaultTextStyle><a:defPPr><a:defRPr lang="en-CN"/></a:defPPr>${levels}</p:defaultTextStyle>`;
}

export function contentTypes(
  doc: SlideDoc,
  layoutCount = 1,
  masterCount = 1,
  notesSlideNumbers: number[] = [],
  extras: SkeletonParts = {},
): string {
  const only = extras.mediaExtensions
    ? new Set(
        extras.mediaExtensions
          .map((ext) => ext.toLowerCase())
          .filter((ext) => ext !== 'rels' && ext !== 'xml'),
      )
    : undefined;
  const extensions = new Set<string>(
    Object.keys(CONTENT_TYPE_DEFAULTS).filter(
      (k) => k !== 'rels' && k !== 'xml' && (!only || only.has(k)),
    ),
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
  // 主题是"一母版一份"：多套母版（或备注母版）共用一个主题部件时，PowerPoint 存盘会把它们拆成 theme1/theme2…
  const themeCount = Math.max(1, masterCount) + (extras.notesMaster ? 1 : 0);
  for (let index = 0; index < themeCount; index += 1) {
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
  if (extras.notesMaster) {
    parts.push(
      `<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="${NOTES_MASTER_TYPE}"/>`,
    );
  }
  if (extras.presProps) {
    parts.push(`<Override PartName="/ppt/presProps.xml" ContentType="${PRES_PROPS_TYPE}"/>`);
  }
  if (extras.viewProps) {
    parts.push(`<Override PartName="/ppt/viewProps.xml" ContentType="${VIEW_PROPS_TYPE}"/>`);
  }
  if (extras.tableStyles) {
    parts.push(`<Override PartName="/ppt/tableStyles.xml" ContentType="${TABLE_STYLES_TYPE}"/>`);
  }
  // 原生图表部件：缺 Override 时 PowerPoint 打不开 `c:chartSpace`（手写通道只在有图表时写）
  for (let index = 1; index <= (extras.chartCount ?? 0); index += 1) {
    parts.push(`<Override PartName="/ppt/charts/chart${index}.xml" ContentType="${CHART_TYPE}"/>`);
  }
  // docProps 不声明时落回 Default 的 `application/xml`，PowerPoint 会当成"非文档属性部件"重写
  parts.push(`<Override PartName="/docProps/core.xml" ContentType="${CORE_PROPERTIES_TYPE}"/>`);
  parts.push(`<Override PartName="/docProps/app.xml" ContentType="${EXTENDED_PROPERTIES_TYPE}"/>`);
  parts.push('</Types>');
  return parts.join('');
}

/**
 * `ppt/charts/_rels/chartN.xml.rels`.
 *
 * pptxgenjs 生成的图表 XML 恒用 `rId1` 的 `c:externalData` 指向内嵌工作簿，所以并入包时只要把
 * 目标名对齐到本包里的 `Microsoft_Excel_WorksheetN.xlsx` 即可，图表 XML 本身不用改。
 */
export function chartRelsXml(number: number): string {
  return [
    XML_DECLARATION,
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/package" Target="../embeddings/Microsoft_Excel_Worksheet${number}.xlsx"/>`,
    '</Relationships>',
  ].join('');
}

export function presentationXml(
  slideCount: number,
  doc: SlideDoc,
  masterCount = 1,
  hasNotesMaster = false,
): string {
  const masters = Math.max(1, masterCount);
  // One id per slide, shared by `p:sldIdLst` and the section list (they must reference the same ids)
  const slideIds = Array.from({ length: slideCount }, (_, index) => 256 + index);
  // Sections (P2-S6): `p:extLst` is the last child of `p:presentation`, so it goes after `p:notesSz`.
  // PowerPoint 每次存盘都会带一条空的参考线扩展，扩展列表因此始终存在（分节 ext 排在它前面）。
  const extLst = `<p:extLst>${sectionExtXml(doc, slideIds)}${SLIDE_GUIDES_EXT}</p:extLst>`;
  return [
    XML_DECLARATION,
    `<p:presentation xmlns:a="${XMLNS.drawingml}" xmlns:r="${XMLNS.relationships}" xmlns:p="${XMLNS.presentationml}" saveSubsetFonts="1">`,
    '<p:sldMasterIdLst>',
    Array.from(
      { length: masters },
      (_, index) => `<p:sldMasterId id="${SLD_ID_BASE + index}" r:id="rId${index + 1}"/>`,
    ).join(''),
    '</p:sldMasterIdLst>',
    // CT_Presentation 顺序：sldMasterIdLst → notesMasterIdLst → sldIdLst
    hasNotesMaster
      ? `<p:notesMasterIdLst><p:notesMasterId r:id="rId${masters + slideCount + 1}"/></p:notesMasterIdLst>`
      : '',
    '<p:sldIdLst>',
    slideIds.map((id, index) => `<p:sldId id="${id}" r:id="rId${masters + 1 + index}"/>`).join(''),
    '</p:sldIdLst>',
    `<p:sldSz cx="${pxToEmu(doc.width)}" cy="${pxToEmu(doc.height)}"/>`,
    '<p:notesSz cx="6858000" cy="9144000"/>',
    // CT_Presentation 顺序：… notesSz → defaultTextStyle → extLst
    defaultTextStyleXml(),
    extLst,
    '</p:presentation>',
  ].join('');
}

export function presentationRels(
  slideCount: number,
  masterCount = 1,
  hasNotesMaster = false,
): string {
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
  // 备注母版必须紧跟幻灯片关系（`presentationXml` 的 notesMasterId 用的就是这个 rId）
  if (hasNotesMaster) {
    lines.push(
      `<Relationship Id="rId${masters + slideCount + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="notesMasters/notesMaster1.xml"/>`,
    );
  }
  let next = masters + slideCount + (hasNotesMaster ? 1 : 0) + 1;
  for (const [type, target] of [
    ['viewProps', 'viewProps.xml'],
    ['presProps', 'presProps.xml'],
    ['tableStyles', 'tableStyles.xml'],
  ] as const) {
    lines.push(
      `<Relationship Id="rId${next}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`,
    );
    next += 1;
  }
  lines.push('</Relationships>');
  return lines.join('');
}

/** PowerPoint 恒写的空参考线扩展（`p15:sldGuideLst`），没有它另存后必多一段 */
const SLIDE_GUIDES_EXT =
  '<p:ext uri="{EFAFB233-063F-42B5-8137-9DF3F51BA10A}"><p15:sldGuideLst xmlns:p15="http://schemas.microsoft.com/office/powerpoint/2012/main"/></p:ext>';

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
 * `p:bg` block of a master/layout part from an already-serialized `p:bgPr` fill.
 *
 * Empty string = write nothing, so the part inherits from its parent (layout → master), which is what
 * a deck without an explicit container background relies on.
 */
function backgroundXml(backgroundPaint: string): string {
  return backgroundPaint ? `<p:bg><p:bgPr>${backgroundPaint}<a:effectLst/></p:bgPr></p:bg>` : '';
}

/** Image relationship type, shared by the media rels of the master/layout parts */
const IMAGE_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';

/**
 * Master. `extraShapes` 是写进 spTree 的母版元素 DrawingML（由调用方用 elementXml 生成），
 * 放在这里而不是 import write.ts，避免 templates ↔ write 循环依赖。
 *
 * `backgroundPaint` 是已序列化的 `p:bgPr` 填充（`slideBackgroundPaintXml`）：母版保留自己的背景，
 * 没有 `p:bg` 的幻灯片才能像 PowerPoint 那样继承它。
 *
 * `layoutIdBase` 由调用方按「全局已用版式数」递增传入：`p:sldLayoutId/@id` 在整份演示文稿里必须唯一，
 * 每套母版都从 2147483649 重新起算会让第二套母版与第一套撞 id，PowerPoint 只能靠"修复"重编号。
 */
export function slideMasterXml(
  layoutCount = 1,
  extraShapes = '',
  layoutIdBase = SLD_LAYOUT_ID_BASE,
  backgroundPaint = '',
): string {
  // 0 表示这套母版名下没有版式：`p:sldLayoutIdLst` 在 schema 里可选，写了空表反而不合法
  const relIds = Array.from({ length: Math.max(0, layoutCount) }, (_, index) => `rId${index + 1}`);
  return [
    XML_DECLARATION,
    `<p:sldMaster xmlns:a="${XMLNS.drawingml}" xmlns:r="${XMLNS.relationships}" xmlns:p="${XMLNS.presentationml}">`,
    '<p:cSld>',
    // CT_CommonSlideData 的子元素顺序：p:bg → p:spTree → p:custDataLst → p:controls
    backgroundXml(backgroundPaint),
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
 *
 * `mediaRels` 是背景图之类需要 `r:embed` 的图片关系：母版部件自己的关系表，目标指向共享的
 * `ppt/media/*`（同一个媒体文件可以被多个部件引用）。调用方负责把 rId 排在版式/主题/超链接之后。
 */
export function slideMasterRels(
  layoutParts: string[],
  links: { rId: string; target: string }[] = [],
  themeIndex = 1,
  mediaRels: { rId: string; target: string }[] = [],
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
    ...mediaRels.map(
      (rel) =>
        `<Relationship Id="${rel.rId}" Type="${IMAGE_REL_TYPE}" Target="../media/${escapeXml(rel.target)}"/>`,
    ),
    '</Relationships>',
  ].join('');
}

/** Blank layout: only an intrinsic spTree, placeholders are carried by the slide itself */
/** Layout. `extraShapes` is the DrawingML of layout elements to write into spTree */
export function slideLayoutXml(
  name: string,
  type: string,
  extraShapes = '',
  backgroundPaint = '',
): string {
  return [
    XML_DECLARATION,
    `<p:sldLayout xmlns:a="${XMLNS.drawingml}" xmlns:r="${XMLNS.relationships}" xmlns:p="${XMLNS.presentationml}" type="${type}" preserve="1">`,
    '<p:cSld name="' + escapeXml(name) + '">',
    backgroundXml(backgroundPaint),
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

/** Layout rels: its master (rId1), then run hyperlinks, then background/picture media */
export function slideLayoutRels(
  masterIndex = 0,
  links: { rId: string; target: string }[] = [],
  mediaRels: { rId: string; target: string }[] = [],
): string {
  return [
    XML_DECLARATION,
    `<Relationships xmlns="${XMLNS.packageRelationships}">`,
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster${masterIndex + 1}.xml"/>`,
    ...links.map(
      (link) =>
        `<Relationship Id="${link.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(link.target)}" TargetMode="External"/>`,
    ),
    ...mediaRels.map(
      (rel) =>
        `<Relationship Id="${rel.rId}" Type="${IMAGE_REL_TYPE}" Target="../media/${escapeXml(rel.target)}"/>`,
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

import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { slideBackgroundOf } from '../core';
import type {
  GroupElement,
  ShapeElement,
  SlideElement,
  TableElement,
  TextElement,
} from '../model/types';
import { importPptxBytes } from './import';
import { MATH_SUP_BASELINE } from './omml';

/**
 * M2-9：导入保真回归库扩容。
 *
 * 这里的 8 个样本不是"我们自己导出的文件"，而是**按 PowerPoint / WPS / Keynote 真实写法手写的最小包**——
 * 导入器最容易在"别家生成的 XML"上出错（外部工具不遵守我们的写法约定，但都合法）。
 *
 * 每个样本只放一个变量，断言"外部写法能被正确理解"，失败时能直接定位到某一类结构。
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

const NS = [
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"',
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
  'xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"',
].join(' ');

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

interface PackOptions {
  /** `p:cSld/p:spTree` 的内容 */
  shapes: string;
  /** `p:sld` 上的额外属性（如 `show="0"`） */
  slideAttrs?: string;
  /** `p:cSld` 里的背景 XML */
  background?: string;
  /** 额外部件（路径 → 文本） */
  parts?: Record<string, string>;
}

/** 构造一个只含 presentation + 一页 slide 的最小 pptx（master/layout 全缺，导入器必须容忍） */
async function pack({ shapes, slideAttrs = '', background = '', parts = {} }: PackOptions) {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>`,
  );
  zip.file(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
  );
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="${REL}/slide" Target="slides/slide1.xml"/></Relationships>`,
  );
  zip.file(
    'ppt/slides/slide1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${NS}${slideAttrs}><p:cSld>${background}<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
  );
  for (const [path, text] of Object.entries(parts)) zip.file(path, text);
  return zip.generateAsync({ type: 'uint8array' });
}

async function importPack(options: PackOptions) {
  const bytes = await pack(options);
  const result = await importPptxBytes(bytes, 'external.pptx');
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function first<T extends SlideElement>(elements: SlideElement[]): T {
  expect(elements.length).toBeGreaterThan(0);
  return elements[0] as T;
}

/** 一个 2×1 inch 的方块，坐标由调用方给 */
function rect(id: number, off: string, ext: string, extra = ''): string {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Rect ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off ${off}/><a:ext ${ext}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${extra}</p:spPr></p:sp>`;
}

describe('真实样本：外部工具写法', () => {
  it('① mc:AlternateContent 包裹的形状要能读到（Choice 优先）', async () => {
    const shape = rect(2, 'x="0" y="0"', 'cx="914400" cy="914400"');
    const { doc } = await importPack({
      shapes: `<mc:AlternateContent><mc:Choice Requires="p14">${shape}</mc:Choice><mc:Fallback>${shape}</mc:Fallback></mc:AlternateContent>`,
    });

    const element = first<ShapeElement>(doc.slides[0].elements);
    expect(element.type).toBe('shape');
    // Choice 与 Fallback 内容相同，不能两个都读进来
    expect(doc.slides[0].elements).toHaveLength(1);
  });

  it('② 组合的 chOff/chExt 与 off/ext 不一致时要按比例换算子元素', async () => {
    // 子坐标系 1×1 inch，实际框体 2×2 inch：子元素只有一半大，缩放后应占满框体
    const { doc } = await importPack({
      shapes: `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="2" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1828800" cy="1828800"/><a:chOff x="0" y="0"/><a:chExt cx="914400" cy="914400"/></a:xfrm></p:grpSpPr>${rect(3, 'x="0" y="0"', 'cx="914400" cy="914400"')}</p:grpSp>`,
    });

    const group = first<GroupElement>(doc.slides[0].elements);
    expect(group.type).toBe('group');
    const child = group.children[0] as ShapeElement;
    // 1 inch 的子元素在 2 倍缩放后 = 2 inch（约 192px @96dpi）
    expect(child.width).toBeCloseTo(192, 0);
    expect(child.height).toBeCloseTo(192, 0);
  });

  it('③ 主题字体引用 +mn-lt 不能被当成字体名', async () => {
    const { doc } = await importPack({
      shapes: `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6096000" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US" sz="2400"><a:latin typeface="+mn-lt"/></a:rPr><a:t>Theme font</a:t></a:r></a:p></p:txBody></p:sp>`,
    });

    const text = first<TextElement>(doc.slides[0].elements);
    const font = text.body.paragraphs[0]?.runs[0]?.style?.font;
    expect(font).not.toBe('+mn-lt');
    expect(font ?? '').not.toContain('+');
  });

  it('④ a:br 换行与 xml:space="preserve" 前后空格要保留', async () => {
    const { doc } = await importPack({
      shapes: `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Body"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6096000" cy="1828800"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"/><a:t xml:space="preserve">  Line one</a:t></a:r><a:br/><a:r><a:rPr lang="en-US"/><a:t>Line two  </a:t></a:r></a:p></p:txBody></p:sp>`,
    });

    const text = first<TextElement>(doc.slides[0].elements);
    const runs = text.body.paragraphs[0]?.runs ?? [];
    const joined = runs.map((run) => run.text).join('');
    // 真实 PowerPoint 用 a:br 表示段内换行
    expect(joined).toContain('\n');
    expect(joined).toContain('  Line one');
    expect(joined).toContain('Line two  ');
  });

  it('⑤ p:bg 纯色背景要读成页面背景', async () => {
    const { doc } = await importPack({
      shapes: rect(2, 'x="0" y="0"', 'cx="914400" cy="914400"'),
      background:
        '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="1F4E79"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>',
    });

    // 模型里背景是颜色字符串或 Fill；这里必须拿到真实色值而不是回落默认
    expect(String(doc.slides[0].background).toLowerCase()).toContain('1f4e79');
  });

  it('⑥ p:sld show="0" 的隐藏页要保留为 hidden', async () => {
    const { doc } = await importPack({
      shapes: rect(2, 'x="0" y="0"', 'cx="914400" cy="914400"'),
      slideAttrs: ' show="0"',
    });

    expect(doc.slides[0].hidden).toBe(true);
  });

  it('⑦ a:srcRect 单边裁剪只影响对应边', async () => {
    // jsdom 不解码图片：stub 掉 Image 才能让导入在毫秒级完成（否则 measureImageSize 会等 5s 超时）
    class DecodedImage {
      naturalWidth = 4;
      naturalHeight = 4;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', DecodedImage);

    const image = `<p:pic><p:nvPicPr><p:cNvPr id="2" name="Pic"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId9"/><a:srcRect l="25000"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
    // 1×1 像素 PNG：解码失败也不影响裁剪字段的断言（素材尺寸回退为 0）
    const png = Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
      ),
      (char) => char.charCodeAt(0),
    );
    const bytes = await pack({ shapes: image });
    // 在已生成的包上补媒体与关系（pack 只生成文本部件）
    const parsed = await JSZip.loadAsync(bytes);
    parsed.file('ppt/media/image1.png', png);
    parsed.file(
      'ppt/slides/_rels/slide1.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="${REL}/image" Target="../media/image1.png"/></Relationships>`,
    );
    const zipBytes = await parsed.generateAsync({ type: 'uint8array' });

    const result = await importPptxBytes(zipBytes, 'crop.pptx');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const element = result.value.doc.slides[0].elements[0];
    expect(element.type).toBe('image');
    if (element.type !== 'image') return;
    expect(element.crop?.left).toBeCloseTo(0.25, 2);
    expect(element.crop?.top ?? 0).toBe(0);
    expect(element.crop?.right ?? 0).toBe(0);
    expect(element.crop?.bottom ?? 0).toBe(0);
  });

  it('⑧ 负坐标与超界元素原样保留（不 clamp 到页面内）', async () => {
    const { doc } = await importPack({
      shapes: rect(2, 'x="-457200" y="8001000"', 'cx="914400" cy="914400"'),
    });

    const shape = first<ShapeElement>(doc.slides[0].elements);
    expect(shape.x).toBeLessThan(0);
    expect(shape.y).toBeGreaterThan(doc.height);
  });

  it('⑨ 公式直接写成 a:p/a14:m（没有 mc:AlternateContent）也要摊平成文本 run', async () => {
    // PowerPoint 的原生写法：外层 mc:AlternateContent 包着 p:sp，公式本身是 a14:m 直接挂在 a:p 上，
    // 没有内层 mc:AlternateContent（pptx-04 是嵌套写法，pptx-00 是直接写法）。
    // 只认 AlternateContent 时 txBody 一个 run 都读不到，形状变成空文本框，导出后公式就消失了。
    const equation =
      '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Equation"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2743200" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr/><a14:m xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:oMathPara><m:oMath><m:r><a:rPr><a:latin typeface="Cambria Math"/></a:rPr><m:t>𝐸</m:t></m:r><m:r><a:rPr><a:latin typeface="Cambria Math"/></a:rPr><m:t> = </m:t></m:r><m:r><a:rPr><a:latin typeface="Cambria Math"/></a:rPr><m:t>𝑚𝑐</m:t></m:r><m:sSup><m:sSupPr><m:ctrlPr><a:rPr i="1"/></m:ctrlPr></m:sSupPr><m:e/><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath></m:oMathPara></a14:m><a:endParaRPr/></a:p></p:txBody></p:sp>';
    const { doc } = await importPack({
      shapes: `<mc:AlternateContent><mc:Choice Requires="a14">${equation}</mc:Choice><mc:Fallback>${equation}</mc:Fallback></mc:AlternateContent>`,
    });

    const element = first<ShapeElement>(doc.slides[0].elements);
    const runs = element.body?.paragraphs[0]?.runs ?? [];
    expect(runs.map((run) => run.text).join('')).toBe('E = mc2');
    expect(runs[runs.length - 1]?.style?.baseline).toBe(MATH_SUP_BASELINE);
  });

  it('①-补：表格里的 gridSpan / rowSpan 要被识别为合并', async () => {
    const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="Table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="6096000" cy="1828800"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid><a:gridCol w="3048000"/><a:gridCol w="3048000"/></a:tblGrid><a:tr h="914400"><a:tc gridSpan="2"><a:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"/><a:t>Merged</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc><a:tc hMerge="1"><a:txBody><a:bodyPr/><a:p><a:endParaRPr lang="en-US"/></a:p></a:txBody><a:tcPr/></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    const { doc } = await importPack({ shapes: table });

    const element = first<TableElement>(doc.slides[0].elements);
    expect(element.type).toBe('table');
    expect(element.rows[0][0].colSpan).toBe(2);
    // 被覆盖的单元格标 covered，渲染时不再画一次
    expect(element.rows[0][1].covered).toBe(true);
  });
});

/**
 * 主题别名（bg1/tx1/bg2/tx2）回归。
 *
 * PowerPoint 写的母版背景是 `<a:schemeClr val="bg1"/>`，`bg1` 只是 `p:clrMap` 的别名，不是调色板
 * 条目。早期实现直接查 `palette['bg1']` 查不到，就落到了 `phClr`（黑），于是"母版白底 + 幻灯片
 * 没有自己的 p:bg"的普通 Office 文件导入后整页发黑。
 */
const THEME_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T"><a:themeElements><a:clrScheme name="T"><a:dk1><a:srgbClr val="101010"/></a:dk1><a:lt1><a:srgbClr val="F2F2F2"/></a:lt1><a:dk2><a:srgbClr val="222222"/></a:dk2><a:lt2><a:srgbClr val="EEEEEE"/></a:lt2><a:accent1><a:srgbClr val="123456"/></a:accent1><a:accent2><a:srgbClr val="654321"/></a:accent2><a:accent3><a:srgbClr val="AAAAAA"/></a:accent3><a:accent4><a:srgbClr val="BBBBBB"/></a:accent4><a:accent5><a:srgbClr val="CCCCCC"/></a:accent5><a:accent6><a:srgbClr val="DDDDDD"/></a:accent6><a:hlink><a:srgbClr val="0000FF"/></a:hlink><a:folHlink><a:srgbClr val="800080"/></a:folHlink></a:clrScheme><a:fontScheme name="T"><a:majorFont><a:latin typeface="Arial"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/></a:minorFont></a:fontScheme><a:fmtScheme name="T"/></a:themeElements></a:theme>`;

const EMPTY_TREE =
  '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree>';

interface ThemeChainOptions {
  /** 母版 p:cSld 里的背景 XML（整个 p:bg，可用 bgPr 或 PowerPoint 的 bgRef 写法） */
  masterBackground?: string;
  /** p:clrMap 的属性串（缺省用 ECMA 默认映射） */
  clrMap?: string;
  /** 版式 p:cSld 里的背景 XML */
  layoutBackground?: string;
  /** 版式的 p:clrMapOvr（覆盖母版别名映射） */
  layoutClrMapOvr?: string;
  /** 幻灯片 p:spTree 内的形状 */
  shapes?: string;
}

/** PowerPoint 写法的完整链：presentation → slide → layout → master → theme */
async function packWithThemeChain({
  masterBackground = '<p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>',
  clrMap = 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"',
  layoutBackground = '',
  layoutClrMapOvr = '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>',
  shapes = '',
}: ThemeChainOptions = {}) {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>`,
  );
  zip.file(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
  );
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="${REL}/slide" Target="slides/slide1.xml"/></Relationships>`,
  );
  zip.file(
    'ppt/slides/slide1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${NS}><p:cSld>${EMPTY_TREE.replace('</p:spTree>', `${shapes}</p:spTree>`)}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
  );
  zip.file(
    'ppt/slides/_rels/slide1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`,
  );
  zip.file(
    'ppt/slideLayouts/slideLayout1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout ${NS}><p:cSld name="Blank">${layoutBackground}${EMPTY_TREE}</p:cSld>${layoutClrMapOvr}</p:sldLayout>`,
  );
  zip.file(
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
  );
  zip.file(
    'ppt/slideMasters/slideMaster1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster ${NS}><p:cSld>${masterBackground}${EMPTY_TREE}</p:cSld><p:clrMap ${clrMap}/></p:sldMaster>`,
  );
  zip.file(
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/theme" Target="../theme/theme1.xml"/></Relationships>`,
  );
  zip.file('ppt/theme/theme1.xml', THEME_XML);
  return zip.generateAsync({ type: 'uint8array' });
}

async function importThemeChain(options: ThemeChainOptions = {}) {
  const result = await importPptxBytes(await packWithThemeChain(options), 'theme-chain.pptx');
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error);
  return result.value.doc;
}

describe('真实样本：主题别名（bg1/tx1）与背景继承', () => {
  it('⑨ 母版 schemeClr bg1 要按 clrMap 解析成 lt1，而不是落到 phClr 黑', async () => {
    const doc = await importThemeChain({
      shapes: rect(
        2,
        'x="0" y="0"',
        'cx="914400" cy="914400"',
        '<a:solidFill><a:schemeClr val="tx1"/></a:solidFill>',
      ),
    });

    expect(doc.masters[0]?.background).toBe('#f2f2f2');
    // 幻灯片自己没有 p:bg：解析链（slide → layout → master）必须补上母版背景
    expect(slideBackgroundOf(doc, doc.slides[0])).toBe('#f2f2f2');
    // tx1 → dk1，同一个别名机制
    const shape = first<ShapeElement>(doc.slides[0].elements);
    expect(shape.fill?.type).toBe('solid');
    expect(shape.fill?.type === 'solid' ? shape.fill.color : undefined).toBe('#101010');
  });

  it('⑩ 自定义 clrMap 与版式 override 各自生效，母版背景不受版式覆盖影响', async () => {
    const doc = await importThemeChain({
      // 母版把 bg1 映射到深色，版式再把 bg1 覆盖成 accent1
      clrMap:
        'bg1="dk1" tx1="lt1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"',
      layoutBackground:
        '<p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>',
      layoutClrMapOvr:
        '<p:clrMapOvr><a:overrideClrMapping bg1="accent1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/></p:clrMapOvr>',
    });

    expect(doc.masters[0]?.background).toBe('#101010');
    expect(doc.layouts[0]?.background).toBe('#123456');
    expect(slideBackgroundOf(doc, doc.slides[0])).toBe('#123456');
  });

  it('⑪ 母版用 p:bgRef（背景样式）时色引用同样要解析', async () => {
    // PowerPoint 选"背景样式"时写的是 bgRef，颜色直接挂在 bgRef 上，没有 solidFill 包裹
    const doc = await importThemeChain({
      masterBackground: '<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>',
    });

    expect(doc.masters[0]?.background).toBe('#f2f2f2');
    expect(slideBackgroundOf(doc, doc.slides[0])).toBe('#f2f2f2');
  });
});

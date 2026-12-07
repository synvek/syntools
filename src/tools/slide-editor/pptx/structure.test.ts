import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDoc, createShapeElement } from '../model/factory';
import type { ImageFill, LineElement, ShapeElement, TextElement } from '../model/types';
import { importPptxBytes } from './import';
import { slideXml } from './write';

/**
 * `samples/pptx-05-structure.pptx` 的导入回归。
 *
 * 三组问题、三个根因，全部只在"母版/版式 + 外部写的 XML"里出现：
 * 1. 标题的 `rPr` 只有 `lang`，字号/加粗/颜色/字体都在 `p:txStyles` 与占位符 `a:lstStyle` 里 ——
 *    只读 run 自身属性会让标题掉回编辑器默认字号（P05/P06/P08）；
 * 2. 页面背景是 `p:bgPr` 的 `a:gradFill`（3 个色标）或 `a:blipFill` —— 只取首个 `a:gs` 会把
 *    渐变压成纯色，忽略 `blipFill` 则整页空白（P10/P11）；
 * 3. 锁定状态是 `a:spLocks/@noSelect`（还有 pic/grpSp/cxnSp 各自的锁节点）—— 不读就仍可拖动
 *    缩放（P13）。
 */

const NS = [
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"',
].join(' ');

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const GROUP_SHELL =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

const THEME = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme ${NS} name="Structure"><a:themeElements><a:clrScheme name="Structure"><a:dk1><a:srgbClr val="1F2430"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="Structure"><a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Structure"><a:fillStyleLst/><a:lnStyleLst/><a:effectStyleLst/><a:bgFillStyleLst/></a:fmtScheme></a:themeElements></a:theme>`;

// 1×1 透明 PNG
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AF+p0hRAAAAAElFTkSuQmCC',
  ),
  (char) => char.charCodeAt(0),
);

/** jsdom 不解码图片；`measureImageSize` 需要 Image 才能把 blip 变成 MediaAsset */
class FakeImage {
  naturalWidth = 2;
  naturalHeight = 2;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_value: string) {
    queueMicrotask(() => this.onload?.());
  }
}

beforeEach(() => {
  vi.stubGlobal('Image', FakeImage as unknown as typeof Image);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

interface PackOptions {
  /** `p:spTree` 里的内容（GROUP_SHELL 之后） */
  shapes: string;
  /** `p:cSld` 里的背景 XML */
  background?: string;
  /** 母版 `p:txStyles` 的内容 */
  txStyles?: string;
  /** 版式占位符 */
  layoutPlaceholders?: string;
  /** 母版占位符 */
  masterPlaceholders?: string;
  /** slide 的额外关系（引用 media） */
  slideRels?: string;
  /** 额外部件（路径 → 字节） */
  parts?: Record<string, Uint8Array>;
}

/** 最小但完整的结构：presentation → slide → layout → master → theme */
async function pack(options: PackOptions): Promise<Uint8Array> {
  const {
    shapes,
    background = '',
    txStyles = '',
    layoutPlaceholders = '',
    masterPlaceholders = '',
    slideRels = '',
    parts = {},
  } = options;
  const zip = new JSZip();
  // 12192000×6858000 EMU = 1280×720 px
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
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${NS}><p:cSld>${background}<p:spTree>${GROUP_SHELL}${shapes}</p:spTree></p:cSld></p:sld>`,
  );
  zip.file(
    'ppt/slides/_rels/slide1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>${slideRels}</Relationships>`,
  );
  zip.file(
    'ppt/slideLayouts/slideLayout1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout ${NS}><p:cSld name="Title Only"><p:spTree>${GROUP_SHELL}${layoutPlaceholders}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
  );
  zip.file(
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
  );
  zip.file(
    'ppt/slideMasters/slideMaster1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster ${NS}><p:cSld><p:spTree>${GROUP_SHELL}${masterPlaceholders}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:txStyles>${txStyles}</p:txStyles></p:sldMaster>`,
  );
  zip.file(
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/theme" Target="../theme/theme1.xml"/></Relationships>`,
  );
  zip.file('ppt/theme/theme1.xml', THEME);
  for (const [path, bytes] of Object.entries(parts)) zip.file(path, bytes);
  return zip.generateAsync({ type: 'uint8array' });
}

async function importPack(options: PackOptions) {
  const result = await importPptxBytes(await pack(options), 'structure.pptx');
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error);
  return result.value.doc;
}

/** 只有 `type="title"` 占位符 + 空 rPr 的标题（与样本一致） */
function titleShape(rPr = '<a:rPr lang="en-US"/>'): string {
  return `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 2"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="274638"/><a:ext cx="11277600" cy="800100"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r>${rPr}<a:t>P08-master-title-style</a:t></a:r></a:p></p:txBody></p:sp>`;
}

function placeholderShape(lstStyle: string): string {
  return `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title Placeholder 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="274638"/><a:ext cx="11277600" cy="800100"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/>${lstStyle}<a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>`;
}

const TITLE_STYLE =
  '<p:titleStyle><a:lvl1pPr><a:defRPr sz="3200" b="1"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/></a:defRPr></a:lvl1pPr></p:titleStyle>';

function runStyleOf(doc: Awaited<ReturnType<typeof importPack>>) {
  const text: TextElement | undefined = doc.slides[0].elements.find(
    (element): element is TextElement => element.type === 'text',
  );
  expect(text).toBeDefined();
  return text?.body.paragraphs[0].runs[0].style;
}

describe('母版文字样式继承（P05 / P06 / P08）', () => {
  it('标题从 p:txStyles 继承字号、加粗、颜色与主题字体', async () => {
    const doc = await importPack({ shapes: titleShape(), txStyles: TITLE_STYLE });

    const style = runStyleOf(doc);
    // 32 pt → 42.67 px（画布按 96dpi）
    expect(style?.size).toBeCloseTo(42.67, 1);
    expect(style?.bold).toBe(true);
    // schemeClr tx1 经 clrMap 展开成 dk1
    expect(style?.color).toBe('#1f2430');
    expect(style?.font).toBe('Calibri Light');
  });

  it('版式的占位符 a:lstStyle 覆盖母版，run 自身属性再覆盖两者', async () => {
    const doc = await importPack({
      shapes: titleShape('<a:rPr lang="en-US" sz="2400"/>'),
      txStyles: TITLE_STYLE,
      layoutPlaceholders: placeholderShape(
        '<a:lstStyle><a:lvl1pPr><a:defRPr sz="2800" b="0"><a:solidFill><a:srgbClr val="9C2B2B"/></a:solidFill></a:defRPr></a:lvl1pPr></a:lstStyle>',
      ),
    });

    const style = runStyleOf(doc);
    // run 的 24 pt 优先于版式的 28 pt
    expect(style?.size).toBeCloseTo(32, 1);
    // 版式的 b="0" 必须能关掉母版的加粗
    expect(style?.bold).toBe(false);
    // run 没写颜色 → 用版式的红色
    expect(style?.color).toBe('#9c2b2b');
    // 字体仍然来自母版
    expect(style?.font).toBe('Calibri Light');
  });

  it('非占位符文本只受 otherStyle 影响（这里是空定义，不应带样式）', async () => {
    const doc = await importPack({
      shapes:
        '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Caption"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="1150000"/><a:ext cx="11277600" cy="300000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Caption</a:t></a:r></a:p></p:txBody></p:sp>',
      txStyles: `${TITLE_STYLE}<p:otherStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr></p:otherStyle>`,
    });

    const style = runStyleOf(doc);
    expect(style?.size).toBeUndefined();
    expect(style?.bold).toBeUndefined();
  });
});

describe('页面背景（P10 / P11）', () => {
  it('渐变背景保留全部色标与方向（曾经退化成首个色标的纯色）', async () => {
    const doc = await importPack({
      shapes: '',
      background:
        '<p:bg><p:bgPr><a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:srgbClr val="EAF2FB"/></a:gs><a:gs pos="50000"><a:srgbClr val="C9DCF0"/></a:gs><a:gs pos="100000"><a:srgbClr val="9DB9D6"/></a:gs></a:gsLst><a:lin ang="2700000" scaled="0"/></a:gradFill><a:effectLst/></p:bgPr></p:bg>',
    });

    const background = doc.slides[0].background;
    expect(background).toMatchObject({ type: 'gradient', angle: 45 });
    if (!background || typeof background === 'string' || background.type !== 'gradient') return;
    expect(background.stops.map((stop) => stop.offset)).toEqual([0, 0.5, 1]);
    expect(background.stops.map((stop) => stop.color.toUpperCase())).toEqual([
      '#EAF2FB',
      '#C9DCF0',
      '#9DB9D6',
    ]);
  });

  it('图片背景还原成图片填充，并注册媒体素材（曾经整页空白）', async () => {
    const doc = await importPack({
      shapes: '',
      background:
        '<p:bg><p:bgPr><a:blipFill><a:blip r:embed="rId9"/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>',
      slideRels: `<Relationship Id="rId9" Type="${REL}/image" Target="../media/image2.png"/>`,
      parts: { 'ppt/media/image2.png': PNG },
    });

    const background = doc.slides[0].background as ImageFill | undefined;
    expect(background?.type).toBe('image');
    expect(background?.mode).toBe('stretch');
    const asset = background ? doc.media[background.mediaId] : undefined;
    expect(asset?.mime).toBe('image/png');
  });

  it('没有 p:bg 时保持未设置，交给版式/母版兜底', async () => {
    const doc = await importPack({ shapes: '' });
    expect(doc.slides[0].background).toBeUndefined();
  });
});

describe('连接线端点（P04）', () => {
  // 样本里源矩形之上沿是 y=2200000，目标矩形之上沿是 y=3400000；连接线自己的 a:xfrm 正好
  // 从源矩形右上角 (3000000, 2200000) 连到目标矩形左上角 (7000000, 3400000)，
  // 而 a:stCxn/@idx 只写"贴右边(idx 3) / 贴左边(idx 1)"。
  const source = `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Source Shape"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="800000" y="2200000"/><a:ext cx="2200000" cy="1200000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="3498DB"/></a:solidFill></p:spPr></p:sp>`;
  const target = `<p:sp><p:nvSpPr><p:cNvPr id="4" name="Target Shape"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="7000000" y="3400000"/><a:ext cx="2200000" cy="1200000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="27AE60"/></a:solidFill></p:spPr></p:sp>`;
  const elbow = `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="6" name="Elbow Connector"/><p:cNvCxnSpPr><a:cxnSpLocks/><a:stCxn id="3" idx="3"/><a:endCxn id="4" idx="1"/></p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm><a:off x="3000000" y="2200000"/><a:ext cx="4000000" cy="1200000"/></a:xfrm><a:prstGeom prst="bentConnector3"><a:avLst/></a:prstGeom><a:ln w="25400"><a:solidFill><a:srgbClr val="C0392B"/></a:solidFill></a:ln></p:spPr></p:cxnSp>`;

  const lineOf = (doc: Awaited<ReturnType<typeof importPack>>) => {
    const line = doc.slides[0].elements.find(
      (element): element is LineElement => element.type === 'line',
    );
    expect(line).toBeDefined();
    if (!line) throw new Error('连接线缺失');
    return line;
  };

  it('端点保留沿边位置：右上角 → 左上角，而不是两个边中点', async () => {
    const doc = await importPack({ shapes: `${source}${target}${elbow}` });
    const line = lineOf(doc);

    expect(line.route).toBe('elbow');
    // 站点只说明贴哪条边，沿边位置由 a:xfrm 反算（0 = 该边起点/上沿）
    expect(line.startCxn?.site).toBe(2);
    expect(line.startCxn?.offset).toBeCloseTo(0, 5);
    expect(line.endCxn?.site).toBe(6);
    expect(line.endCxn?.offset).toBeCloseTo(0, 5);

    // 包围盒与原文件一致（左上角 = 源矩形右上角，高 = 两个矩形的 y 差）
    expect(line.x).toBeCloseTo(314.96, 1);
    expect(line.y).toBeCloseTo(230.97, 1);
    // 折线从 y=0 出发：落在源矩形的上沿而不是中点
    expect(line.points[1]).toBeCloseTo(0, 5);
  });

  it('导出写回的几何仍是角对角的 a:xfrm', async () => {
    const doc = await importPack({ shapes: `${source}${target}${elbow}` });
    const xml = slideXml(doc.slides[0].elements, new Map());
    const connector = /<p:cxnSp>[\s\S]*?<\/p:cxnSp>/.exec(xml)?.[0] ?? '';
    const off = /<a:off x="(-?\d+)" y="(-?\d+)"\/>/.exec(connector);
    const ext = /<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(connector);

    // 模型以 px 存储，往返每个坐标最多差半个 px（≈476 EMU）；真正要防的是退回边中点（差 60 万 EMU）
    const EMU_TOLERANCE = 2000;
    const near = (actual: string | undefined, expected: number): void => {
      expect(Math.abs(Number(actual) - expected)).toBeLessThanOrEqual(EMU_TOLERANCE);
    };
    near(off?.[1], 3000000);
    near(off?.[2], 2200000);
    near(ext?.[1], 4000000);
    near(ext?.[2], 1200000);
    expect(connector).toContain('<a:stCxn id="2" idx="3"/>');
    expect(connector).toContain('<a:endCxn id="3" idx="1"/>');
  });
});

describe('锁定（a:*Locks/@noSelect，P13）', () => {
  const lockedShape = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Locked Shape"/><p:cNvSpPr txBox="1"><a:spLocks noGrp="1" noSelect="1"/></p:cNvSpPr><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="2100000"/><a:ext cx="3000000" cy="1600000"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="E67E22"/></a:solidFill></p:spPr></p:sp>`;
  const plainShape = `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Visible"/><p:cNvSpPr txBox="1"><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="7200000" y="2100000"/><a:ext cx="4000000" cy="1600000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr></p:sp>`;

  it('形状的 spLocks/@noSelect 映射成 locked', async () => {
    const doc = await importPack({ shapes: `${lockedShape}${plainShape}` });

    const locked = doc.slides[0].elements.find((element) => element.name === 'Locked Shape');
    const plain = doc.slides[0].elements.find((element) => element.name === 'Visible');
    expect(locked?.locked).toBe(true);
    expect(plain?.locked).toBeUndefined();
  });

  it('图片、组合、连接线各自的锁节点同样生效', async () => {
    const picture = `<p:pic><p:nvPicPr><p:cNvPr id="4" name="Locked Picture"/><p:cNvPicPr><a:picLocks noChangeAspect="1" noSelect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId9"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
    const group = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="5" name="Locked Group"/><p:cNvGrpSpPr><a:grpSpLocks noSelect="1"/></p:cNvGrpSpPr><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/><a:chOff x="0" y="0"/><a:chExt cx="100" cy="100"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="7" name="Group Child"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr></p:sp></p:grpSp>`;
    const line = `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="6" name="Locked Line"/><p:cNvCxnSpPr><a:cxnSpLocks noSelect="1"/></p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="line"><a:avLst/></a:prstGeom></p:spPr></p:cxnSp>`;

    const doc = await importPack({
      shapes: `${picture}${group}${line}`,
      slideRels: `<Relationship Id="rId9" Type="${REL}/image" Target="../media/image2.png"/>`,
      parts: { 'ppt/media/image2.png': PNG },
    });

    const byName = (name: string) => doc.slides[0].elements.find((item) => item.name === name);
    expect(byName('Locked Picture')?.locked).toBe(true);
    expect(byName('Locked Group')?.locked).toBe(true);
    expect(byName('Locked Line')?.locked).toBe(true);
  });

  it('导出把 locked 写回 noSelect，未锁定的元素不写', () => {
    const doc = createDoc('locked-export');
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    const plain = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    shape.locked = true;

    const xml = slideXml([shape, plain], new Map());
    expect(xml).toContain('<a:spLocks noSelect="1"/>');
    expect((xml.match(/noSelect="1"/g) ?? []).length).toBe(1);
  });
});

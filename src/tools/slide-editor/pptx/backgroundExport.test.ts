import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { createDoc, createShapeElement } from '../model/factory';
import type { ImageFill, MediaAsset, SlideDoc } from '../model/types';
import { analyzeExport, exportPptxLegacy, exportPptxWithDiagnostics } from './export';

/**
 * 图片页面背景的导出（P11 存盘丢图）。
 *
 * 背景图不是普通元素：它是 `p:bgPr/a:blipFill` 的 `r:embed`，需要媒体部件 + slide 关系 +
 * `[Content_Types].xml` 的 `Default` 三样齐全。老实现两处都只认纯色/渐变：
 * - 手写通道 `slideXml` 的 `fillXml` 没拿到 `relMap` → 退化成 `a:noFill`，整页变白；
 * - pptxgen 通道 `patchBackground` 只补渐变/图案，且 `pictureFillMediaIds` 不收集背景媒体。
 */

// 1×1 transparent PNG
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AF+p0hRAAAAAElFTkSuQmCC',
  ),
  (char) => char.charCodeAt(0),
);

const mediaAsset = (id: string): MediaAsset => ({
  id,
  mime: 'image/png',
  bytes: PNG,
  width: 2,
  height: 2,
});

/** 带图片背景的一页文档；`withMedia: false` 模拟素材字节已丢失 */
function backgroundDoc(withMedia = true): SlideDoc {
  const doc = createDoc('picture-background');
  const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' });
  shape.x = 100;
  shape.y = 100;
  shape.width = 200;
  shape.height = 100;
  doc.slides[0].elements = [shape];
  doc.slides[0].background = { type: 'image', mediaId: 'media1', mode: 'stretch' };
  doc.media = withMedia ? { media1: mediaAsset('media1') } : {};
  return doc;
}

/** 背景是否指向包里真实存在的一条图片关系 */
async function backgroundEmbed(bytes: Uint8Array): Promise<{
  slideXml: string;
  embed: string;
  rels: string;
  hasMedia: boolean;
  types: string;
}> {
  const zip = await JSZip.loadAsync(bytes);
  const slideXml = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
  const rels = (await zip.file('ppt/slides/_rels/slide1.xml.rels')?.async('string')) ?? '';
  const types = (await zip.file('[Content_Types].xml')?.async('string')) ?? '';
  const background = /<p:bg>[\s\S]*?<\/p:bg>/.exec(slideXml)?.[0] ?? '';
  const embed = /<a:blip[^>]*r:embed="([^"]+)"/.exec(background)?.[1] ?? '';
  const hasMedia = Object.keys(zip.files).some((name) => name.startsWith('ppt/media/image'));
  return { slideXml, embed, rels, hasMedia, types };
}

/** 一个 OPC 部件的 XML + 它的关系表，以及 `p:bg` 引用的 r:embed */
async function partOf(
  bytes: Uint8Array,
  part: string,
): Promise<{ zip: JSZip; xml: string; rels: string; block: string; embed: string }> {
  const zip = await JSZip.loadAsync(bytes);
  const xml = (await zip.file(part)?.async('string')) ?? '';
  const relsPath = part.replace(/([^/]+)\.xml$/, '_rels/$1.xml.rels');
  const rels = (await zip.file(relsPath)?.async('string')) ?? '';
  const block = /<p:bg>[\s\S]*?<\/p:bg>/.exec(xml)?.[0] ?? '';
  const embed = /<a:blip[^>]*r:embed="([^"]+)"/.exec(block)?.[1] ?? '';
  return { zip, xml, rels, block, embed };
}

/** rId → Target of one relationship */
function relationTarget(rels: string, id: string): string {
  return new RegExp(`Id="${id}"[^>]*Target="([^"]+)"`).exec(rels)?.[1] ?? '';
}

function hasDuplicateRelationIds(rels: string): boolean {
  const ids = [...rels.matchAll(/Id="([^"]+)"/g)].map((match) => match[1]);
  return new Set(ids).size !== ids.length;
}

/**
 * 母版与版式各有一张图片背景，页面自己不带背景 → PowerPoint 靠继承显示。
 *
 * 背景关系是「部件级」的：媒体文件在包里只有一份，但 slideLayout/slideMaster 各自要有自己的
 * `r:embed` 关系，否则 `fillXml` 只能写 `a:noFill`。
 */
function containerBackgroundDoc(withMedia = true): SlideDoc {
  const doc = createDoc('container-backgrounds');
  doc.slides[0].elements = [createShapeElement(doc, { kind: 'rect', prst: 'rect' })];
  doc.masters[0].background = { type: 'image', mediaId: 'media1', mode: 'stretch' };
  doc.layouts[0].background = { type: 'image', mediaId: 'media2', mode: 'stretch' };
  doc.media = withMedia ? { media1: mediaAsset('media1'), media2: mediaAsset('media2') } : {};
  return doc;
}

describe('图片背景导出（legacy 通道）', () => {
  it('写 p:bg/a:blipFill，并把媒体、关系、Content_Types 一起带上', async () => {
    const exported = await exportPptxLegacy(backgroundDoc());
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const { slideXml, embed, rels, hasMedia, types } = await backgroundEmbed(exported.value);
    expect(slideXml).toContain('<p:bg><p:bgPr><a:blipFill');
    expect(embed).not.toBe('');
    expect(rels).toContain(`Id="${embed}"`);
    expect(rels).toContain('Target="../media/image1.png"');
    expect(hasMedia).toBe(true);
    expect(types).toMatch(/<Default[^>]*Extension="png"/);
  });

  it('素材字节丢失时退化为 noFill，不写悬空的 r:embed', async () => {
    const exported = await exportPptxLegacy(backgroundDoc(false));
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const { slideXml } = await backgroundEmbed(exported.value);
    expect(slideXml).not.toContain('r:embed');
    expect(/<p:bg><p:bgPr><a:noFill\/>/.test(slideXml)).toBe(true);
  });
});

describe('图片背景导出（pptxgen 通道）', () => {
  it('后处理把纯色占位替换成 a:blipFill，关系由 mediaPatch 注入', async () => {
    const doc = backgroundDoc();
    expect(analyzeExport(doc).channel).toBe('pptxgen');

    const result = await exportPptxWithDiagnostics(doc);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.channel).toBe('pptxgen');
    expect(result.value.diagnostics.paintPatchFailures).toEqual([]);

    const { slideXml, embed, rels, hasMedia, types } = await backgroundEmbed(result.value.bytes);
    const background = /<p:bg>[\s\S]*?<\/p:bg>/.exec(slideXml)?.[0] ?? '';
    expect(background).toContain('<a:blipFill');
    // pptxgenjs 写下的纯色兜底必须被替换掉，不能和 blipFill 并存
    expect(background).not.toContain('<a:solidFill');
    expect(embed).not.toBe('');
    expect(rels).toContain(`Id="${embed}"`);
    expect(hasMedia).toBe(true);
    expect(types).toMatch(/<Default[^>]*Extension="png"/);
  });

  it('素材字节丢失时保留 pptxgenjs 的兜底底色，并把损失记账', async () => {
    const result = await exportPptxWithDiagnostics(backgroundDoc(false));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.diagnostics.paintPatchFailures.length).toBeGreaterThan(0);
    const { slideXml } = await backgroundEmbed(result.value.bytes);
    const background = /<p:bg>[\s\S]*?<\/p:bg>/.exec(slideXml)?.[0] ?? '';
    expect(background).not.toContain('r:embed');
    expect(background).toContain('<a:solidFill');
  });
});

describe('母版/版式图片背景（legacy 通道）', () => {
  it('两个部件各写自己的 p:bg 与图片关系，页面本身继承不写 p:bg', async () => {
    const exported = await exportPptxLegacy(containerBackgroundDoc());
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const master = await partOf(exported.value, 'ppt/slideMasters/slideMaster1.xml');
    expect(master.block).toContain('<a:blipFill');
    // CT_CommonSlideData 里 p:bg 必须在 p:spTree 之前，顺序错 PowerPoint 会判"需要修复"
    expect(master.xml.indexOf('<p:bg>')).toBeGreaterThan(master.xml.indexOf('<p:cSld>'));
    expect(master.xml.indexOf('<p:bg>')).toBeLessThan(master.xml.indexOf('<p:spTree>'));
    expect(master.embed).not.toBe('');
    const masterTarget = relationTarget(master.rels, master.embed);
    expect(masterTarget).toMatch(/^\.\.\/media\/image\d+\.png$/);
    expect(master.zip.file(masterTarget.replace('../', 'ppt/'))).toBeTruthy();
    // 版式/主题/超链接/图片的 rId 不能互相覆盖（重复 id 会被 PowerPoint 判为损坏）
    expect(hasDuplicateRelationIds(master.rels)).toBe(false);

    const layout = await partOf(exported.value, 'ppt/slideLayouts/slideLayout1.xml');
    expect(layout.block).toContain('<a:blipFill');
    expect(layout.embed).not.toBe('');
    const layoutTarget = relationTarget(layout.rels, layout.embed);
    expect(layoutTarget).toMatch(/^\.\.\/media\/image\d+\.png$/);
    expect(layout.zip.file(layoutTarget.replace('../', 'ppt/'))).toBeTruthy();
    expect(hasDuplicateRelationIds(layout.rels)).toBe(false);
    // 两张不同的背景图，不能都指到同一个媒体文件
    expect(layoutTarget).not.toBe(masterTarget);

    const slide = await partOf(exported.value, 'ppt/slides/slide1.xml');
    expect(slide.xml).not.toContain('<p:bg>');
  });

  it('母版背景素材丢失时只退化为 noFill，仍然合法（不写悬空 r:embed）', async () => {
    const exported = await exportPptxLegacy(containerBackgroundDoc(false));
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const master = await partOf(exported.value, 'ppt/slideMasters/slideMaster1.xml');
    expect(master.xml).not.toContain('r:embed');
    expect(master.block).toContain('a:noFill');
  });
});

describe('母版/版式图片背景（pptxgen 通道）', () => {
  it('母版背景补丁写进 slideMaster 部件，版式背景平铺到该页', async () => {
    const doc = containerBackgroundDoc();
    const result = await exportPptxWithDiagnostics(doc, { channel: 'pptxgen' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.channel).toBe('pptxgen');
    expect(result.value.diagnostics.paintPatchFailures).toEqual([]);

    const master = await partOf(result.value.bytes, 'ppt/slideMasters/slideMaster1.xml');
    expect(master.block).toContain('<a:blipFill');
    // pptxgenjs 只会写纯色背景，补丁必须把那张兜底纯色换掉
    expect(master.block).not.toContain('<a:solidFill');
    const masterTarget = relationTarget(master.rels, master.embed);
    expect(masterTarget).toMatch(/^\.\.\/media\//);
    expect(master.zip.file(masterTarget.replace('../', 'ppt/'))).toBeTruthy();

    // pptxgen 通道没有版式部件：版式背景（这里是另一张图）平铺到页上，否则整页会退回母版图
    const slide = await partOf(result.value.bytes, 'ppt/slides/slide1.xml');
    expect(slide.block).toContain('<a:blipFill');
    const slideTarget = relationTarget(slide.rels, slide.embed);
    expect(slideTarget).toMatch(/^\.\.\/media\//);
    expect(slide.zip.file(slideTarget.replace('../', 'ppt/'))).toBeTruthy();
    expect(slideTarget).not.toBe(masterTarget);
  });
});

describe('纯色背景回归', () => {
  it('字符串背景仍写成 solidFill，不受图片分支影响', async () => {
    const doc = backgroundDoc();
    doc.slides[0].background = '#F2F2F2';
    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const { slideXml } = await backgroundEmbed(exported.value);
    expect(slideXml).toContain('<a:solidFill><a:srgbClr val="F2F2F2">');
    expect(slideXml).not.toContain('a:blipFill');
  });

  it('母版纯色背景写在自己的部件上（两条通道），页面仍靠继承', async () => {
    const solidMasterDoc = (): SlideDoc => {
      const doc = containerBackgroundDoc();
      doc.masters[0].background = '#204060';
      doc.layouts[0].background = undefined;
      return doc;
    };

    const legacy = await exportPptxLegacy(solidMasterDoc());
    expect(legacy.ok).toBe(true);
    if (legacy.ok) {
      const master = await partOf(legacy.value, 'ppt/slideMasters/slideMaster1.xml');
      expect(master.block).toContain('<a:srgbClr val="204060"');
      const slide = await partOf(legacy.value, 'ppt/slides/slide1.xml');
      expect(slide.xml).not.toContain('<p:bg>');
    }

    // pptxgenjs 的 defineSlideMaster 完全不写母版 p:bg（连纯色也不写），只能靠补丁补上
    const pptxgen = await exportPptxWithDiagnostics(solidMasterDoc(), { channel: 'pptxgen' });
    expect(pptxgen.ok).toBe(true);
    if (!pptxgen.ok) return;
    const master = await partOf(pptxgen.value.bytes, 'ppt/slideMasters/slideMaster1.xml');
    expect(master.block).toContain('<a:srgbClr val="204060"');
    const slide = await partOf(pptxgen.value.bytes, 'ppt/slides/slide1.xml');
    expect(slide.xml).not.toContain('<p:bg>');
  });
});

describe('背景填充类型判断', () => {
  it('图片背景的媒体 id 会被导出的媒体表收集（不额外打包未引用的图）', async () => {
    const doc = backgroundDoc();
    const extra = mediaAsset('media2');
    doc.media.media2 = extra;
    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const zip = await JSZip.loadAsync(exported.value);
    expect(zip.file('ppt/media/image1.png')).toBeTruthy();
    expect(zip.file('ppt/media/image2.png')).toBeNull();
    const background = doc.slides[0].background as ImageFill | undefined;
    expect(background?.mediaId).toBe('media1');
  });
});

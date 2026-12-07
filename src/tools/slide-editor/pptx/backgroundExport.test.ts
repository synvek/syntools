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

import JSZip from 'jszip';
import { afterEach, describe, expect, it } from 'vitest';
import { createDoc, createShapeElement, createSlide } from '../model/factory';
import type { ShapeElement, SlideDoc } from '../model/types';
import { exportPptxLegacy } from './export';
import { importPptxFile } from './import';
import { elementXml, resetShapeIds, setElementLinks, slideRelsXml } from './write';

/**
 * M2-6：单击动作导出。
 *
 * 三种写法互不相同，任何一种写错 PowerPoint 都会静默忽略：
 * - 外链：`a:hlinkClick r:id` + 外部 hyperlink 关系；
 * - 跳转页：`r:id` + `action="ppaction://hlinksldjump"` + 内部 slide 关系；
 * - 导航：只有 `action="ppaction://hlinkshowjump?jump=…"`，没有关系。
 */

const fileOf = (bytes: Uint8Array, name: string): File => {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return { name, size: bytes.byteLength, arrayBuffer: async () => buffer } as unknown as File;
};

afterEach(() => {
  resetShapeIds();
  setElementLinks(undefined);
});

function shapeDoc(size = '16:9'): { doc: SlideDoc; shape: ShapeElement } {
  const doc = createDoc('action', size);
  const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
  doc.slides[0].elements = [shape];
  return { doc, shape };
}

describe('元素动作 → a:hlinkClick', () => {
  it('URL：外部关系 + r:id', () => {
    const { shape } = shapeDoc();
    shape.action = { type: 'url', url: 'https://example.com/x?a=1&b=2' };
    resetShapeIds();
    setElementLinks(new Map([[shape.id, { rId: 'rId5' }]]));

    const xml = elementXml(shape, new Map());
    expect(xml).toContain('<a:hlinkClick r:id="rId5"/>');

    const rels = slideRelsXml([], 0, null, [
      { rId: 'rId5', target: 'https://example.com/x?a=1&b=2' },
    ]);
    expect(rels).toContain('relationships/hyperlink');
    expect(rels).toContain('TargetMode="External"');
    // XML 里必须转义 &，否则整个包解析失败
    expect(rels).toContain('a=1&amp;b=2');
  });

  it('跳转页：ppaction hlinksldjump + 内部 slide 关系', () => {
    const { shape } = shapeDoc();
    shape.action = { type: 'slide', slideId: 'slide-2' };
    resetShapeIds();
    setElementLinks(new Map([[shape.id, { rId: 'rId6', action: 'ppaction://hlinksldjump' }]]));

    const xml = elementXml(shape, new Map());
    expect(xml).toContain('<a:hlinkClick r:id="rId6" action="ppaction://hlinksldjump"/>');

    const rels = slideRelsXml([], 0, null, [{ rId: 'rId6', target: 'slide2.xml', slide: true }]);
    expect(rels).toContain('relationships/slide');
    expect(rels).toContain('Target="../slides/slide2.xml"');
    expect(rels).not.toContain('TargetMode="External"');
  });

  it('导航动作只写 action，不占用关系', () => {
    const { shape } = shapeDoc();
    shape.action = { type: 'next' };
    resetShapeIds();
    setElementLinks(new Map([[shape.id, { action: 'ppaction://hlinkshowjump?jump=nextslide' }]]));

    const xml = elementXml(shape, new Map());
    expect(xml).toContain('<a:hlinkClick action="ppaction://hlinkshowjump?jump=nextslide"/>');
    expect(xml).not.toContain('r:id=');
  });

  it('没有动作时不产生 hlinkClick', () => {
    const { shape } = shapeDoc();
    resetShapeIds();
    setElementLinks(undefined);
    expect(elementXml(shape, new Map())).not.toContain('hlinkClick');
  });

  it('旧字段 hyperlink 仍然导出（兼容旧 .sld）', () => {
    const { shape } = shapeDoc();
    shape.hyperlink = 'https://legacy.example';
    resetShapeIds();
    setElementLinks(new Map([[shape.id, { rId: 'rId7' }]]));
    expect(elementXml(shape, new Map())).toContain('<a:hlinkClick r:id="rId7"/>');
  });
});

describe('整包导出与往返', () => {
  it('两页文档：第 1 页形状跳转到第 2 页，导入后仍是 slide 动作', async () => {
    const { doc, shape } = shapeDoc();
    doc.slides.push(createSlide(doc.layouts[0]?.id));
    shape.action = { type: 'slide', slideId: doc.slides[1].id };

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const zip = await JSZip.loadAsync(exported.value);
    const slide = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    expect(slide).toContain('action="ppaction://hlinksldjump"');

    const rels = (await zip.file('ppt/slides/_rels/slide1.xml.rels')?.async('string')) ?? '';
    expect(rels).toContain('relationships/slide');
    expect(rels).toContain('Target="../slides/slide2.xml"');

    const imported = await importPptxFile(fileOf(exported.value, 'action.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    const element = imported.value.doc.slides[0].elements[0];
    // 导入侧 slide id 就是 part 路径，动作要指回第 2 页
    expect(element.action).toEqual({
      type: 'slide',
      slideId: imported.value.doc.slides[1].id,
    });
  });

  it('外链往返：导入还原成 url 动作', async () => {
    const { doc, shape } = shapeDoc();
    shape.action = { type: 'url', url: 'https://example.com/a' };

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const imported = await importPptxFile(fileOf(exported.value, 'action.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.value.doc.slides[0].elements[0].action).toEqual({
      type: 'url',
      url: 'https://example.com/a',
    });
  });

  it('播放媒体动作不写死动作（导出后无法生效）', async () => {
    const { doc, shape } = shapeDoc();
    shape.action = { type: 'playMedia', mediaId: 'missing' };

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const zip = await JSZip.loadAsync(exported.value);
    const slide = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    expect(slide).not.toContain('hlinkshowjump');
    expect(slide).not.toContain('hlinksldjump');
  });

  it('页面里的 rId 段不重叠：媒体 / 动作 / 备注各占各的', async () => {
    const { doc, shape } = shapeDoc();
    const second = createSlide(doc.layouts[0]?.id);
    doc.slides.push(second);
    shape.action = { type: 'slide', slideId: second.id };
    doc.slides[0].notes = 'speaker note';

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const zip = await JSZip.loadAsync(exported.value);
    const rels = (await zip.file('ppt/slides/_rels/slide1.xml.rels')?.async('string')) ?? '';
    const ids = [...rels.matchAll(/Id="(rId\d+)"/g)].map((match) => match[1]);
    // rId1 = layout，rId2 = 跳转页，rId3 = notes
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(['rId1', 'rId2', 'rId3']);
    expect(rels).toContain('notesSlide1.xml');
  });
});

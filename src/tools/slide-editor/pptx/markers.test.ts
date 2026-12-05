import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { exportPptx } from './export';
import type { PptxExportOptions } from './export';
import {
  ELEMENT_MARKER_PREFIX,
  containsElementMarker,
  elementDisplayNames,
  elementIdFromMarker,
  elementMarker,
  restoreElementNames,
} from './markers';
import { importPptxFile } from './import';
import {
  createDoc,
  createImageElement,
  createShapeElement,
  createTextElement,
} from '../model/factory';
import type { ImageElement, MediaAsset, ShapeElement, SlideDoc, TextElement } from '../model/types';

/**
 * M2-1: pptxgen can only be addressed through `p:cNvPr/@name`, so the channel writes `syn:<id>`
 * there, post-processing patches the shape, and the user-visible name is put back before shipping.
 * If the restore step ever regresses, the marker leaks into the file (visible in PowerPoint's
 * selection pane) — these tests exist to make that impossible to miss.
 */

const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const media: MediaAsset = { id: 'm1', mime: 'image/png', width: 120, height: 80, bytes: pngBytes };

async function slideXmlOf(
  doc: SlideDoc,
  index = 1,
  options: PptxExportOptions = {},
): Promise<string> {
  const result = await exportPptx(doc, options);
  expect(result.ok).toBe(true);
  if (!result.ok) return '';
  const zip = await JSZip.loadAsync(result.value);
  return (await zip.file(`ppt/slides/slide${index}.xml`)?.async('string')) ?? '';
}

describe('marker 语法', () => {
  it('id ↔ marker 往返', () => {
    expect(elementMarker('el_1')).toBe('syn:el_1');
    expect(elementIdFromMarker('syn:el_1')).toBe('el_1');
  });

  it('普通名字不算 marker', () => {
    expect(elementIdFromMarker('Logo')).toBeUndefined();
    expect(elementIdFromMarker('')).toBeUndefined();
    expect(elementIdFromMarker(undefined)).toBeUndefined();
    expect(elementIdFromMarker(ELEMENT_MARKER_PREFIX)).toBeUndefined();
  });
});

describe('名字还原', () => {
  const names = new Map([
    ['el_a', 'Logo & "mark"'],
    ['el_b', ''],
  ]);

  it('有名字的元素换回原名并转义', () => {
    expect(restoreElementNames('<p:cNvPr id="2" name="syn:el_a"/>', names)).toBe(
      '<p:cNvPr id="2" name="Logo &amp; &quot;mark&quot;"/>',
    );
  });

  it('无名字的元素还原成空名字（导入侧读作"没有名字"）', () => {
    expect(restoreElementNames('<p:cNvPr id="3" name="syn:el_b"/>', names)).toBe(
      '<p:cNvPr id="3" name=""/>',
    );
  });

  it('未知 id 保留 marker：宁可看得见，也不要静默清空', () => {
    const xml = '<p:cNvPr id="4" name="syn:el_unknown"/>';
    expect(restoreElementNames(xml, names)).toBe(xml);
  });

  it('普通名字不受影响', () => {
    const xml = '<p:cNvPr id="5" name="Logo"/><p:cNvPr id="6" name="syn:el_a"/>';
    expect(restoreElementNames(xml, names)).toBe(
      '<p:cNvPr id="5" name="Logo"/><p:cNvPr id="6" name="Logo &amp; &quot;mark&quot;"/>',
    );
  });
});

describe('导出时的 marker 生命周期', () => {
  it('形状 / 文本框 / 图片都带 marker，导出后换回名字且无残留', async () => {
    const doc = createDoc('markers');
    doc.media[media.id] = media;

    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    shape.name = 'Logo';
    const text = createTextElement(doc, 'hello') as TextElement; // 无名
    const image = createImageElement(doc, media) as ImageElement;
    image.name = 'Photo';
    doc.slides[0].elements = [shape, text, image];

    const xml = await slideXmlOf(doc);
    expect(xml).toContain('name="Logo"');
    expect(xml).toContain('name="Photo"');
    // 无名元素：空名字而不是合成名，也不是 marker
    expect(xml).toContain('name=""');
    expect(containsElementMarker(xml)).toBe(false);
    expect(containsElementMarker(xml) || xml.includes('syn:')).toBe(false);
  });

  it('组合里的子元素同样被标记并还原（组合本身被打平，名字无处落地）', async () => {
    const doc = createDoc('group');
    const child = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    child.name = 'Inner';
    const group = {
      ...createShapeElement(doc, { kind: 'rect', prst: 'rect' }),
      name: 'Group A',
      type: 'group',
      children: [child],
    } as unknown as ShapeElement;
    doc.slides[0].elements = [group];

    // 组合在 pptxgen 下是一条损失，记账路由会把文档推去手写通道；marker 只存在于 pptxgen，
    // 所以这里显式要求走 pptxgen 才能验证「子元素的 marker 也被还原」
    const xml = await slideXmlOf(doc, 1, { channel: 'pptxgen' });
    // pptxgenjs 没有组合概念：子元素提到顶层，组合节点的名字随之丢失（已记在能力矩阵 group 一项）
    expect(xml).toContain('name="Inner"');
    expect(xml).not.toContain('name="Group A"');
    expect(xml.includes('syn:')).toBe(false);
  });

  it('名字能原样读回（导入侧不看到 marker）', async () => {
    const doc = createDoc('roundtrip');
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    shape.name = 'Logo & "mark"';
    doc.slides[0].elements = [shape];

    const exported = await exportPptx(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const buffer = exported.value.buffer.slice(
      exported.value.byteOffset,
      exported.value.byteOffset + exported.value.byteLength,
    );
    const imported = await importPptxFile({
      name: 'markers.pptx',
      size: exported.value.byteLength,
      arrayBuffer: async () => buffer,
    } as unknown as File);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.value.doc.slides[0].elements[0].name).toBe('Logo & "mark"');
  });

  it('命名映射包含组合子元素', () => {
    const doc = createDoc('names');
    const child = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    child.name = 'Inner';
    const group = {
      ...createShapeElement(doc, { kind: 'rect', prst: 'rect' }),
      type: 'group',
      children: [child],
    } as unknown as ShapeElement;
    doc.slides[0].elements = [group];

    const names = elementDisplayNames(doc);
    expect(names.get(child.id)).toBe('Inner');
    expect(names.get(group.id)).toBe('');
  });
});

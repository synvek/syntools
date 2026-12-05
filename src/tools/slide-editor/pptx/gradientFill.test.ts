import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { createDoc, createShapeElement } from '../model/factory';
import type { ShapeElement, SlideDoc } from '../model/types';
import { gradientEnds } from '../render/background';
// 手写通道直接写 a:gradFill；默认（pptxgenjs）通道原本只会留下首个色标，M2-2 起由
// paintPatch 把 p:spPr 的绘制段换成同一份序列化结果，两条通道因此都能往返
import { analyzeExport, exportPptx, exportPptxLegacy } from './export';
import { importPptxFile } from './import';
import { slideXml } from './write';

/**
 * Linear gradient fill (`a:gradFill`).
 *
 * Two bugs motivated this file, both invisible to the type checker:
 * 1. the reader looked for `a:gs` as **direct children** of `a:gradFill`; DrawingML nests them in
 *    `a:gsLst`, so every imported gradient degraded to "no fill" and the shape rendered blank;
 * 2. the shape renderer converted `angle` with CSS `linear-gradient` math, which painted every
 *    imported gradient rotated by −90° (PowerPoint/`a:lin@ang` count clockwise from 3 o'clock).
 */

const fileOf = (bytes: Uint8Array, name: string): File => {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return { name, size: bytes.byteLength, arrayBuffer: async () => buffer } as unknown as File;
};

const fillOf = (doc: SlideDoc): unknown => {
  const element = doc.slides[0].elements[0];
  return element && 'fill' in element ? element.fill : undefined;
};

function shapeWithGradient(doc: SlideDoc): ShapeElement {
  const element = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
  element.fill = {
    type: 'gradient',
    // Vertical, like PowerPoint's "Linear Down": 90° = top→bottom
    angle: 90,
    stops: [
      { offset: 0, color: '#ff0000' },
      { offset: 0.5, color: '#00ff00' },
      { offset: 1, color: '#0000ff' },
    ],
  };
  doc.slides[0].elements = [element];
  return element;
}

describe('a:gradFill 写出', () => {
  it('三个色标写进 a:gsLst，角度写在 a:lin', () => {
    const doc = createDoc('gradient');
    const xml = slideXml([shapeWithGradient(doc)], new Map());
    expect(xml).toContain('<a:gradFill');
    // The stops must live inside gsLst — that is the shape the reader consumes
    expect(xml).toMatch(/<a:gsLst><a:gs pos="0">/);
    expect(xml.match(/<a:gs pos=/g)).toHaveLength(3);
    expect(xml).toContain('<a:gs pos="50000"><a:srgbClr val="00FF00">');
    expect(xml).toContain('<a:lin ang="5400000"');
  });
});

describe('渐变往返', () => {
  it('导入后保留三个色标与角度（曾经因为找错了层级退化成无填充）', async () => {
    const doc = createDoc('gradient-roundtrip');
    shapeWithGradient(doc);

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const imported = await importPptxFile(fileOf(exported.value, 'gradient.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    const fill = fillOf(imported.value.doc) as {
      type: string;
      angle?: number;
      stops: { offset: number; color: string }[];
    };
    expect(fill.type).toBe('gradient');
    expect(fill.angle).toBeCloseTo(90, 3);
    expect(fill.stops.map((stop) => stop.color.toUpperCase())).toEqual([
      '#FF0000',
      '#00FF00',
      '#0000FF',
    ]);
    expect(fill.stops.map((stop) => stop.offset)).toEqual([0, 0.5, 1]);
  });

  it('默认通道（pptxgenjs + 补漆）也能往返，且不再被推去手写通道', async () => {
    const doc = createDoc('gradient-pptxgen');
    shapeWithGradient(doc);

    // 渐变从来不是 blocking 特性：M2-2 之前它只是被静默压成首个色标，而不是切去手写通道
    expect(analyzeExport(doc).channel).toBe('pptxgen');

    const exported = await exportPptx(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    // pptxgenjs 自己只会写 a:solidFill —— 出现 a:gradFill 就说明后处理补漆生效
    const zip = await JSZip.loadAsync(exported.value);
    const xml = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    expect(xml).toContain('<a:gradFill');
    expect(xml.match(/<a:gs pos=/g)).toHaveLength(3);

    const imported = await importPptxFile(fileOf(exported.value, 'gradient-pptxgen.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    const fill = fillOf(imported.value.doc) as {
      type: string;
      angle?: number;
      stops: { offset: number; color: string }[];
    };
    expect(fill.type).toBe('gradient');
    expect(fill.angle).toBeCloseTo(90, 3);
    expect(fill.stops.map((stop) => stop.color.toUpperCase())).toEqual([
      '#FF0000',
      '#00FF00',
      '#0000FF',
    ]);
  });

  it('只有一个色标时降级为纯色，不会画出空白', async () => {
    const doc = createDoc('gradient-single');
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    shape.fill = { type: 'gradient', stops: [{ offset: 0, color: '#123456' }] };
    doc.slides[0].elements = [shape];

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const imported = await importPptxFile(fileOf(exported.value, 'single.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(fillOf(imported.value.doc)).toMatchObject({ type: 'solid', color: '#123456' });
  });
});

describe('渐变方向（与 PowerPoint 同一角度约定）', () => {
  const [start, end] = gradientEnds(90, 100, 100);
  it('90° 是自上而下，不是自左向右', () => {
    expect(start.x).toBeCloseTo(50, 5);
    expect(start.y).toBeCloseTo(0, 5);
    expect(end.x).toBeCloseTo(50, 5);
    expect(end.y).toBeCloseTo(100, 5);
  });

  it('0° 是自左向右', () => {
    const [left, right] = gradientEnds(0, 100, 100);
    expect(left).toEqual({ x: 0, y: 50 });
    expect(right).toEqual({ x: 100, y: 50 });
  });
});

import { describe, expect, it } from 'vitest';
import { createDoc, createImageElement, createShapeElement } from '../model/factory';
import type { MediaAsset, ShapeElement, SlideElement } from '../model/types';
import { pictureFillMediaIds, planPictureFillMedia, withMediaContentTypes } from './mediaPatch';

/**
 * M3-4: pptxgenjs packages media only for the pictures it draws itself. A shape with a picture fill is
 * painted by `paintPatch`, so the media part, the slide relationship and the `[Content_Types]` default
 * have to be added by us — miss one and PowerPoint either repairs the file or shows an empty frame.
 */

const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  ),
  (char) => char.charCodeAt(0),
);

const asset = (id: string, mime = 'image/png'): MediaAsset => ({
  id,
  mime,
  width: 10,
  height: 10,
  bytes: PNG,
});

const shapeWithFill = (fill: ShapeElement['fill']): ShapeElement => {
  const doc = createDoc('media-plan');
  const element = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
  element.fill = fill;
  return element;
};

describe('pictureFillMediaIds', () => {
  it('收集形状/文本框的图片填充，跳过纯色与图片元素', () => {
    const doc = createDoc('ids');
    const pictureFill = shapeWithFill({ type: 'image', mediaId: 'm1', mode: 'stretch' });
    const solid = shapeWithFill({ type: 'solid', color: '#ff0000' });
    const picture = createImageElement(doc, asset('m2'));
    const group: SlideElement = {
      ...shapeWithFill({ type: 'solid', color: '#000000' }),
      type: 'group',
      children: [
        shapeWithFill({ type: 'image', mediaId: 'm3', mode: 'tile', scale: 50 }),
        shapeWithFill({ type: 'pattern', prst: 'pct5', fgColor: '#000', bgColor: '#fff' }),
      ],
    } as unknown as SlideElement;

    doc.slides[0].elements = [pictureFill, solid, picture, group];
    expect(pictureFillMediaIds(doc.slides[0].elements)).toEqual(['m1', 'm3']);
  });
});

describe('planPictureFillMedia', () => {
  it('rId 接在 slide 已有关系之后，媒体文件名接在已有 imageN 之后', () => {
    const plan = planPictureFillMedia({
      mediaIds: ['m1'],
      media: { m1: asset('m1') },
      relsXml:
        '<Relationships><Relationship Id="rId1" Type="slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
        '<Relationship Id="rId4" Type="image" Target="../media/image1.png"/></Relationships>',
      mediaPartNames: ['image1.png'],
    });

    expect(plan.relMap.get('m1')).toBe('rId5');
    expect(plan.media).toHaveLength(1);
    // image1 已被 pptxgenjs 占用 → 从 image2 开始
    expect(plan.media[0].path).toBe('ppt/media/image2.png');
    expect(plan.relationships).toContain(
      '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image2.png"/>',
    );
    expect(plan.extensions).toEqual([{ ext: 'png', mime: 'image/png' }]);
    expect(plan.missing).toEqual([]);
  });

  it('同一个 mediaId 只注入一次，缺字节的记进 missing', () => {
    const plan = planPictureFillMedia({
      mediaIds: ['m1', 'm1', 'gone'],
      media: { m1: asset('m1') },
      relsXml: '<Relationships><Relationship Id="rId1" Target="a"/></Relationships>',
      mediaPartNames: [],
    });

    expect(plan.media).toHaveLength(1);
    expect(plan.relationships.match(/<Relationship /g)).toHaveLength(1);
    expect(plan.missing).toEqual(['gone']);
    expect(plan.relMap.has('gone')).toBe(false);
  });

  it('没有字节的资产不分配 rId（宁可记账也不写悬空 r:embed）', () => {
    const plan = planPictureFillMedia({
      mediaIds: ['empty'],
      media: { empty: { id: 'empty', mime: 'image/png', width: 1, height: 1 } },
      relsXml: '',
      mediaPartNames: [],
    });
    expect(plan.relMap.size).toBe(0);
    expect(plan.missing).toEqual(['empty']);
  });
});

describe('withMediaContentTypes', () => {
  const types =
    '<Types><Default Extension="png" ContentType="image/png"/><Default Extension="xml" ContentType="application/xml"/></Types>';

  it('只补缺失的扩展名', () => {
    const updated = withMediaContentTypes(types, [
      { ext: 'png', mime: 'image/png' },
      { ext: 'webp', mime: 'image/webp' },
    ]);
    expect(updated.match(/Extension="png"/g)).toHaveLength(1);
    expect(updated).toContain('<Default Extension="webp" ContentType="image/webp"/>');
    expect(updated.endsWith('</Types>')).toBe(true);
  });

  it('全都有时不改字节', () => {
    expect(withMediaContentTypes(types, [{ ext: 'png', mime: 'image/png' }])).toBe(types);
    expect(withMediaContentTypes(types, [])).toBe(types);
  });
});

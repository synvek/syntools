import { describe, expect, it } from 'vitest';
import {
  createDoc,
  createImageElement,
  createShapeElement,
  createTextElement,
} from '../model/factory';
import type { ImageElement, MediaAsset, ShapeElement, SlideDoc, TextElement } from '../model/types';
import { EMU_PER_PX } from '../../../core/drawing/geometry';
import { exportPptxWithDiagnostics } from './export';
import { exportPptxPptxGen } from './exportPptxgen';
import { importPptxFile } from './import';
import {
  needsPaintPatch,
  needsPicturePatch,
  needsPlaceholderPatch,
  needsTextVertPatch,
  patchSlidePaint,
  repaintPictureBlock,
  repaintShapeBlock,
  setBodyVert,
  setPlaceholderRef,
  type PptxExportDiagnostics,
} from './paintPatch';

/**
 * The paint patch (M2-2) is the piece that lets a document keep pptxgenjs' skeleton (charts, tables,
 * text runs) and still get gradient / pattern paint and the three effects pptxgenjs cannot write.
 *
 * What must not break:
 * 1. **geometry survives** — only the paint after `a:prstGeom` / `a:custGeom` is replaced; moving
 *    `a:xfrm` would move every patched shape;
 * 2. **addressing** — only `p:cNvPr/@name="syn:<id>"` shapes that actually need a patch are touched;
 * 3. **fail-safe** — anything that cannot be rebuilt keeps pptxgenjs' bytes and lands in `failures`
 *    (a broken patch must never produce a broken package).
 */

const shapeBlock = (id: string, inner: string): string =>
  `<p:sp><p:nvSpPr><p:cNvPr id="2" name="syn:${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
  `<p:spPr><a:xfrm><a:off x="10" y="20"/><a:ext cx="${100 * EMU_PER_PX}" cy="${50 * EMU_PER_PX}"/></a:xfrm>` +
  `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${inner}</p:spPr></p:sp>`;

const wrapSlide = (tree: string): string =>
  '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
  `<p:cSld><p:spTree>${tree}</p:spTree></p:cSld></p:sld>`;

/** pptxgenjs' `p:pic` shape (elementOrder, `descr`, empty `p:cNvPr`) as it appears before name restore */
const picBlock = (id: string, inner = '', embed = 'rId1'): string =>
  `<p:pic><p:nvPicPr><p:cNvPr id="3" name="syn:${id}" descr="preencoded.png"></p:cNvPr>` +
  '<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr></p:nvPr></p:nvPicPr>' +
  `<p:blipFill><a:blip r:embed="${embed}"><a:alphaModFix amt="80000"/></a:blip>` +
  '<a:stretch><a:fillRect/></a:stretch></p:blipFill>' +
  `<p:spPr><a:xfrm><a:off x="10" y="20"/><a:ext cx="${200 * EMU_PER_PX}" cy="${100 * EMU_PER_PX}"/></a:xfrm>` +
  `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${inner}</p:spPr></p:pic>`;

/** pptxgenjs' text box: `p:sp` + `p:txBody`（`bodyPr` 可带属性、可有子节点）*/
const textBlock = (
  id: string,
  bodyPr = '<a:bodyPr wrap="square"><a:spAutoFit/></a:bodyPr>',
): string =>
  `<p:sp><p:nvSpPr><p:cNvPr id="4" name="syn:${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
  `<p:spPr><a:xfrm><a:off x="30" y="40"/><a:ext cx="${200 * EMU_PER_PX}" cy="${80 * EMU_PER_PX}"/></a:xfrm>` +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
  `<p:txBody>${bodyPr}<a:lstStyle/><a:p><a:r><a:t>hi</a:t></a:r></a:p></p:txBody></p:sp>`;

const image: MediaAsset = { id: 'm1', mime: 'image/png', width: 100, height: 100 };

function gradientShape(doc: SlideDoc): ShapeElement {
  const element = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
  element.fill = {
    type: 'gradient',
    angle: 90,
    stops: [
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#0000ff' },
    ],
  };
  doc.slides[0].elements = [element];
  return element;
}

const paintOf = (xml: string): string => /<p:spPr>[\s\S]*?<\/p:spPr>/.exec(xml)?.[0] ?? '';

describe('needsPaintPatch：只补 pptxgenjs 会压平的绘制', () => {
  it('渐变 / 图案填充要补', () => {
    const doc = createDoc('fills');
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    shape.fill = { type: 'gradient', stops: [{ offset: 0, color: '#000000' }] };
    expect(needsPaintPatch(shape)).toBe(true);

    shape.fill = { type: 'pattern', prst: 'pct5', fgColor: '#000000', bgColor: '#ffffff' };
    expect(needsPaintPatch(shape)).toBe(true);
  });

  it('三种效果任一存在就要补', () => {
    const doc = createDoc('effects');
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    expect(needsPaintPatch(shape)).toBe(false);

    shape.glow = { color: '#ffc000', radius: 8 };
    expect(needsPaintPatch(shape)).toBe(true);
  });

  it('纯色填充什么都不补（保持 pptxgenjs 原样）', () => {
    const doc = createDoc('solid');
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    shape.fill = { type: 'solid', color: '#ff0000' };
    expect(needsPaintPatch(shape)).toBe(false);
  });

  it('图片不走形状补丁（p:pic 有自己的 needsPicturePatch）', () => {
    const doc = createDoc('image');
    const element = createImageElement(doc, image);
    element.glow = { color: '#ffc000', radius: 8 };
    expect(needsPaintPatch(element)).toBe(false);
    expect(needsPicturePatch(element)).toBe(true);
  });

  it('图片：六项属性任一存在就要补 p:pic', () => {
    const doc = createDoc('picture-needs');
    const element = createImageElement(doc, image) as ImageElement;
    expect(needsPicturePatch(element)).toBe(false);

    element.crop = { left: 0.1, top: 0, right: 0, bottom: 0 };
    expect(needsPicturePatch(element)).toBe(true);

    const plain = createImageElement(doc, image) as ImageElement;
    plain.adjust = { brightness: 0.2 };
    expect(needsPicturePatch(plain)).toBe(true);

    const clipped = createImageElement(doc, image) as ImageElement;
    clipped.clipShape = 'ellipse';
    expect(needsPicturePatch(clipped)).toBe(true);

    const framed = createImageElement(doc, image) as ImageElement;
    framed.cornerRadius = 8;
    expect(needsPicturePatch(framed)).toBe(true);

    const outlined = createImageElement(doc, image) as ImageElement;
    outlined.stroke = { color: '#ff0000', width: 2 };
    expect(needsPicturePatch(outlined)).toBe(true);

    const shadowed = createImageElement(doc, image) as ImageElement;
    shadowed.shadow = { color: '#000000', blur: 4, offsetX: 1, offsetY: 1 };
    expect(needsPicturePatch(shadowed)).toBe(true);

    // 透明度不算：pptxgenjs 自己就会写 a:alphaModFix
    const faded = createImageElement(doc, image) as ImageElement;
    faded.opacity = 0.5;
    expect(needsPicturePatch(faded)).toBe(false);
  });

  it('文本框与形状同样处理', () => {
    const doc = createDoc('text');
    const text = createTextElement(doc, 'hi');
    text.softEdge = { radius: 5 };
    expect(needsPaintPatch(text)).toBe(true);
  });
});

describe('repaintShapeBlock：只换绘制段', () => {
  it('a:xfrm 与 a:prstGeom 原样保留，绘制段被替换', () => {
    const doc = createDoc('repaint');
    const shape = gradientShape(doc);
    const block = shapeBlock(shape.id, '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>');

    const patched = repaintShapeBlock(block, shape);
    expect(patched).toContain(`<a:off x="10" y="20"/>`);
    expect(patched).toContain(`<a:ext cx="${100 * EMU_PER_PX}" cy="${50 * EMU_PER_PX}"/>`);
    expect(patched).toContain('<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>');
    expect(patched).toContain('<a:gradFill');
    // 旧的纯色不能再留着，否则 PowerPoint 读第一个填充
    expect(patched).not.toContain('<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>');
  });

  it('p:spPr 的属性（如 bwMode）保留', () => {
    const doc = createDoc('attrs');
    const shape = gradientShape(doc);
    const block =
      '<p:sp><p:nvSpPr><p:cNvPr id="2" name="syn:x"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
      '<p:spPr bwMode="auto"><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' +
      '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:spPr></p:sp>';

    expect(repaintShapeBlock(block, shape)).toContain('<p:spPr bwMode="auto">');
  });

  it('效果写在填充与描边之后，顺序与手写通道一致', () => {
    const doc = createDoc('effect-order');
    const shape = gradientShape(doc);
    shape.glow = { color: '#38bdf8', radius: 10 };
    shape.stroke = { color: '#000000', width: 2 };

    const paint = paintOf(repaintShapeBlock(shapeBlock(shape.id, ''), shape));
    const gradientAt = paint.indexOf('<a:gradFill');
    const strokeAt = paint.indexOf('<a:ln');
    const effectAt = paint.indexOf('<a:effectLst>');
    expect(gradientAt).toBeGreaterThan(-1);
    expect(strokeAt).toBeGreaterThan(gradientAt);
    expect(effectAt).toBeGreaterThan(strokeAt);
  });

  it('没有 p:spPr / 没有几何时抛错，交给上层记账', () => {
    const doc = createDoc('broken');
    const shape = gradientShape(doc);
    expect(() => repaintShapeBlock('<p:sp></p:sp>', shape)).toThrow('p:spPr');
    expect(() =>
      repaintShapeBlock(
        '<p:sp><p:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:spPr></p:sp>',
        shape,
      ),
    ).toThrow('a:prstGeom');
  });
});

describe('patchSlidePaint：定位、背景与失败安全', () => {
  it('只补「有 marker 且需要补」的形状', () => {
    const doc = createDoc('locate');
    const gradient = gradientShape(doc);
    const plain = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    plain.fill = { type: 'solid', color: '#00ff00' };
    doc.slides[0].elements = [gradient, plain];

    const plainBlock = shapeBlock(plain.id, '<a:solidFill><a:srgbClr val="00FF00"/></a:solidFill>');
    const xml = wrapSlide(
      shapeBlock(gradient.id, '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>') + plainBlock,
    );

    const result = patchSlidePaint(xml, doc.slides[0]);
    expect(result.patched).toBe(1);
    expect(result.failures).toEqual([]);
    expect(result.xml.match(/<a:gradFill/g)).toHaveLength(1);
    // 纯色形状逐字节未变
    expect(result.xml).toContain(plainBlock);
  });

  it('没有 marker 的形状一律不动（例如表格旗标、pptxgenjs 自己的图形）', () => {
    const doc = createDoc('no-marker');
    gradientShape(doc);
    const block = shapeBlock('someone-else', '').replace('syn:someone-else', 'Rectangle 1');
    const result = patchSlidePaint(wrapSlide(block), doc.slides[0]);
    expect(result.patched).toBe(0);
    expect(result.xml).toBe(wrapSlide(block));
  });

  it('渐变背景：没有 p:bg 时插到 p:cSld 之后', () => {
    const doc = createDoc('bg-insert');
    doc.slides[0].background = {
      type: 'gradient',
      angle: 90,
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: '#0000ff' },
      ],
    };
    doc.slides[0].elements = [];

    const result = patchSlidePaint(wrapSlide(''), doc.slides[0]);
    expect(result.xml).toContain('<p:bg><p:bgPr><a:gradFill');
    expect(result.xml.indexOf('<p:bg>')).toBeGreaterThan(result.xml.indexOf('<p:cSld>'));
    // p:bg 必须是 p:cSld 的第一个子节点，否则 PowerPoint 忽略它
    expect(result.xml.indexOf('<p:bg>')).toBeLessThan(result.xml.indexOf('<p:spTree>'));
  });

  it('渐变背景：pptxgenjs 已写的 p:bg 被整块替换，不会出现两个', () => {
    const doc = createDoc('bg-replace');
    doc.slides[0].background = {
      type: 'pattern',
      prst: 'pct10',
      fgColor: '#1f3864',
      bgColor: '#ffffff',
    };
    doc.slides[0].elements = [];

    const xml =
      '<p:sld><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>' +
      '<a:effectLst/></p:bgPr></p:bg><p:spTree/></p:cSld></p:sld>';
    const result = patchSlidePaint(xml, doc.slides[0]);
    expect(result.xml.match(/<p:bg>/g)).toHaveLength(1);
    expect(result.xml).toContain('<a:pattFill prst="pct10">');
    expect(result.xml).not.toContain('<a:srgbClr val="FFFFFF"/></a:solidFill>');
  });

  it('纯色背景不写 p:bg（保持 pptxgenjs 原样）', () => {
    const doc = createDoc('bg-solid');
    doc.slides[0].background = { type: 'solid', color: '#123456' };
    const xml = wrapSlide('');
    expect(patchSlidePaint(xml, doc.slides[0]).xml).toBe(xml);
  });

  it('失败安全：定位到 marker 但结构不自洽 → 保留原字节并记账', () => {
    const doc = createDoc('fail');
    const gradient = gradientShape(doc);
    const block =
      `<p:sp><p:nvSpPr><p:cNvPr id="2" name="syn:${gradient.id}"/><p:cNvSpPr/><p:nvPr/>` +
      `</p:nvSpPr><p:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:spPr></p:sp>`;
    const xml = wrapSlide(block);

    const result = patchSlidePaint(xml, doc.slides[0]);
    expect(result.patched).toBe(0);
    expect(result.xml).toBe(xml);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0].elementId).toBe(gradient.id);
  });

  it('图片填充带 relMap 时正常补 a:blipFill（M3-4）', () => {
    const doc = createDoc('image-fill');
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    shape.fill = { type: 'image', mediaId: image.id, mode: 'tile', scale: 40 };
    doc.slides[0].elements = [shape];

    const block = shapeBlock(shape.id, '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>');
    const result = patchSlidePaint(wrapSlide(block), doc.slides[0], {
      relMap: new Map([[image.id, 'rId7']]),
    });

    expect(result.patched).toBe(1);
    expect(result.failures).toEqual([]);
    expect(result.xml).toContain('<a:blipFill rotWithShape="1">');
    expect(result.xml).toContain('r:embed="rId7"');
    expect(result.xml).toContain('<a:tile tx="0" ty="0" sx="40000" sy="40000"');
    // 原来的纯色兜底必须消失，否则 PowerPoint 读第一个填充
    expect(result.xml).not.toContain('<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>');
  });

  it('图片填充拿不到关系时保留原字节并记账（不写悬空 r:embed）', () => {
    const doc = createDoc('image-fill-missing');
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    shape.fill = { type: 'image', mediaId: 'gone', mode: 'stretch' };
    doc.slides[0].elements = [shape];

    const block = shapeBlock(shape.id, '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>');
    const result = patchSlidePaint(wrapSlide(block), doc.slides[0]);
    expect(result.patched).toBe(0);
    expect(result.xml).toContain(block);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0].reason).toContain('gone');
  });

  it('组合里的子元素同样能被定位（p:grpSp 内的 p:sp）', () => {
    const doc = createDoc('group');
    const inner = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    inner.fill = { type: 'gradient', stops: [{ offset: 0, color: '#000000' }] };
    doc.slides[0].elements = [
      {
        ...createShapeElement(doc, { kind: 'rect', prst: 'rect' }),
        type: 'group',
        children: [inner],
      } as unknown as ShapeElement,
    ];

    const grouped = `<p:grpSp>${shapeBlock(inner.id, '')}</p:grpSp>`;
    const result = patchSlidePaint(wrapSlide(grouped), doc.slides[0]);
    expect(result.patched).toBe(1);
    expect(result.xml).toContain('<a:gradFill');
  });
});

describe('repaintPictureBlock：p:pic 补丁（M3-1）', () => {
  const pictureWith = (doc: SlideDoc): ImageElement => {
    const element = createImageElement(doc, image) as ImageElement;
    doc.slides[0].elements = [element];
    return element;
  };

  it('保留 a:xfrm 与 p:nvPicPr（id / descr / 图片锁），重写 a:blipFill 与 p:spPr', () => {
    const doc = createDoc('pic');
    const element = pictureWith(doc);
    element.crop = { left: 0.1, top: 0.25, right: 0.05, bottom: 0 };
    element.opacity = 0.8;
    // 模型里 brightness/contrast 是百分比整数（-100…100），不是 0~1 的小数
    element.adjust = { brightness: 20, contrast: -10 };

    const patched = repaintPictureBlock(picBlock(element.id), element);
    expect(patched.startsWith('<p:pic>')).toBe(true);
    expect(patched).toContain(`<a:off x="10" y="20"/>`);
    expect(patched).toContain(`descr="preencoded.png"`);
    expect(patched).toContain('<a:picLocks noChangeAspect="1"/>');
    // 关系不能丢，否则图片变空白
    expect(patched).toContain('<a:blip r:embed="rId1">');
    // srcRect 以 1/1000 百分比写（0.1 → 10000）
    expect(patched).toContain('<a:srcRect l="10000" t="25000" r="5000" b="0"/>');
    expect(patched).toContain('<a:alphaModFix amt="80000"/>');
    expect(patched).toContain('<a:lum bright="20%" contrast="-10%"/>');
  });

  it('圆角写成 roundRect，描边与效果按 schema 顺序跟在后面', () => {
    const doc = createDoc('pic-frame');
    const element = pictureWith(doc);
    element.cornerRadius = 10;
    element.stroke = { color: '#ff0000', width: 2 };
    element.glow = { color: '#38bdf8', radius: 8 };
    element.shadow = { color: '#000000', blur: 4, offsetX: 2, offsetY: 2 };

    const paint =
      /<p:spPr>[\s\S]*?<\/p:spPr>/.exec(repaintPictureBlock(picBlock(element.id), element))?.[0] ??
      '';
    // 10 / min(200,100) = 0.1
    expect(paint).toContain(
      '<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 10000"/></a:avLst></a:prstGeom>',
    );
    const strokeAt = paint.indexOf('<a:ln');
    const effectAt = paint.indexOf('<a:effectLst>');
    expect(strokeAt).toBeGreaterThan(-1);
    expect(effectAt).toBeGreaterThan(strokeAt);
  });

  it('clipShape 改写成 p:sp + 图片填充（p:pic 无法裁剪为预设形状）', () => {
    const doc = createDoc('pic-clip');
    const element = pictureWith(doc);
    element.clipShape = 'ellipse';
    element.crop = { left: 0.2, top: 0, right: 0, bottom: 0 };
    element.stroke = { color: '#ff0000', width: 2 };

    const patched = repaintPictureBlock(picBlock(element.id), element);
    expect(patched.startsWith('<p:sp>')).toBe(true);
    expect(patched).toContain('<p:cNvSpPr/>');
    expect(patched).not.toContain('<p:cNvPicPr>');
    expect(patched).toContain('<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>');
    // 图片填充在形状里，关系仍是同一个
    expect(patched).toContain('<a:blipFill rotWithShape="1">');
    expect(patched).toContain('r:embed="rId1"');
    expect(patched).toContain('<a:srcRect l="20000" t="0" r="0" b="0"/>');
    expect(patched).toContain('<a:ln');
  });

  it('没有 a:blip@r:embed 时抛错（关系丢了就没法安全重建）', () => {
    const doc = createDoc('pic-broken');
    const element = pictureWith(doc);
    element.crop = { left: 0.1, top: 0, right: 0, bottom: 0 };
    const block = picBlock(element.id).replace(' r:embed="rId1"', '');
    expect(() => repaintPictureBlock(block, element)).toThrow('r:embed');
  });

  it('patchSlidePaint 能定位并补 p:pic，未标记的图片原样保留', () => {
    const doc = createDoc('pic-patch');
    const element = pictureWith(doc);
    element.crop = { left: 0.1, top: 0, right: 0, bottom: 0 };

    const foreign = picBlock('someone-else').replace('name="syn:someone-else"', 'name="Picture 2"');
    const xml = wrapSlide(picBlock(element.id) + foreign);
    const result = patchSlidePaint(xml, doc.slides[0]);

    expect(result.patched).toBe(1);
    expect(result.failures).toEqual([]);
    expect(result.xml).toContain('<a:srcRect l="10000"');
    expect(result.xml).toContain(foreign);
  });
});

describe('竖排文本补丁（M3-3）', () => {
  const textWithVert = (doc: SlideDoc, vert: 'vert' | 'vert270' | 'wordArtVert') => {
    const element = createTextElement(doc, 'hi') as TextElement;
    element.body.vert = vert;
    doc.slides[0].elements = [element];
    return element;
  };

  it('只有竖排/旋转文本需要补：horz 与无 vert 都不动', () => {
    const doc = createDoc('vert-needs');
    const element = createTextElement(doc, 'hi') as TextElement;
    expect(needsTextVertPatch(element)).toBe(false);

    element.body.vert = 'horz';
    expect(needsTextVertPatch(element)).toBe(false);

    element.body.vert = 'vert270';
    expect(needsTextVertPatch(element)).toBe(true);

    // 形状即使带效果也不写 bodyPr@vert
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    expect(needsTextVertPatch(shape)).toBe(false);
  });

  it('setBodyVert 保留其他属性与子节点，只加/换 vert', () => {
    const withAttrs = setBodyVert(
      textBlock('t1', '<a:bodyPr wrap="none" anchor="ctr"><a:spAutoFit/></a:bodyPr>'),
      'vert270',
    );
    expect(withAttrs).toContain('<a:bodyPr wrap="none" anchor="ctr" vert="vert270">');
    expect(withAttrs).toContain('<a:spAutoFit/>');

    const replaced = setBodyVert(textBlock('t2', '<a:bodyPr vert="horz"/>'), 'vert');
    expect(replaced).toContain('<a:bodyPr vert="vert"/>');
    // 自闭合标签不能被写成 bodyPr/ 这种非法形态
    expect(replaced).not.toContain('<a:bodyPr/');

    const selfClosing = setBodyVert(textBlock('t3', '<a:bodyPr/>'), 'wordArtVert');
    expect(selfClosing).toContain('<a:bodyPr vert="wordArtVert"/>');
  });

  it('setPlaceholderRef：替换已有 p:ph、填满空的 p:nvPr、插到有子节点的 p:nvPr 最前', () => {
    const block = (nvPr: string) =>
      `<p:sp><p:nvSpPr><p:cNvPr id="4" name="x"/><p:cNvSpPr/>${nvPr}</p:nvSpPr><p:spPr/></p:sp>`;

    expect(setPlaceholderRef(block('<p:nvPr/>'), { kind: 'body' })).toContain(
      '<p:nvPr><p:ph type="body"/></p:nvPr>',
    );
    expect(
      setPlaceholderRef(block('<p:nvPr><a:videoFile r:link="rId1"/></p:nvPr>'), {
        kind: 'pic',
        index: '3',
      }),
    ).toContain('<p:nvPr><p:ph type="pic" idx="3"/><a:videoFile r:link="rId1"/></p:nvPr>');
    expect(
      setPlaceholderRef(block('<p:nvPr><p:ph type="body" idx="9"/></p:nvPr>'), {
        kind: 'title',
        index: '1',
      }),
    ).toContain('<p:nvPr><p:ph type="title" idx="1"/></p:nvPr>');

    expect(() => setPlaceholderRef('<p:sp><p:nvSpPr/></p:sp>', { kind: 'body' })).toThrow('p:nvPr');
  });

  it('缺 p:txBody / a:bodyPr 时抛错（交给上层记账）', () => {
    expect(() => setBodyVert('<p:sp></p:sp>', 'vert')).toThrow('p:txBody');
    expect(() => setBodyVert('<p:sp><p:txBody><a:lstStyle/></p:txBody></p:sp>', 'vert')).toThrow(
      'a:bodyPr',
    );
  });

  it('patchSlidePaint 按 marker 补 vert，横排文本框不会被加上 vert', () => {
    const doc = createDoc('vert-patch');
    const vertical = textWithVert(doc, 'vert270');
    doc.slides[0].elements = [vertical];

    const horizontal = createTextElement(doc, 'plain');
    doc.slides[0].elements = [vertical, horizontal];

    const plainBlock = textBlock(horizontal.id);
    const xml = wrapSlide(textBlock(vertical.id) + plainBlock);
    const result = patchSlidePaint(xml, doc.slides[0]);

    // 两个文本框的正文都按模型重写（M5-4），所以都算被补过
    expect(result.patched).toBe(2);
    expect(result.failures).toEqual([]);
    expect(result.xml).toContain('vert="vert270"');
    const plain = new RegExp(
      `<p:sp>(?:(?!</p:sp>)[\\s\\S])*syn:${horizontal.id}[\\s\\S]*?</p:sp>`,
    ).exec(result.xml)?.[0];
    expect(plain).toContain('<a:t>plain</a:t>');
    expect(plain).not.toContain('vert=');
  });

  it('占位符：p:ph 写进 p:nvPr，且与补漆同时命中只计一次', () => {
    const doc = createDoc('placeholder');
    const element = createTextElement(doc, 'hi') as TextElement;
    expect(needsPlaceholderPatch(element)).toBe(false);
    element.placeholder = { kind: 'title', index: '1' };
    expect(needsPlaceholderPatch(element)).toBe(true);
    element.body.vert = 'vert';
    element.glow = { color: '#ffc000', radius: 8 };
    doc.slides[0].elements = [element];

    const result = patchSlidePaint(wrapSlide(textBlock(element.id)), doc.slides[0]);
    expect(result.patched).toBe(1);
    expect(result.failures).toEqual([]);
    expect(result.xml).toContain('<p:nvPr><p:ph type="title" idx="1"/></p:nvPr>');
    expect(result.xml).toContain('vert="vert"');
    expect(result.xml).toContain('<a:effectLst>');
  });

  it('补漆与竖排同时命中时只计一次 patched', () => {
    const doc = createDoc('vert-plus-paint');
    const element = createTextElement(doc, 'hi') as TextElement;
    element.body.vert = 'vert';
    element.glow = { color: '#ffc000', radius: 8 };
    doc.slides[0].elements = [element];

    const result = patchSlidePaint(wrapSlide(textBlock(element.id)), doc.slides[0]);
    expect(result.patched).toBe(1);
    expect(result.xml).toContain('vert="vert"');
    expect(result.xml).toContain('<a:effectLst>');
  });
});

describe('导出诊断（M2-3）：失败可见，但绝不出坏包', () => {
  const fileOf = (bytes: Uint8Array, name: string): File => {
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    return { name, size: bytes.byteLength, arrayBuffer: async () => buffer } as unknown as File;
  };

  /** 形状图片填充 + 光晕：补漆一定会跳过它（media 关系要等 M3-4）*/
  const docWithSkippedPatch = (): SlideDoc => {
    const doc = createDoc('diag');
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    shape.fill = { type: 'image', mediaId: image.id, mode: 'stretch' };
    shape.glow = { color: '#ffc000', radius: 8 };
    doc.slides[0].elements = [shape];
    return doc;
  };

  it('补漆失败写入 diagnostics，导出仍成功且包可读回', async () => {
    const doc = docWithSkippedPatch();
    const diagnostics: PptxExportDiagnostics = { paintPatchFailures: [], chartFallbacks: [] };

    const result = await exportPptxPptxGen(doc, diagnostics);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(diagnostics.paintPatchFailures).toHaveLength(1);

    // 失败安全：保留 pptxgenjs 字节，包必须还能被自己的导入器读回（M2-3 验收）
    const imported = await importPptxFile(fileOf(result.value, 'skipped-patch.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.value.doc.slides[0].elements).toHaveLength(1);
  });

  it('不给 diagnostics 时不崩（其余调用方无需关心）', async () => {
    const result = await exportPptxPptxGen(docWithSkippedPatch());
    expect(result.ok).toBe(true);
  });

  it('exportPptxWithDiagnostics 正常文档诊断为空，并返回同样的字节', async () => {
    const doc = createDoc('clean');
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    shape.fill = {
      type: 'gradient',
      angle: 90,
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: '#0000ff' },
      ],
    };
    doc.slides[0].elements = [shape];

    const result = await exportPptxWithDiagnostics(doc);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.diagnostics.paintPatchFailures).toEqual([]);
    expect(result.value.bytes.byteLength).toBeGreaterThan(0);
    expect(result.value.channel).toBe('pptxgen');
  });

  it('手写通道的结果如实标注 channel，且诊断恒为空', async () => {
    const doc = createDoc('legacy');
    doc.slides[0].elements = [createShapeElement(doc, { kind: 'rect', prst: 'rect' })];

    const result = await exportPptxWithDiagnostics(doc, { channel: 'legacy' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.channel).toBe('legacy');
    expect(result.value.diagnostics.paintPatchFailures).toEqual([]);
  });
});

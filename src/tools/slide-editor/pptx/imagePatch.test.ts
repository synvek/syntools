import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDoc, createImageElement } from '../model/factory';
import type { ImageElement, MediaAsset, SlideDoc } from '../model/types';
import { exportPptx, exportPptxLegacy } from './export';
import { importPptxFile } from './import';

/**
 * M3-1 / M3-2 acceptance: a picture's six attributes survive a round trip through *both* channels.
 *
 * pptxgenjs' `addImage` takes data/x/y/w/h/rotate/flip/transparency only, so crop, brightness/contrast,
 * clip shape, rounding, outline and effects used to disappear silently on the default channel. The
 * `p:pic` patch rebuilds `a:blipFill` + `p:spPr` from `write.ts`'s serializers; the hand-written
 * channel writes the same bytes — and, since M3-2, also writes `a:effectLst` for pictures.
 */

/** 1×1 transparent PNG: `addImage` skips media without bytes, so the fixture has to be real */
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  ),
  (char) => char.charCodeAt(0),
);

/**
 * jsdom never fires `load` for a `blob:` URL, so the importer's `measureImageSize` would burn its 5 s
 * decode timeout on every picture (and `createMediaFromBytes` would then fail). A fake `Image` that
 * loads on the next microtask keeps these round trips honest and fast.
 */
class FakeImage {
  naturalWidth = 1;
  naturalHeight = 1;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_value: string) {
    queueMicrotask(() => this.onload?.());
  }
}

beforeAll(() => {
  vi.stubGlobal('Image', FakeImage as unknown as typeof Image);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const fileOf = (bytes: Uint8Array, name: string): File => {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return { name, size: bytes.byteLength, arrayBuffer: async () => buffer } as unknown as File;
};

const slideXmlOf = async (bytes: Uint8Array): Promise<string> => {
  const zip = await JSZip.loadAsync(bytes);
  return (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
};

function docWithImage(paint: Partial<ImageElement> = {}): SlideDoc {
  const doc = createDoc('image patch');
  const media: MediaAsset = {
    id: 'm1',
    mime: 'image/png',
    width: 200,
    height: 100,
    bytes: PNG,
  };
  doc.media.m1 = media;
  const image = createImageElement(doc, media) as ImageElement;
  image.x = 100;
  image.y = 80;
  image.width = 200;
  image.height = 100;
  Object.assign(image, paint);
  doc.slides[0].elements = [image];
  return doc;
}

const firstImage = (doc: SlideDoc): ImageElement => {
  const element = doc.slides[0].elements[0];
  if (element?.type !== 'image') throw new Error(`第一个元素不是图片：${element?.type}`);
  return element;
};

describe('图片属性往返 · 默认通道（pptxgenjs + p:pic 补丁）', () => {
  it('crop / 亮度 / 圆角 / 描边 / 阴影 / 光晕全部落盘并读回', async () => {
    const doc = docWithImage({
      crop: { left: 0.1, top: 0.2, right: 0.05, bottom: 0 },
      adjust: { brightness: 20, contrast: -10 },
      cornerRadius: 10,
      stroke: { color: '#ff0000', width: 2 },
      shadow: { color: '#000000', blur: 4, offsetX: 2, offsetY: 2 },
      glow: { color: '#38bdf8', radius: 10, opacity: 0.5 },
    });

    const exported = await exportPptx(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const xml = await slideXmlOf(exported.value);
    expect(xml).toContain('<a:srcRect l="10000" t="20000" r="5000" b="0"/>');
    expect(xml).toContain('<a:lum bright="20%" contrast="-10%"/>');
    // 10 / min(200,100) = 0.1 → val 10000；手柄名必须是 roundRect 的 `adj`（写成 `adj1` 会让
    // PowerPoint 判这份 p:pic 不合规、修复整包并丢掉紧邻的兄弟元素）
    expect(xml).toContain('<a:prstGeom prst="roundRect">');
    expect(xml).toContain('<a:gd name="adj" fmla="val 10000"/>');
    expect(xml).toContain('<a:ln');
    expect(xml).toContain('<a:outerShdw');
    expect(xml).toContain('<a:glow rad=');

    const imported = await importPptxFile(fileOf(exported.value, 'image-pptxgen.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    const back = firstImage(imported.value.doc);
    expect(back.crop).toEqual({ left: 0.1, top: 0.2, right: 0.05, bottom: 0 });
    expect(back.adjust).toMatchObject({ brightness: 20, contrast: -10 });
    expect(back.cornerRadius).toBe(10);
    expect(back.stroke).toMatchObject({ color: '#ff0000', width: 2 });
    expect(back.shadow).toMatchObject({ blur: 4, offsetX: 2, offsetY: 2 });
    expect(back.glow).toMatchObject({ color: '#38bdf8', radius: 10, opacity: 0.5 });
  });

  it('clipShape 改写成「形状 + 图片填充」，读回仍是裁剪图片', async () => {
    const doc = docWithImage({
      clipShape: 'ellipse',
      crop: { left: 0.2, top: 0, right: 0, bottom: 0 },
      stroke: { color: '#ff0000', width: 2 },
    });

    const exported = await exportPptx(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const xml = await slideXmlOf(exported.value);
    // p:pic 无法裁剪为预设形状 → 必须是 p:sp + 图片填充（与手写通道同一表示）
    expect(xml).toContain('<p:sp>');
    expect(xml).toContain('<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>');
    expect(xml).toContain('<a:blipFill rotWithShape="1">');
    expect(xml).toContain('<a:srcRect l="20000" t="0" r="0" b="0"/>');
    expect(xml).not.toContain('<p:pic>');

    const imported = await importPptxFile(fileOf(exported.value, 'image-clip.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    const back = firstImage(imported.value.doc);
    expect(back.clipShape).toBe('ellipse');
    expect(back.crop).toEqual({ left: 0.2, top: 0, right: 0, bottom: 0 });
    expect(back.stroke).toMatchObject({ color: '#ff0000', width: 2 });
  });

  it('图片效果不再计入损失清单（能力矩阵与实际行为一致）', async () => {
    const doc = docWithImage({ glow: { color: '#38bdf8', radius: 10 } });
    const exported = await exportPptx(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const imported = await importPptxFile(fileOf(exported.value, 'glow.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(firstImage(imported.value.doc).glow).toMatchObject({ radius: 10 });
  });
});

describe('图片属性往返 · 手写通道（M3-2 补齐 effectLst）', () => {
  it('crop / 亮度 / 圆角 / 描边 / 阴影 / 光晕同样往返', async () => {
    const doc = docWithImage({
      crop: { left: 0.05, top: 0, right: 0.1, bottom: 0.15 },
      adjust: { brightness: -30, contrast: 25 },
      cornerRadius: 6,
      stroke: { color: '#00ff00', width: 3 },
      shadow: { color: '#000000', blur: 6, offsetX: 3, offsetY: 3 },
      softEdge: { radius: 5 },
    });

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const xml = await slideXmlOf(exported.value);
    expect(xml).toContain('<a:srcRect l="5000" t="0" r="10000" b="15000"/>');
    expect(xml).toContain('<a:lum bright="-30%" contrast="25%"/>');
    expect(xml).toContain('<a:effectLst>');
    expect(xml).toContain('<a:softEdge');

    const imported = await importPptxFile(fileOf(exported.value, 'image-legacy.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    const back = firstImage(imported.value.doc);
    expect(back.crop).toEqual({ left: 0.05, top: 0, right: 0.1, bottom: 0.15 });
    expect(back.adjust).toMatchObject({ brightness: -30, contrast: 25 });
    expect(back.cornerRadius).toBe(6);
    expect(back.stroke).toMatchObject({ color: '#00ff00', width: 3 });
    expect(back.shadow).toMatchObject({ blur: 6, offsetX: 3, offsetY: 3 });
    expect(back.softEdge).toEqual({ radius: 5 });
  });
});

import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDoc, createIconElement } from '../model/factory';
import type { IconElement, SlideDoc } from '../model/types';
import { exportPptx, exportPptxLegacy } from './export';

/**
 * M4-2: a built-in icon is a vector on the canvas but neither writer can emit an SVG path, so both
 * channels rasterize it to PNG and insert a picture. The failure modes worth pinning down:
 * 1. without canvas the icon used to vanish (legacy returned `''`) — now it degrades to a labelled box;
 * 2. the rasterized bitmap needs a media part **and** a slide relationship, or the frame is empty;
 * 3. identical icons share one media part instead of bloating the package.
 */

// 1×1 transparent PNG (stands in for the canvas output)
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

class FakeImage {
  naturalWidth = 24;
  naturalHeight = 24;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_value: string) {
    queueMicrotask(() => this.onload?.());
  }
}

/** jsdom's canvas is inert; this stubs just enough for `rasterizeIconPng` to produce bytes */
function stubCanvas(): void {
  vi.stubGlobal('Image', FakeImage as unknown as typeof Image);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: () => undefined,
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    `data:image/png;base64,${PNG_BASE64}`,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function docWithIcons(count = 1): SlideDoc {
  const doc = createDoc('icons');
  const icons: IconElement[] = [];
  for (let index = 0; index < count; index += 1) {
    const icon = createIconElement(doc, 'star') as IconElement;
    icon.x = 100 + index * 60;
    icon.y = 100;
    icon.width = 32;
    icon.height = 32;
    icons.push(icon);
  }
  doc.slides[0].elements = icons;
  return doc;
}

const slideXmlOf = async (bytes: Uint8Array): Promise<string> => {
  const zip = await JSZip.loadAsync(bytes);
  return (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
};

describe('手写通道图标栅格化（M4-2）', () => {
  it('栅格化成功时写成 p:pic，并带上媒体部件与关系', async () => {
    stubCanvas();
    const exported = await exportPptxLegacy(docWithIcons(1));
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const xml = await slideXmlOf(exported.value);
    expect(xml).toContain('<p:pic>');
    const rId = /<a:blip r:embed="(rId\d+)"/.exec(xml)?.[1] ?? '';
    expect(rId).not.toBe('');

    const zip = await JSZip.loadAsync(exported.value);
    expect(zip.file('ppt/media/image1.png')).not.toBeNull();
    const rels = (await zip.file('ppt/slides/_rels/slide1.xml.rels')?.async('string')) ?? '';
    expect(rels).toContain(`Id="${rId}"`);
    expect(rels).toContain('Target="../media/image1.png"');

    const types = (await zip.file('[Content_Types].xml')?.async('string')) ?? '';
    expect(types).toMatch(/Extension="png"/);
  });

  it('相同图标只入包一次，两页/两处各有一条关系', async () => {
    stubCanvas();
    const exported = await exportPptxLegacy(docWithIcons(2));
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const zip = await JSZip.loadAsync(exported.value);
    const media = Object.keys(zip.files).filter(
      (name) => name.startsWith('ppt/media/') && !zip.files[name]?.dir,
    );
    expect(media).toEqual(['ppt/media/image1.png']);

    const xml = await slideXmlOf(exported.value);
    const embeds = [...xml.matchAll(/<a:blip r:embed="(rId\d+)"/g)].map((match) => match[1]);
    expect(embeds).toHaveLength(2);
    // 同一页相同的图标共用一条关系（因此也共用一份媒体）
    expect(new Set(embeds).size).toBe(1);
    const rels = (await JSZip.loadAsync(exported.value)).file('ppt/slides/_rels/slide1.xml.rels');
    const relsXml = (await rels?.async('string')) ?? '';
    expect(relsXml.match(/Target="\.\.\/media\/image1\.png"/g)).toHaveLength(1);
  });

  it('没有 canvas 时退化为带文案的占位框，不再凭空消失', async () => {
    const exported = await exportPptxLegacy(docWithIcons(1));
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const xml = await slideXmlOf(exported.value);
    expect(xml).toContain('<p:sp>');
    expect(xml).toContain('Icon: star');
    expect(xml).not.toContain('<p:pic>');

    const zip = await JSZip.loadAsync(exported.value);
    const media = Object.keys(zip.files).filter(
      (name) => name.startsWith('ppt/media/') && !zip.files[name]?.dir,
    );
    expect(media).toEqual([]);
  });
});

describe('默认通道图标栅格化', () => {
  it('栅格化后作为图片插入（与原实现一致）', async () => {
    stubCanvas();
    const exported = await exportPptx(docWithIcons(1));
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const xml = await slideXmlOf(exported.value);
    expect(xml).toContain('<p:pic>');
    const zip = await JSZip.loadAsync(exported.value);
    expect(Object.keys(zip.files).some((name) => name.startsWith('ppt/media/'))).toBe(true);
  });

  it('没有 canvas 时退化为占位框（原有兜底）', async () => {
    const exported = await exportPptx(docWithIcons(1));
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(await slideXmlOf(exported.value)).toContain('Icon: star');
  });
});

import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAudioElement, createDoc, createVideoElement } from '../model/factory';
import type { AudioElement, MediaAsset, VideoElement } from '../model/types';
import { exportPptxLegacy } from './export';
import { importPptxFile } from './import';
import { contentTypes } from './templates';
import { MEDIA_POSTER_FALLBACK_ID, elementXml, slideRelsXml } from './write';

afterEach(() => {
  vi.unstubAllGlobals();
});

const fileOf = (bytes: Uint8Array, name: string): File => {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return { name, size: bytes.byteLength, arrayBuffer: async () => buffer } as unknown as File;
};

/**
 * M2-1：视频 / 音频导出。
 *
 * PowerPoint 把媒体存成 `p:pic` + `a:videoFile`/`a:audioFile`，还要一条 2010 的 media 关系
 * （`p14:media` 引用）。这组断言把结构钉住：缺任意一条，PowerPoint 打开就是不播或报损坏。
 */

const MP4_BYTES = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const MP3_BYTES = Uint8Array.from([0x49, 0x44, 0x33, 0x04, 0, 0, 0]);

function media(id: string, mime: string, bytes: Uint8Array): MediaAsset {
  return {
    id,
    mime,
    bytes,
    width: 320,
    height: 180,
    kind: mime.startsWith('audio/') ? 'audio' : 'video',
  };
}

function videoFrom(doc = createDoc('media')): VideoElement {
  return createVideoElement(doc, media('vid', 'video/mp4', MP4_BYTES)) as VideoElement;
}

describe('媒体元素 → p:pic', () => {
  it('视频写 a:videoFile + p14:media + 封面 blip', () => {
    const video = videoFrom();
    video.posterMediaId = 'poster';
    const xml = elementXml(
      video,
      new Map([
        ['vid', 'rId2'],
        ['poster', 'rId3'],
      ]),
    );

    expect(xml.startsWith('<p:pic>')).toBe(true);
    expect(xml).toContain('<a:videoFile r:link="rId2"/>');
    expect(xml).toContain('action="ppaction://media"');
    // p14:media 用派生 id，对应 slideRelsXml 里额外写出的 media 关系
    expect(xml).toContain('r:embed="rId2-media"');
    expect(xml).toContain('<a:blip r:embed="rId3"/>');
    // spPr 必须有 xfrm，否则 PowerPoint 按 0×0 渲染
    expect(xml).toContain('<a:xfrm>');
    expect(xml).toContain('<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>');
  });

  it('没有封面时用兜底透明 PNG 的 rId', () => {
    const video = videoFrom();
    const xml = elementXml(
      video,
      new Map([
        ['vid', 'rId2'],
        [MEDIA_POSTER_FALLBACK_ID, 'rId3'],
      ]),
    );

    expect(xml).toContain('<a:blip r:embed="rId3"/>');
  });

  it('音频写 a:audioFile', () => {
    const doc = createDoc('media');
    const audio = createAudioElement(doc, media('aud', 'audio/mpeg', MP3_BYTES)) as AudioElement;
    const xml = elementXml(
      audio,
      new Map([
        ['aud', 'rId2'],
        [MEDIA_POSTER_FALLBACK_ID, 'rId3'],
      ]),
    );

    expect(xml).toContain('<a:audioFile r:link="rId2"/>');
    expect(xml).not.toContain('a:videoFile');
  });

  it('媒体 rId 缺失时不写元素（避免悬空引用）', () => {
    expect(elementXml(videoFrom(), new Map())).toBe('');
  });
});

describe('slide rels 与 Content Types', () => {
  it('视频关系用 video Type，并补一条 2010 media 关系', () => {
    const xml = slideRelsXml([{ rId: 'rId2', target: 'media1.mp4', type: 'video' }]);

    expect(xml).toContain(
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/video" Target="../media/media1.mp4"/>',
    );
    expect(xml).toContain(
      '<Relationship Id="rId2-media" Type="http://schemas.microsoft.com/office/2007/relationships/media" Target="../media/media1.mp4"/>',
    );
  });

  it('音频关系用 audio Type', () => {
    const xml = slideRelsXml([{ rId: 'rId2', target: 'media1.mp3', type: 'audio' }]);
    expect(xml).toContain('relationships/audio');
    expect(xml).toContain('Id="rId2-media"');
  });

  it('图片关系保持原样（没有派生关系）', () => {
    const xml = slideRelsXml([{ rId: 'rId2', target: 'media1.png' }]);
    expect(xml).toContain('relationships/image');
    expect(xml).not.toContain('-media');
  });

  it('Content Types 声明 mp4 / mp3 等默认扩展名', () => {
    const xml = contentTypes(createDoc('media'));
    expect(xml).toContain('<Default Extension="mp4" ContentType="video/mp4"/>');
    expect(xml).toContain('<Default Extension="webm" ContentType="video/webm"/>');
    expect(xml).toContain('<Default Extension="mp3" ContentType="audio/mpeg"/>');
  });
});

describe('整包导出（legacy 通道）', () => {
  it('往返：导入还原成 video 元素，1×1 兜底封面被过滤', async () => {
    // 兜底封面是 1×1 PNG，导入时仍会走一次解码；jsdom 的 blob: URL 不会触发事件，必须 stub
    class OnePixelImage {
      naturalWidth = 1;
      naturalHeight = 1;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', OnePixelImage);

    const doc = createDoc('media');
    const asset = media('vid', 'video/mp4', MP4_BYTES);
    doc.media[asset.id] = asset;
    doc.slides[0].elements = [createVideoElement(doc, asset)];

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const imported = await importPptxFile(fileOf(exported.value, 'media.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    const element = imported.value.doc.slides[0].elements[0];
    expect(element.type).toBe('video');
    if (element.type !== 'video') return;
    expect(imported.value.doc.media[element.mediaId].mime).toBe('video/mp4');
    // 导出侧补的占位封面不是用户选的图，导入时不该污染文档
    expect(element.posterMediaId).toBeUndefined();
    expect(element.playTrigger).toBe('click');
  });

  it('往返：导入还原成 audio 元素，媒体字节与 kind 一起回来', async () => {
    class OnePixelImage {
      naturalWidth = 1;
      naturalHeight = 1;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', OnePixelImage);

    const doc = createDoc('media');
    const asset = media('aud', 'audio/mpeg', MP3_BYTES);
    doc.media[asset.id] = asset;
    doc.slides[0].elements = [createAudioElement(doc, asset)];

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const imported = await importPptxFile(fileOf(exported.value, 'audio.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    // 音频不再被记成“不支持”，也不应该出现占位框
    expect(imported.value.report.skipped).not.toContain('audio');
    const element = imported.value.doc.slides[0].elements[0];
    expect(element.type).toBe('audio');
    if (element.type !== 'audio') return;
    const restored = imported.value.doc.media[element.mediaId];
    expect(restored.mime).toBe('audio/mpeg');
    expect(restored.bytes).toEqual(MP3_BYTES);
    expect(element.playTrigger).toBe('click');
  });

  it('媒体写进 ppt/media，无封面视频带上兜底图，slide rels 指向真实文件', async () => {
    const doc = createDoc('media');
    const asset = media('vid', 'video/mp4', MP4_BYTES);
    doc.media[asset.id] = asset;
    doc.slides[0].elements = [createVideoElement(doc, asset)];

    const result = await exportPptxLegacy(doc);
    expect(result.ok).toBe(true);
    const bytes = (result as { ok: true; value: Uint8Array }).value;
    const zip = await JSZip.loadAsync(bytes);

    // media1 = 视频本体；image2 = 兜底封面（1×1 PNG，图片沿用 imageN 命名）
    expect(zip.file('ppt/media/media1.mp4')).not.toBeNull();
    expect(zip.file('ppt/media/image2.png')).not.toBeNull();

    const slide = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    expect(slide).toContain('<a:videoFile r:link="rId2"/>');
    expect(slide).toContain('<a:blip r:embed="rId3"/>');

    const rels = (await zip.file('ppt/slides/_rels/slide1.xml.rels')?.async('string')) ?? '';
    expect(rels).toContain('relationships/video');
    expect(rels).toContain('../media/media1.mp4');
    expect(rels).toContain('Id="rId2-media"');
  });
});

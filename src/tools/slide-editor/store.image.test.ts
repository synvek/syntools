import { beforeEach, describe, expect, it } from 'vitest';
import { createDoc, createImageElement, createShapeElement } from './model/factory';
import type { ImageElement, MediaAsset } from './model/types';
import { useSlideStore } from './store';

/** M2-2：替换图片只换 mediaId，框体 / 裁剪 / 色调保持 */

function reset(): void {
  useSlideStore.setState({
    doc: createDoc('image'),
    slideIndex: 0,
    selection: [],
    past: [],
    future: [],
    report: null,
    pathEditId: null,
    activePathNode: null,
    groupPath: [],
    activeCell: null,
    viewMode: 'normal',
    masterKind: 'master',
    masterIndex: 0,
  });
}

function asset(id: string): MediaAsset {
  return { id, mime: 'image/png', width: 8, height: 6, bytes: new Uint8Array([1, 2, 3]) };
}

function setup(): string {
  const store = useSlideStore.getState();
  const first = asset('media-a');
  useSlideStore.setState({
    doc: { ...store.doc, media: { ...store.doc.media, [first.id]: first } },
  });
  const image = createImageElement(useSlideStore.getState().doc, first) as ImageElement;
  image.crop = { left: 0.1, top: 0.2, right: 0, bottom: 0 };
  image.adjust = { brightness: 20 };
  image.width = 320;
  image.height = 200;
  useSlideStore.getState().addElement(image);
  return image.id;
}

function imageOf(id: string): ImageElement {
  const elements = useSlideStore.getState().doc.slides[0].elements;
  return elements.find((element) => element.id === id) as ImageElement;
}

describe('replaceImageMedia', () => {
  beforeEach(reset);

  it('只换 mediaId：位置、尺寸、裁剪、色调全部保留', () => {
    const id = setup();
    const before = imageOf(id);
    const next = asset('media-b');

    useSlideStore.getState().replaceImageMedia(id, next);

    const after = imageOf(id);
    expect(after.mediaId).toBe('media-b');
    expect([after.x, after.y, after.width, after.height]).toEqual([
      before.x,
      before.y,
      before.width,
      before.height,
    ]);
    expect(after.crop).toEqual({ left: 0.1, top: 0.2, right: 0, bottom: 0 });
    expect(after.adjust).toEqual({ brightness: 20 });
  });

  it('新素材并入 doc.media，旧素材保留（可能被其它元素共用）', () => {
    const id = setup();
    useSlideStore.getState().replaceImageMedia(id, asset('media-b'));

    const media = useSlideStore.getState().doc.media;
    expect(Object.keys(media).sort()).toEqual(['media-a', 'media-b']);
  });

  it('一步撤销恢复原图', () => {
    const id = setup();
    useSlideStore.getState().replaceImageMedia(id, asset('media-b'));
    expect(imageOf(id).mediaId).toBe('media-b');

    useSlideStore.getState().undo();

    expect(imageOf(id).mediaId).toBe('media-a');
  });

  it('非图片元素不做任何改动', () => {
    const shape = createShapeElement(useSlideStore.getState().doc, { kind: 'rect', prst: 'rect' });
    useSlideStore.getState().addElement(shape);
    const before = useSlideStore.getState().doc.slides[0].elements;

    useSlideStore.getState().replaceImageMedia(shape.id, asset('media-c'));

    expect(useSlideStore.getState().doc.slides[0].elements).toBe(before);
    expect(useSlideStore.getState().doc.media['media-c']).toBeUndefined();
  });
});

/** M2-2：压缩即就地重编码，mediaId 不变才能让同一素材的所有引用一起刷新 */
describe('updateImageMedia', () => {
  beforeEach(reset);

  it('就地更新字节与像素尺寸，元素的 mediaId 不变', () => {
    const id = setup();
    const before = useSlideStore.getState().doc.media['media-a'];
    const next: MediaAsset = {
      id: 'media-a',
      mime: 'image/jpeg',
      width: 4,
      height: 3,
      bytes: new Uint8Array([9, 9]),
    };

    useSlideStore.getState().updateImageMedia('media-a', next);

    const media = useSlideStore.getState().doc.media['media-a'];
    expect(media.bytes).toBe(next.bytes);
    expect([media.mime, media.width, media.height]).toEqual(['image/jpeg', 4, 3]);
    expect(imageOf(id).mediaId).toBe('media-a');
    expect(media).not.toBe(before);
  });

  it('传入新 id 时强制写回原 mediaId（否则元素引用会断）', () => {
    setup();

    useSlideStore.getState().updateImageMedia('media-a', asset('media-x'));

    const doc = useSlideStore.getState().doc;
    expect(doc.media['media-a'].id).toBe('media-a');
    expect(doc.media['media-x']).toBeUndefined();
  });

  it('一步撤销恢复原字节', () => {
    setup();
    const original = useSlideStore.getState().doc.media['media-a'].bytes;

    useSlideStore.getState().updateImageMedia('media-a', {
      id: 'media-a',
      mime: 'image/png',
      width: 2,
      height: 2,
      bytes: new Uint8Array([7]),
    });
    expect(useSlideStore.getState().doc.media['media-a'].bytes).not.toBe(original);

    useSlideStore.getState().undo();

    expect(useSlideStore.getState().doc.media['media-a'].bytes).toBe(original);
  });

  it('未知素材或无字节时不做改动', () => {
    setup();
    const doc = useSlideStore.getState().doc;

    useSlideStore.getState().updateImageMedia('missing', asset('missing'));
    expect(useSlideStore.getState().doc).toBe(doc);

    useSlideStore.getState().updateImageMedia('media-a', {
      id: 'media-a',
      mime: 'image/png',
      width: 1,
      height: 1,
    });
    expect(useSlideStore.getState().doc).toBe(doc);
  });
});

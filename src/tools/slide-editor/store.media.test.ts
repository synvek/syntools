import { beforeEach, describe, expect, it } from 'vitest';
import {
  createAudioElement,
  createDoc,
  createTextElement,
  createVideoElement,
} from './model/factory';
import type { AudioElement, MediaAsset, VideoElement } from './model/types';
import { useSlideStore } from './store';

/** M2-1：视频 / 音频元素的插入、参数修改与换媒体 */

function reset(): void {
  useSlideStore.setState({
    doc: createDoc('media'),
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

function asset(id: string, mime = 'video/mp4'): MediaAsset {
  return {
    id,
    mime,
    bytes: new Uint8Array([1, 2, 3]),
    width: 320,
    height: 180,
    kind: mime.startsWith('audio/') ? 'audio' : 'video',
  };
}

function elements() {
  return useSlideStore.getState().doc.slides[0].elements;
}

describe('媒体元素', () => {
  beforeEach(reset);

  it('视频：默认单击播放，尺寸按页面 70% 收敛', () => {
    const doc = useSlideStore.getState().doc;
    const media = asset('vid');
    const video = createVideoElement(doc, media) as VideoElement;

    expect(video.type).toBe('video');
    expect(video.mediaId).toBe('vid');
    expect(video.playTrigger).toBe('click');
    expect(video.width).toBeLessThanOrEqual(doc.width * 0.7);
    expect(video.height).toBeLessThanOrEqual(doc.height * 0.7);
  });

  it('视频没有元数据尺寸时用 16:9 兜底', () => {
    const doc = useSlideStore.getState().doc;
    const video = createVideoElement(doc, { ...asset('vid'), width: 0, height: 0 }) as VideoElement;

    expect(video.width / video.height).toBeCloseTo(16 / 9, 1);
  });

  it('音频：固定条状占位', () => {
    const doc = useSlideStore.getState().doc;
    const audio = createAudioElement(doc, asset('aud', 'audio/mpeg')) as AudioElement;

    expect(audio.type).toBe('audio');
    expect([audio.width, audio.height]).toEqual([280, 72]);
    expect(audio.playTrigger).toBe('click');
  });

  it('插入后可以改播放触发与循环', () => {
    const doc = useSlideStore.getState().doc;
    const video = createVideoElement(doc, asset('vid'));
    useSlideStore.getState().addElement(video);

    useSlideStore.getState().patchElement(video.id, { playTrigger: 'auto', loop: true } as never);

    const after = elements()[0] as VideoElement;
    expect(after.playTrigger).toBe('auto');
    expect(after.loop).toBe(true);
  });

  it('replaceElementMedia 只换 mediaId，播放参数与框体保持', () => {
    const doc = useSlideStore.getState().doc;
    const video = createVideoElement(doc, asset('vid')) as VideoElement;
    video.playTrigger = 'auto';
    video.loop = true;
    useSlideStore.getState().addElement(video);

    useSlideStore.getState().replaceElementMedia(video.id, asset('vid-2'));

    const after = elements()[0] as VideoElement;
    expect(after.mediaId).toBe('vid-2');
    expect(after.playTrigger).toBe('auto');
    expect(after.loop).toBe(true);
    expect([after.width, after.height, after.x, after.y]).toEqual([
      video.width,
      video.height,
      video.x,
      video.y,
    ]);
  });

  it('replaceElementMedia 对文本元素不做任何改动', () => {
    const doc = useSlideStore.getState().doc;
    const text = createTextElement(doc, 'hello');
    useSlideStore.getState().addElement(text);
    const before = useSlideStore.getState().doc;

    useSlideStore.getState().replaceElementMedia(text.id, asset('vid-3'));

    expect(useSlideStore.getState().doc).toBe(before);
    expect(useSlideStore.getState().doc.media['vid-3']).toBeUndefined();
  });
});

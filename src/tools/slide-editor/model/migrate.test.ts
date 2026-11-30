import { describe, expect, it } from 'vitest';
import { createDoc, createSlide } from './factory';
import { CURRENT_SCHEMA_VERSION, migrateDoc } from './migrate';

/** Schema upgrades: v3 adds document-level comment threads (P1-2) */

describe('migrateDoc', () => {
  it('adds an empty comment list when reading a v2 document', () => {
    const current = createDoc('legacy');
    const legacy = { ...current, comments: undefined, schemaVersion: 2 };
    const migrated = migrateDoc(legacy);
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.comments).toEqual([]);
  });

  it('adds an empty section list when reading a v4 document, dropping stale boundaries', () => {
    const current = createDoc('sections');
    expect(migrateDoc({ ...current, sections: undefined, schemaVersion: 4 }).sections).toEqual([]);

    current.slides.push(createSlide(), createSlide());
    const stale = {
      ...current,
      sections: [
        { id: 'a', name: 'A', startSlideId: current.slides[0].id },
        { id: 'b', name: 'B', startSlideId: 'deleted-slide' },
        { id: 'c', name: 'C', startSlideId: current.slides[2].id },
      ],
      schemaVersion: 4,
    };
    expect(migrateDoc(stale).sections?.map((item) => item.name)).toEqual(['A', 'C']);
  });

  it('keeps existing threads and is idempotent', () => {
    const current = createDoc('current');
    const withThread = {
      ...current,
      comments: [
        {
          id: 't1',
          anchor: { kind: 'page' as const, slideId: current.slides[0].id, x: 1, y: 2 },
          resolved: false,
          comments: [{ id: 'c1', author: '甲', createdAt: 1, body: '内容' }],
        },
      ],
    };
    const migrated = migrateDoc({ ...withThread, schemaVersion: 2 });
    expect(migrated.comments).toHaveLength(1);
    expect(migrateDoc(migrated)).toBe(migrated);
  });

  it('backfills MediaAsset.kind when reading a v5 document (M2-1)', () => {
    const legacy = {
      ...createDoc('media'),
      media: {
        img: { id: 'img', mime: 'image/png', width: 1, height: 1, bytes: new Uint8Array([1]) },
        vid: { id: 'vid', mime: 'video/mp4', width: 0, height: 0, bytes: new Uint8Array([2]) },
        aud: { id: 'aud', mime: 'audio/mpeg', width: 0, height: 0, bytes: new Uint8Array([3]) },
      },
      schemaVersion: 5,
    };
    const migrated = migrateDoc(legacy);

    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.media.img.kind).toBe('image');
    expect(migrated.media.vid.kind).toBe('video');
    expect(migrated.media.aud.kind).toBe('audio');
  });

  it('falls back to an empty list for corrupt data', () => {
    const legacy = { ...createDoc('corrupt'), comments: null as never, schemaVersion: 1 };
    expect(migrateDoc(legacy).comments).toEqual([]);
  });

  it('normalizes animations/transition written by an older schema', () => {
    const current = createDoc('legacy-animations');
    const legacy = {
      ...current,
      schemaVersion: 3,
      // 旧版本可能写着未支持的效果/越界时长：这里故意用非法值喂给迁移
      slides: current.slides.map((slide) => ({
        ...slide,
        transition: { type: 'dissolve', duration: 99999 } as never,
        animations: [
          { id: 'a', elementId: 'el-1', effect: 'fadeIn', duration: 1 },
          { id: 'b', elementId: 'el-2', effect: 'spin' },
        ] as never,
      })),
    };

    const migrated = migrateDoc(legacy);
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    // 不认识的切换整条丢掉：播放层与导出层都不用再判断一次
    expect(migrated.slides[0].transition).toBeUndefined();
    expect(migrated.slides[0].animations).toHaveLength(1);
    expect(migrated.slides[0].animations?.[0]).toMatchObject({ id: 'a', duration: 100 });
  });
});

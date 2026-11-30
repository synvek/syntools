import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearDraft, LEGACY_DRAFT_KEY, readDraft, resetDraftStore, writeDraft } from './draft';
import { createDoc, createImageElement } from './model/factory';
import type { MediaAsset, SlideDoc } from './model/types';

const FALLBACK_DRAFT_KEY = 'syntools:slide-editor.draft.v2';

/** A deck with one registered image asset and one image element on the first slide */
function deckWithImage(name: string, bytes: Uint8Array): SlideDoc {
  const asset: MediaAsset = {
    id: 'img-1',
    mime: 'image/png',
    width: 1200,
    height: 800,
    bytes,
  };
  const doc = createDoc(name);
  const slide = doc.slides[0];
  return {
    ...doc,
    media: { ...doc.media, [asset.id]: asset },
    slides: [{ ...slide, elements: [createImageElement(doc, asset)] }],
  };
}

/** The legacy v1 shape: base64 media inline in the JSON payload */
function legacyBlob(doc: SlideDoc, savedAt: number): string {
  const media: Record<string, unknown> = {};
  for (const [id, asset] of Object.entries(doc.media)) {
    media[id] = {
      id: asset.id,
      mime: asset.mime,
      width: asset.width,
      height: asset.height,
      data: btoa(String.fromCharCode(...(asset.bytes ?? new Uint8Array()))),
    };
  }
  return JSON.stringify({ doc: { ...doc, media }, savedAt });
}

beforeEach(async () => {
  localStorage.clear();
  await resetDraftStore();
});

afterEach(async () => {
  localStorage.clear();
  vi.unstubAllGlobals();
  await resetDraftStore();
});

describe('slide draft', () => {
  it('keeps media bytes across a write and read', async () => {
    const doc = deckWithImage('deck', new Uint8Array([1, 2, 3, 4, 5]));

    const outcome = await writeDraft(doc);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.storage).toBe('indexeddb');
    expect(outcome.mediaDropped).toBe(false);

    const restored = await readDraft();
    expect(restored).not.toBeNull();
    expect(restored?.doc.name).toBe('deck');
    expect(restored?.doc.slides).toHaveLength(1);
    expect(restored?.doc.slides[0].elements[0].type).toBe('image');
    expect(Array.from(restored?.doc.media['img-1'].bytes ?? [])).toEqual([1, 2, 3, 4, 5]);
    expect(restored?.mediaDropped).toBe(false);
  });

  it('drops media bytes over the limit and reports it instead of staying silent', async () => {
    const doc = deckWithImage('too-big', new Uint8Array(64));

    const outcome = await writeDraft(doc, { mediaLimit: 16 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok || !outcome.mediaDropped) return;
    expect(outcome.dropReason).toBe('too-large');

    const restored = await readDraft();
    expect(restored?.mediaDropped).toBe(true);
    // Model stays usable: slides and elements survive, only the bytes are gone
    expect(restored?.doc.name).toBe('too-big');
    expect(restored?.doc.slides[0].elements[0].type).toBe('image');
    expect(restored?.doc.media['img-1'].bytes).toBeUndefined();
  });

  it('migrates a v1 localStorage draft into IndexedDB once', async () => {
    const legacyDoc = deckWithImage('legacy', new Uint8Array([9, 9, 9]));
    localStorage.setItem(LEGACY_DRAFT_KEY, legacyBlob(legacyDoc, 1234));

    const restored = await readDraft();
    expect(restored?.doc.name).toBe('legacy');
    expect(restored?.savedAt).toBe(1234);
    expect(Array.from(restored?.doc.media['img-1'].bytes ?? [])).toEqual([9, 9, 9]);
    expect(localStorage.getItem(LEGACY_DRAFT_KEY)).toBeNull();

    // The second read comes from IndexedDB, not from the removed legacy key
    const again = await readDraft();
    expect(again?.doc.name).toBe('legacy');
    expect(Array.from(again?.doc.media['img-1'].bytes ?? [])).toEqual([9, 9, 9]);
  });

  it('returns null for a corrupt legacy payload', async () => {
    await resetDraftStore();
    vi.stubGlobal('indexedDB', undefined);
    localStorage.setItem(LEGACY_DRAFT_KEY, '{not-json');

    await expect(readDraft()).resolves.toBeNull();
  });

  it('falls back to localStorage when IndexedDB is unavailable', async () => {
    await resetDraftStore();
    vi.stubGlobal('indexedDB', undefined);

    const doc = deckWithImage('fallback', new Uint8Array([7]));
    const outcome = await writeDraft(doc);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.storage).toBe('localstorage');
    expect(outcome.mediaDropped).toBe(false);
    expect(localStorage.getItem(FALLBACK_DRAFT_KEY)).not.toBeNull();

    const restored = await readDraft();
    expect(restored?.doc.name).toBe('fallback');
    expect(Array.from(restored?.doc.media['img-1'].bytes ?? [])).toEqual([7]);
  });

  it('clears both stores', async () => {
    await writeDraft(createDoc('to-clear'));
    await clearDraft();
    await expect(readDraft()).resolves.toBeNull();
  });
});

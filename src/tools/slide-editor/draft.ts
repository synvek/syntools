import { migrateDoc } from './model/migrate';
import type { MediaAsset, SlideDoc } from './model/types';

/**
 * Local draft (never leaves the browser).
 *
 * Differences from the previous localStorage implementation:
 * - Model and media bytes are stored separately in IndexedDB: `Uint8Array` goes in as an
 *   `ArrayBuffer` (no base64, no 33% inflation) and the 5 MB localStorage quota stops applying.
 * - When the media total exceeds `DRAFT_MEDIA_LIMIT`, or the origin quota has no headroom, only the
 *   model is written and `mediaDropped` is reported to the caller — the old implementation silently
 *   dropped the bytes and the user found blank images after a refresh.
 * - When IndexedDB is unavailable (private mode, blocked upgrade) the draft falls back to
 *   localStorage, again reporting the degraded state instead of pretending it saved everything.
 * - The v1 localStorage key is migrated once on first read and then removed.
 */

const DB_NAME = 'syntools-slide-editor';
const STORE = 'drafts';
const DB_VERSION = 1;
/** One deck per editor session, so a single slot is enough */
const SLOT = 'current';

/** v1 draft key (base64 media inline in localStorage); only read once for migration */
export const LEGACY_DRAFT_KEY = 'syntools:slide-editor.draft.v1';
/** Written only when IndexedDB is unavailable */
const FALLBACK_DRAFT_KEY = 'syntools:slide-editor.draft.v2';

/** Container version: records written by another shape are discarded, never fed into the model */
export const DRAFT_VERSION = 2;

/** Media byte ceiling for a draft; 200 MB keeps a 150 MB deck (the documented import target) intact */
export const DRAFT_MEDIA_LIMIT = 200 * 1024 * 1024;

/** Leave 3× the written size free so the browser and other tools still have room */
const HEADROOM_FACTOR = 3;

/** localStorage fallback ceiling: the origin quota is usually 5 MB */
const FALLBACK_MEDIA_LIMIT = 3 * 1024 * 1024;

type StoredMedia = Omit<MediaAsset, 'bytes' | 'url'> & { bytes?: ArrayBuffer };

/** The document as stored: media payloads kept out of the JSON model */
export type DraftModel = Omit<SlideDoc, 'media'> & { media: Record<string, StoredMedia> };

export interface SlideDraft {
  doc: SlideDoc;
  savedAt: number;
  /** `true` when media bytes were not stored; the restored document shows blank images */
  mediaDropped: boolean;
}

export interface DraftWriteOptions {
  /** Override the media ceiling (tests; a future settings entry could expose it) */
  mediaLimit?: number;
}

export type DraftStorage = 'indexeddb' | 'localstorage';

export type DraftDropReason = 'too-large' | 'quota';

export type DraftSaveOutcome =
  | { ok: true; savedAt: number; mediaDropped: false; storage: DraftStorage }
  | {
      ok: true;
      savedAt: number;
      mediaDropped: true;
      dropReason: DraftDropReason;
      storage: DraftStorage;
    }
  | { ok: false; reason: 'unavailable' | 'failed' };

interface DraftRecord {
  slot: string;
  draftVersion: number;
  savedAt: number;
  model: DraftModel;
  mediaDropped: boolean;
}

/* -------------------------------------------------------------------------- */
/* IndexedDB plumbing                                                          */
/* -------------------------------------------------------------------------- */

let dbPromise: Promise<IDBDatabase | null> | null = null;

/** Resolves `null` (never rejects) so drafting stays best effort */
function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'slot' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    // Private mode / blocked upgrade: drafting degrades, the editor keeps working
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return dbPromise;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
}

function transactionDone(tx: IDBTransaction): Promise<boolean> {
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
    tx.onabort = () => resolve(false);
  });
}

/* -------------------------------------------------------------------------- */
/* Serialization                                                               */
/* -------------------------------------------------------------------------- */

function mediaByteTotal(doc: SlideDoc): number {
  let total = 0;
  for (const asset of Object.values(doc.media)) total += asset.bytes?.length ?? 0;
  return total;
}

/** Copy the model, optionally carrying media bytes (own copy: callers may transfer theirs) */
function toModel(doc: SlideDoc, keepBytes: boolean): DraftModel {
  const media: Record<string, StoredMedia> = {};
  for (const [id, asset] of Object.entries(doc.media)) {
    const entry: StoredMedia = {
      id: asset.id,
      mime: asset.mime,
      width: asset.width,
      height: asset.height,
    };
    if (keepBytes && asset.bytes) entry.bytes = new Uint8Array(asset.bytes).buffer;
    media[id] = entry;
  }
  return { ...doc, media };
}

function fromModel(model: DraftModel): SlideDoc {
  const { media: stored, ...rest } = model;
  const media: Record<string, MediaAsset> = {};
  for (const [id, entry] of Object.entries(stored ?? {})) {
    media[id] = {
      id: entry.id,
      mime: entry.mime,
      width: entry.width,
      height: entry.height,
      bytes: entry.bytes ? new Uint8Array(entry.bytes) : undefined,
    };
  }
  return migrateDoc({ ...rest, media });
}

/** A record written by another draft generation is ignored instead of being re-interpreted */
function isCurrent(record: DraftRecord | undefined | null): record is DraftRecord {
  if (!record || record.draftVersion !== DRAFT_VERSION) return false;
  return Array.isArray(record.model?.slides) && record.model.slides.length >= 0;
}

async function hasHeadroom(bytes: number): Promise<boolean> {
  const storage = globalThis.navigator?.storage;
  if (!storage?.estimate) return true;
  try {
    const { quota = 0, usage = 0 } = await storage.estimate();
    if (!quota) return true;
    return quota - usage > bytes * HEADROOM_FACTOR;
  } catch {
    return true;
  }
}

/* -------------------------------------------------------------------------- */
/* localStorage fallback (IndexedDB unavailable)                                */
/* -------------------------------------------------------------------------- */

type FallbackMedia = Omit<MediaAsset, 'bytes' | 'url'> & { data?: string };

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function serializeFallback(doc: SlideDoc, keepBytes: boolean): string {
  const media: Record<string, FallbackMedia> = {};
  for (const [id, asset] of Object.entries(doc.media)) {
    const entry: FallbackMedia = {
      id: asset.id,
      mime: asset.mime,
      width: asset.width,
      height: asset.height,
    };
    if (keepBytes && asset.bytes) entry.data = bytesToBase64(asset.bytes);
    media[id] = entry;
  }
  return JSON.stringify({ doc: { ...doc, media }, savedAt: Date.now() });
}

function writeFallbackDraft(doc: SlideDoc): DraftSaveOutcome {
  const total = mediaByteTotal(doc);
  const tooLarge = total > 0 && total > FALLBACK_MEDIA_LIMIT;

  const attempt = (keepBytes: boolean, dropReason?: DraftDropReason): DraftSaveOutcome => {
    try {
      const raw = serializeFallback(doc, keepBytes);
      localStorage.setItem(FALLBACK_DRAFT_KEY, raw);
      const savedAt = rawSavedAt(raw);
      return dropReason === undefined
        ? { ok: true, savedAt, mediaDropped: false, storage: 'localstorage' }
        : { ok: true, savedAt, mediaDropped: true, dropReason, storage: 'localstorage' };
    } catch {
      return { ok: false, reason: 'failed' };
    }
  };

  if (tooLarge) return attempt(false, 'too-large');
  const first = attempt(true);
  if (first.ok || total === 0) return first;
  // Quota exceeded: retry with the model only, but say so
  return attempt(false, 'quota');
}

function rawSavedAt(raw: string): number {
  try {
    const parsed = JSON.parse(raw) as { savedAt?: unknown };
    return typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now();
  } catch {
    return Date.now();
  }
}

/** Parse a v1 / fallback draft blob; `null` when it is unreadable or has no slides */
function parseFallback(raw: string): SlideDraft | null {
  try {
    const parsed = JSON.parse(raw) as {
      doc?: (SlideDoc & { media?: Record<string, FallbackMedia> }) | null;
      savedAt?: unknown;
    };
    const doc = parsed.doc;
    if (!doc || !Array.isArray(doc.slides)) return null;

    const media: Record<string, MediaAsset> = {};
    let mediaDropped = false;
    for (const [id, entry] of Object.entries(doc.media ?? {})) {
      if (!entry.data) mediaDropped = true;
      media[id] = {
        id: entry.id,
        mime: entry.mime,
        width: entry.width,
        height: entry.height,
        bytes: entry.data ? base64ToBytes(entry.data) : undefined,
      };
    }
    return {
      doc: migrateDoc({ ...doc, media }),
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
      mediaDropped,
    };
  } catch {
    return null;
  }
}

function readFallbackDraft(): SlideDraft | null {
  try {
    // v2 fallback first, then the legacy v1 key; both share the same base64 shape
    return (
      parseFallback(localStorage.getItem(FALLBACK_DRAFT_KEY) ?? '') ??
      parseFallback(localStorage.getItem(LEGACY_DRAFT_KEY) ?? '')
    );
  } catch {
    return null;
  }
}

function clearFallbackDraft(): void {
  try {
    localStorage.removeItem(FALLBACK_DRAFT_KEY);
    localStorage.removeItem(LEGACY_DRAFT_KEY);
  } catch {
    // Ignore when localStorage isn't available
  }
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                  */
/* -------------------------------------------------------------------------- */

async function readRecord(db: IDBDatabase): Promise<DraftRecord | null> {
  const tx = db.transaction(STORE, 'readonly');
  const row = await requestToPromise(
    tx.objectStore(STORE).get(SLOT) as IDBRequest<DraftRecord | undefined>,
  );
  return isCurrent(row) ? row : null;
}

/**
 * Persist the current document.
 *
 * Never throws: quota / private-mode failures come back as `{ ok: false }`, and a media drop is
 * always explicit so the caller can tell the user instead of losing their images in silence.
 */
export async function writeDraft(
  doc: SlideDoc,
  options: DraftWriteOptions = {},
): Promise<DraftSaveOutcome> {
  const db = await openDb();
  if (!db) return writeFallbackDraft(doc);

  const mediaLimit = options.mediaLimit ?? DRAFT_MEDIA_LIMIT;
  const total = mediaByteTotal(doc);
  let dropReason: DraftDropReason | undefined;
  if (total > mediaLimit) {
    dropReason = 'too-large';
  } else if (total > 0 && !(await hasHeadroom(total))) {
    dropReason = 'quota';
  }

  const record: DraftRecord = {
    slot: SLOT,
    draftVersion: DRAFT_VERSION,
    savedAt: Date.now(),
    model: toModel(doc, dropReason === undefined),
    mediaDropped: dropReason !== undefined,
  };

  const tx = db.transaction(STORE, 'readwrite');
  tx.objectStore(STORE).put(record);
  if (!(await transactionDone(tx))) return { ok: false, reason: 'failed' };

  return dropReason === undefined
    ? { ok: true, savedAt: record.savedAt, mediaDropped: false, storage: 'indexeddb' }
    : {
        ok: true,
        savedAt: record.savedAt,
        mediaDropped: true,
        dropReason,
        storage: 'indexeddb',
      };
}

/**
 * Restore the last draft.
 *
 * Prefers IndexedDB; falls back to the localStorage draft (v2 fallback or the legacy v1 key) and
 * migrates it into IndexedDB on the way out, so the legacy payload is parsed only once.
 */
export async function readDraft(): Promise<SlideDraft | null> {
  const db = await openDb();
  if (db) {
    const row = await readRecord(db);
    if (row) {
      return { doc: fromModel(row.model), savedAt: row.savedAt, mediaDropped: row.mediaDropped };
    }
  }

  const fallback = readFallbackDraft();
  if (!fallback) return null;
  // Migrate to IndexedDB when possible. The old key is only removed after a successful write:
  // with IndexedDB unavailable it is the only copy left.
  if (db) {
    const outcome = await writeDraft(fallback.doc);
    if (outcome.ok) clearFallbackDraft();
  }
  return fallback;
}

export async function clearDraft(): Promise<void> {
  clearFallbackDraft();
  const db = await openDb();
  if (!db) return;
  const tx = db.transaction(STORE, 'readwrite');
  tx.objectStore(STORE).delete(SLOT);
  await transactionDone(tx);
}

/** Drop the whole database (tests, and a future "clear local data" action) */
export async function resetDraftStore(): Promise<void> {
  const db = await openDb();
  if (db) db.close();
  dbPromise = null;
  if (typeof indexedDB === 'undefined') return;
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}

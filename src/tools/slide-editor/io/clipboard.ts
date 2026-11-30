import type { MediaAsset, SlideElement, TextBody } from '../model/types';

/**
 * System clipboard bridge (M0-2).
 *
 * Three layers, most specific first:
 * 1. `application/x-syntools-slide` — the full editable payload (elements + media bytes). This is what
 *    makes copy/paste work between two tabs or windows of the editor, which the previous session-only
 *    in-memory clipboard could not do.
 * 2. `text/html` / `text/plain` — written so the selection can be pasted into Word, PowerPoint or any
 *    text field; read back as a plain text box when the payload came from another application.
 * 3. `image/png` — a single selected picture can leave and re-enter as a picture.
 *
 * Everything is best effort: private mode, missing permissions or an unsupported browser simply return
 * `false` / `null`, and the caller keeps using the in-memory clipboard.
 */

export const SLIDE_CLIPBOARD_MIME = 'application/x-syntools-slide';
const PAYLOAD_VERSION = 1;

export interface ClipboardPayload {
  elements: SlideElement[];
  media: Record<string, MediaAsset>;
}

export type ClipboardContent =
  | ({ kind: 'elements' } & ClipboardPayload)
  /** M2-10: structured HTML from another application (table / absolute boxes), plus its plain-text twin */
  | { kind: 'html'; html: string; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'image'; mime: string; bytes: Uint8Array };

interface StoredMedia {
  id: string;
  mime: string;
  width: number;
  height: number;
  data?: string;
}

interface StoredPayload {
  version: number;
  elements: SlideElement[];
  media: Record<string, StoredMedia>;
}

/* -------------------------------------------------------------------------- */
/* Serialization                                                               */
/* -------------------------------------------------------------------------- */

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

/** Media is inlined as base64 because the clipboard payload has to be a single string */
export function serializeClipboard(payload: ClipboardPayload): string {
  const media: Record<string, StoredMedia> = {};
  for (const [id, asset] of Object.entries(payload.media)) {
    const entry: StoredMedia = {
      id: asset.id,
      mime: asset.mime,
      width: asset.width,
      height: asset.height,
    };
    if (asset.bytes) entry.data = bytesToBase64(asset.bytes);
    media[id] = entry;
  }
  return JSON.stringify({
    version: PAYLOAD_VERSION,
    elements: payload.elements,
    media,
  } satisfies StoredPayload);
}

export function parseClipboard(raw: string): ClipboardPayload | null {
  try {
    const parsed = JSON.parse(raw) as Partial<StoredPayload> | null;
    if (!parsed || parsed.version !== PAYLOAD_VERSION) return null;
    if (!Array.isArray(parsed.elements) || parsed.elements.length === 0) return null;

    const media: Record<string, MediaAsset> = {};
    for (const [id, entry] of Object.entries(parsed.media ?? {})) {
      media[id] = {
        id: entry.id,
        mime: entry.mime,
        width: entry.width,
        height: entry.height,
        bytes: entry.data ? base64ToBytes(entry.data) : undefined,
      };
    }
    return { elements: parsed.elements, media };
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Text projection (what other applications get)                                */
/* -------------------------------------------------------------------------- */

function bodyLines(body: TextBody | undefined): string[] {
  if (!body) return [];
  const lines: string[] = [];
  for (const paragraph of body.paragraphs) {
    const text = paragraph.runs.map((run) => run.text).join('');
    if (text.trim()) lines.push(text);
  }
  return lines;
}

/** Plain text of every text-bearing element, in z-order */
export function clipboardText(payload: ClipboardPayload): string {
  const lines: string[] = [];
  for (const element of payload.elements) {
    if (element.type === 'text' || element.type === 'shape') lines.push(...bodyLines(element.body));
  }
  return lines.join('\n');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toHtml(text: string): string {
  return text
    .split('\n')
    .map((line) => `<p>${line ? escapeHtml(line) : '<br>'}</p>`)
    .join('');
}

/** Only a PNG can be advertised as `image/png`; anything else is left to the custom MIME */
function firstPngBlob(payload: ClipboardPayload): Blob | null {
  for (const element of payload.elements) {
    if (element.type !== 'image') continue;
    const asset = payload.media[element.mediaId];
    if (!asset?.bytes || asset.mime !== 'image/png') continue;
    return new Blob([asset.bytes], { type: 'image/png' });
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* System clipboard                                                            */
/* -------------------------------------------------------------------------- */

/** Write the selection so other applications (and other editor tabs) can read it */
export async function writeClipboardContent(payload: ClipboardPayload): Promise<boolean> {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
  if (!clipboard?.write || typeof ClipboardItem === 'undefined') return false;

  const parts: Record<string, Blob> = {
    [SLIDE_CLIPBOARD_MIME]: new Blob([serializeClipboard(payload)], {
      type: SLIDE_CLIPBOARD_MIME,
    }),
  };
  const text = clipboardText(payload);
  if (text) {
    parts['text/plain'] = new Blob([text], { type: 'text/plain' });
    parts['text/html'] = new Blob([toHtml(text)], { type: 'text/html' });
  }
  const png = firstPngBlob(payload);
  if (png) parts['image/png'] = png;

  try {
    await clipboard.write([new ClipboardItem(parts)]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read the clipboard, preferring our own payload so a round trip stays fully editable.
 * Returns `null` when the API is missing or the permission was denied — the caller then falls back
 * to the in-memory clipboard instead of overwriting the user's pasted content.
 */
export async function readClipboardContent(): Promise<ClipboardContent | null> {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
  if (!clipboard?.read) return null;

  let items: ClipboardItems;
  try {
    items = await clipboard.read();
  } catch {
    return null;
  }

  for (const item of items) {
    if (!item.types.includes(SLIDE_CLIPBOARD_MIME)) continue;
    try {
      const blob = await item.getType(SLIDE_CLIPBOARD_MIME);
      const payload = parseClipboard(await blob.text());
      if (payload) return { kind: 'elements', ...payload };
    } catch {
      // Fall through to the next representation
    }
  }

  for (const item of items) {
    if (!item.types.includes('image/png')) continue;
    try {
      const blob = await item.getType('image/png');
      return { kind: 'image', mime: 'image/png', bytes: new Uint8Array(await blob.arrayBuffer()) };
    } catch {
      // Fall through
    }
  }

  // HTML 先于纯文本：同一份剪贴板里两者并存时，结构信息在 HTML 里，纯文本只是它的降级
  for (const item of items) {
    if (!item.types.includes('text/html')) continue;
    try {
      const html = await (await item.getType('text/html')).text();
      if (!html.trim()) continue;
      let text = '';
      if (item.types.includes('text/plain')) {
        try {
          text = (await (await item.getType('text/plain')).text()).trim();
        } catch {
          // 纯文本拿不到不影响 HTML 解析
        }
      }
      return { kind: 'html', html, text };
    } catch {
      // Fall through
    }
  }

  for (const item of items) {
    if (!item.types.includes('text/plain')) continue;
    try {
      const blob = await item.getType('text/plain');
      const text = (await blob.text()).trim();
      if (text) return { kind: 'text', text };
    } catch {
      // Fall through
    }
  }

  return null;
}

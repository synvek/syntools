import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDoc, createTextElement } from '../model/factory';
import {
  clipboardText,
  parseClipboard,
  readClipboardContent,
  serializeClipboard,
  SLIDE_CLIPBOARD_MIME,
  writeClipboardContent,
  type ClipboardPayload,
} from './clipboard';

/** Minimal ClipboardItem stand-in: jsdom has no implementation */
class FakeClipboardItem {
  constructor(readonly items: Record<string, Blob>) {}

  get types(): string[] {
    return Object.keys(this.items);
  }

  async getType(type: string): Promise<Blob> {
    const blob = this.items[type];
    if (!blob) throw new Error(`missing type ${type}`);
    return blob;
  }
}

function payloadWithText(text: string): ClipboardPayload {
  const doc = createDoc('clip');
  return { elements: [createTextElement(doc, text)], media: {} };
}

/**
 * jsdom's Blob has no `text()`, so read tests hand the bridge a minimal blob-like object.
 * The browser implementation is exercised through the same code path.
 */
function textBlob(value: string): Blob {
  return { text: async () => value } as unknown as Blob;
}

/** One clipboard item exposing the given MIME → text pairs */
function fakeItem(byType: Record<string, string>) {
  return {
    types: Object.keys(byType),
    getType: async (type: string) => textBlob(byType[type]),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('剪贴板序列化', () => {
  it('元素与素材字节完整往返', () => {
    const doc = createDoc('clip');
    const element = createTextElement(doc, 'Hello');
    const payload: ClipboardPayload = {
      elements: [element],
      media: {
        'img-1': {
          id: 'img-1',
          mime: 'image/png',
          width: 2,
          height: 2,
          bytes: new Uint8Array([1, 2, 3]),
        },
      },
    };

    const restored = parseClipboard(serializeClipboard(payload));

    expect(restored?.elements[0].id).toBe(element.id);
    expect(restored?.elements[0].type).toBe('text');
    expect(Array.from(restored?.media['img-1'].bytes ?? [])).toEqual([1, 2, 3]);
  });

  it('拒绝损坏数据、错误版本与空载荷', () => {
    expect(parseClipboard('not json')).toBeNull();
    expect(parseClipboard(JSON.stringify({ version: 99, elements: [] }))).toBeNull();
    expect(parseClipboard(JSON.stringify({ version: 1, elements: [] }))).toBeNull();
    expect(parseClipboard(JSON.stringify({ elements: [] }))).toBeNull();
  });

  it('纯文本投影包含文本与形状里的文字', () => {
    const payload = payloadWithText('Line 1');
    expect(clipboardText(payload)).toBe('Line 1');
  });
});

describe('系统剪贴板读写', () => {
  it('写出时不带 API 就返回 false', async () => {
    vi.stubGlobal('navigator', {});
    await expect(writeClipboardContent(payloadWithText('x'))).resolves.toBe(false);
  });

  it('写出自家 MIME、纯文本与 HTML 三种表示', async () => {
    const captured: FakeClipboardItem[] = [];
    const write = vi.fn(async (items: FakeClipboardItem[]) => {
      captured.push(...items);
    });
    vi.stubGlobal('ClipboardItem', FakeClipboardItem);
    vi.stubGlobal('navigator', { clipboard: { write } });

    const ok = await writeClipboardContent(payloadWithText('Hello'));

    expect(ok).toBe(true);
    expect(captured).toHaveLength(1);
    expect(captured[0].types).toContain(SLIDE_CLIPBOARD_MIME);
    expect(captured[0].types).toContain('text/plain');
    expect(captured[0].types).toContain('text/html');
  });

  it('读取优先自家 MIME，得到可编辑元素', async () => {
    const item = fakeItem({
      [SLIDE_CLIPBOARD_MIME]: serializeClipboard(payloadWithText('own')),
      'text/plain': 'own',
    });
    vi.stubGlobal('navigator', { clipboard: { read: async () => [item] } });

    const content = await readClipboardContent();

    expect(content?.kind).toBe('elements');
    if (content?.kind !== 'elements') return;
    expect(content.elements[0].type).toBe('text');
  });

  it('外部纯文本读入为文本内容', async () => {
    const item = fakeItem({ 'text/plain': '  external text  ' });
    vi.stubGlobal('navigator', { clipboard: { read: async () => [item] } });

    await expect(readClipboardContent()).resolves.toEqual({
      kind: 'text',
      text: 'external text',
    });
  });

  it('M2-10: 同时带 HTML 与纯文本时优先返回 HTML，并附上纯文本兜底', async () => {
    const item = fakeItem({
      'text/html': '<table><tr><td>A</td></tr></table>',
      'text/plain': 'A',
    });
    vi.stubGlobal('navigator', { clipboard: { read: async () => [item] } });

    await expect(readClipboardContent()).resolves.toEqual({
      kind: 'html',
      html: '<table><tr><td>A</td></tr></table>',
      text: 'A',
    });
  });

  it('M2-10: 只有 HTML 时 text 为空串', async () => {
    const item = fakeItem({ 'text/html': '<p>x</p>' });
    vi.stubGlobal('navigator', { clipboard: { read: async () => [item] } });

    const content = await readClipboardContent();
    expect(content?.kind).toBe('html');
    if (content?.kind === 'html') expect(content.text).toBe('');
  });

  it('读取失败或权限被拒时返回 null', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        read: async () => {
          throw new Error('denied');
        },
      },
    });
    await expect(readClipboardContent()).resolves.toBeNull();

    vi.stubGlobal('navigator', {});
    await expect(readClipboardContent()).resolves.toBeNull();
  });
});

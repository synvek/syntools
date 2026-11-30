import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { addReply, createThread } from '../../../core/comments/model';
import { createDoc, createTextElement } from '../model/factory';
import { exportPptx } from './export';
import { importPptxFile } from './import';

const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

function fileOf(bytes: Uint8Array, name: string): File {
  return new File([bytes], name, { type: PPTX_MIME });
}

function docWithComment() {
  const doc = createDoc('comments');
  doc.slides[0].elements = [createTextElement(doc, 'hello')];
  doc.comments = [
    createThread(
      { kind: 'page', slideId: doc.slides[0].id, x: 320, y: 240 },
      { author: 'Alice', body: 'Check this' },
    ),
  ];
  return doc;
}

describe('批注 OOXML 往返', () => {
  it('导出写入 comment 部件，重新导入后线程与原位仍在', async () => {
    const exported = await exportPptx(docWithComment());
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const zip = await JSZip.loadAsync(exported.value);
    expect(zip.file('ppt/comments/comment1.xml')).toBeTruthy();
    expect(zip.file('ppt/commentAuthors.xml')).toBeTruthy();
    const types = await zip.file('[Content_Types].xml')?.async('string');
    expect(types).toContain('/ppt/comments/comment1.xml');
    expect(types).toContain('/ppt/commentAuthors.xml');

    const imported = await importPptxFile(fileOf(exported.value, 'comments.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    const threads = imported.value.doc.comments ?? [];
    expect(threads).toHaveLength(1);
    expect(threads[0].comments[0].body).toBe('Check this');
    expect(threads[0].comments[0].author).toBe('Alice');

    const anchor = threads[0].anchor;
    expect(anchor.kind).toBe('page');
    if (anchor.kind !== 'page') return;
    expect(anchor.x).toBe(320);
    expect(anchor.y).toBe(240);
  });

  it('legacy 通道（有切换效果时）同样带批注', async () => {
    const doc = docWithComment();
    doc.slides[0].transition = { type: 'fade', duration: 400, advanceOnClick: true };

    const exported = await exportPptx(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const imported = await importPptxFile(fileOf(exported.value, 'motion.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect((imported.value.doc.comments ?? [])[0]?.comments[0].body).toBe('Check this');
  });

  it('没有批注时不写任何 comment 部件', async () => {
    const doc = createDoc('plain');
    doc.slides[0].elements = [createTextElement(doc, 'x')];

    const exported = await exportPptx(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const zip = await JSZip.loadAsync(exported.value);
    expect(zip.file('ppt/commentAuthors.xml')).toBeNull();
    expect(zip.file('ppt/comments/comment1.xml')).toBeNull();
  });

  it('回复折叠进同一条批注正文，不会被静默丢弃', async () => {
    const doc = createDoc('replies');
    doc.slides[0].elements = [createTextElement(doc, 'x')];
    let thread = createThread(
      { kind: 'page', slideId: doc.slides[0].id, x: 100, y: 100 },
      { author: 'Alice', body: 'first' },
    );
    thread = addReply(thread, { author: 'Bob', body: 'second' });
    doc.comments = [thread];

    const exported = await exportPptx(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const imported = await importPptxFile(fileOf(exported.value, 'replies.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    const body = (imported.value.doc.comments ?? [])[0]?.comments[0].body ?? '';
    expect(body).toContain('first');
    expect(body).toContain('second');
  });

  it('锚点指向已删除页时跳过而不是写坏关系', async () => {
    const doc = createDoc('orphan');
    doc.slides[0].elements = [createTextElement(doc, 'x')];
    doc.comments = [
      createThread(
        { kind: 'page', slideId: 'gone', x: 10, y: 10 },
        { author: 'Alice', body: 'orphan' },
      ),
    ];

    const exported = await exportPptx(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const zip = await JSZip.loadAsync(exported.value);
    expect(zip.file('ppt/commentAuthors.xml')).toBeNull();
  });
});

import JSZip from 'jszip';
import { emuToPx, pxToEmu } from '../../../core/drawing/geometry';
import { createCommentId, type CommentThread } from '../../../core/comments/model';
import type { Slide, SlideDoc, SlideElement } from '../model/types';
import { normalizePartPath, relsPathFor, type Relationship } from './opc';
import { attr, childOf, collect, parseXml, textOf } from './xml';

/**
 * Presentation comments (`p:cmLst`), M0-6.
 *
 * Before this module, comments lived only in the `.sld` project file: exporting to pptx dropped them,
 * so a review round-trip through PowerPoint lost every thread. The parts are written as a
 * **post-processing pass over the finished package**, which keeps the two export channels
 * (pptxgenjs / hand-written DrawingML) untouched and applies equally to both.
 *
 * Round-trip fidelity is deliberately honest: one `p:cm` per thread, bodies joined with newlines.
 * OOXML has no thread concept in the base schema, so replies come back as one merged comment instead
 * of silently disappearing.
 */

const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const REL_COMMENTS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';
const REL_COMMENT_AUTHORS =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/commentAuthors';
const TYPE_COMMENTS = 'application/vnd.openxmlformats-officedocument.presentationml.comments+xml';
const TYPE_COMMENT_AUTHORS =
  'application/vnd.openxmlformats-officedocument.presentationml.commentAuthors+xml';
const AUTHORS_PART = 'ppt/commentAuthors.xml';
const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

/* -------------------------------------------------------------------------- */
/* Export                                                                     */
/* -------------------------------------------------------------------------- */

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Slide index a thread belongs to; anchors from other tools (sheets, rich text) are not written */
function slideIndexFor(thread: CommentThread, indexById: Map<string, number>): number | undefined {
  const anchor = thread.anchor;
  if (anchor.kind !== 'page' && anchor.kind !== 'element') return undefined;
  return indexById.get(anchor.slideId);
}

function findElement(elements: SlideElement[], id: string): SlideElement | undefined {
  for (const element of elements) {
    if (element.id === id) return element;
    if (element.type === 'group') {
      const nested = findElement(element.children, id);
      if (nested) return nested;
    }
  }
  return undefined;
}

/** `p:pos` in page coordinates (px), following the element anchor's normalized offsets */
function anchorPoint(thread: CommentThread, slide: Slide): { x: number; y: number } {
  const anchor = thread.anchor;
  if (anchor.kind === 'page') return { x: anchor.x, y: anchor.y };
  if (anchor.kind === 'element') {
    const element = findElement(slide.elements, anchor.elementId);
    if (element) {
      return {
        x: element.x + element.width * anchor.dx,
        y: element.y + element.height * anchor.dy,
      };
    }
  }
  return { x: 0, y: 0 };
}

/** Distinct authors in first-appearance order; the array index is the `authorId` */
function collectAuthors(threads: CommentThread[]): string[] {
  const authors: string[] = [];
  for (const thread of threads) {
    const author = thread.comments[0]?.author?.trim() || 'Author';
    if (!authors.includes(author)) authors.push(author);
  }
  return authors.length > 0 ? authors : ['Author'];
}

function authorsXml(authors: string[]): string {
  const entries = authors
    .map(
      (name, index) =>
        `<p:cmAuthor id="${index}" name="${escapeXml(name)}" initials="${escapeXml(
          name.slice(0, 2),
        )}" lastIdx="1" clrIdx="${index}"/>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:cmAuthorLst xmlns:a="${NS_A}" xmlns:p="${NS_P}">${entries}</p:cmAuthorLst>`;
}

function commentsXml(list: CommentThread[], slide: Slide, authorIds: Map<string, number>): string {
  const entries = list
    .map((thread, index) => {
      const author = thread.comments[0]?.author?.trim() || 'Author';
      const createdAt = thread.comments[0]?.createdAt ?? Date.now();
      // Replies fold into the body: the base OOXML comment has no thread list
      const body = thread.comments.map((entry) => entry.body).join('\n');
      const point = anchorPoint(thread, slide);
      const dt = new Date(Number.isFinite(createdAt) ? createdAt : Date.now()).toISOString();
      return [
        `<p:cm authorId="${authorIds.get(author) ?? 0}" dt="${dt}" idx="${index + 1}">`,
        `<p:pos x="${pxToEmu(point.x)}" y="${pxToEmu(point.y)}"/>`,
        `<p:text>${escapeXml(body)}</p:text>`,
        '</p:cm>',
      ].join('');
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:cmLst xmlns:a="${NS_A}" xmlns:p="${NS_P}">${entries}</p:cmLst>`;
}

/** Append a relationship unless the part already has one pointing at the same target */
async function addRelationship(
  zip: JSZip,
  partPath: string,
  type: string,
  target: string,
): Promise<void> {
  const relsPath = relsPathFor(partPath);
  const existing = await zip.file(relsPath)?.async('string');
  if (!existing) return;
  if (existing.includes(`Target="${target}"`)) return;
  const ids = [...existing.matchAll(/Id="rId(\d+)"/g)].map((match) => Number(match[1]));
  const nextId = (ids.length > 0 ? Math.max(...ids) : 0) + 1;
  const rel = `<Relationship Id="rId${nextId}" Type="${type}" Target="${target}"/>`;
  zip.file(relsPath, existing.replace('</Relationships>', `${rel}</Relationships>`));
}

async function addContentTypeOverrides(
  zip: JSZip,
  overrides: { part: string; type: string }[],
): Promise<void> {
  const path = '[Content_Types].xml';
  const existing = await zip.file(path)?.async('string');
  if (!existing) return;
  const additions = overrides
    .filter((item) => !existing.includes(`PartName="${item.part}"`))
    .map((item) => `<Override PartName="${item.part}" ContentType="${item.type}"/>`)
    .join('');
  if (!additions) return;
  zip.file(path, existing.replace('</Types>', `${additions}</Types>`));
}

/**
 * Write every thread into the package. Returns the original bytes when the deck has no comments,
 * so comment-free exports pay nothing.
 */
export async function attachCommentsToPackage(
  bytes: Uint8Array,
  doc: SlideDoc,
): Promise<Uint8Array> {
  const threads = doc.comments ?? [];
  if (threads.length === 0) return bytes;

  const indexById = new Map(doc.slides.map((slide, index) => [slide.id, index]));
  const grouped = new Map<number, CommentThread[]>();
  for (const thread of threads) {
    const index = slideIndexFor(thread, indexById);
    if (index === undefined) continue;
    const list = grouped.get(index) ?? [];
    list.push(thread);
    grouped.set(index, list);
  }
  if (grouped.size === 0) return bytes;

  const zip = await JSZip.loadAsync(bytes);
  const authors = collectAuthors(threads);
  const authorIds = new Map(authors.map((name, index) => [name, index]));
  zip.file(AUTHORS_PART, authorsXml(authors));

  const overrides = [{ part: `/${AUTHORS_PART}`, type: TYPE_COMMENT_AUTHORS }];
  // 部件按"第几个带批注的幻灯片"顺序编号（comment1、comment2…），与 PowerPoint 存盘一致；
  // 用页号命名（第 12 页 → comment12.xml）虽然合法，但一句"另存为"就会改名，逐部件对比全是噪声。
  let partNumber = 0;
  for (const [slideIndex, list] of [...grouped.entries()].sort((a, b) => a[0] - b[0])) {
    partNumber += 1;
    const part = `ppt/comments/comment${partNumber}.xml`;
    zip.file(part, commentsXml(list, doc.slides[slideIndex], authorIds));
    await addRelationship(
      zip,
      `ppt/slides/slide${slideIndex + 1}.xml`,
      REL_COMMENTS,
      `../comments/comment${partNumber}.xml`,
    );
    overrides.push({ part: `/${part}`, type: TYPE_COMMENTS });
  }
  await addRelationship(zip, 'ppt/presentation.xml', REL_COMMENT_AUTHORS, 'commentAuthors.xml');
  await addContentTypeOverrides(zip, overrides);

  const out = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    mimeType: PPTX_MIME,
  });
  return new Uint8Array(out);
}

/* -------------------------------------------------------------------------- */
/* Import                                                                     */
/* -------------------------------------------------------------------------- */

/** authorId → display name from `ppt/commentAuthors.xml` */
export async function readCommentAuthors(zip: JSZip): Promise<Map<number, string>> {
  const xml = await zip.file(AUTHORS_PART)?.async('string');
  const authors = new Map<number, string>();
  if (!xml) return authors;
  for (const node of collect(parseXml(xml)[0], 'cmAuthor')) {
    const id = Number(attr(node, 'id') ?? '');
    if (!Number.isFinite(id)) continue;
    authors.set(id, attr(node, 'name')?.trim() || 'Author');
  }
  return authors;
}

/**
 * Threads of one slide part. Anchors come back as page coordinates (`p:pos`), which is what the
 * schema actually stores — element-level anchoring is a local convenience, not a round-trippable one.
 */
export async function readSlideComments(
  zip: JSZip,
  slidePart: string,
  rels: Map<string, Relationship>,
  authors: Map<number, string>,
): Promise<CommentThread[]> {
  const rel = [...rels.values()].find((item) => item.type.endsWith('/comments'));
  if (!rel) return [];
  const part = normalizePartPath(slidePart, rel.target);
  const xml = await zip.file(part)?.async('string');
  if (!xml) return [];

  const threads: CommentThread[] = [];
  for (const node of collect(parseXml(xml)[0], 'cm')) {
    const body = textOf(childOf(node, 'text')).trim();
    if (!body) continue;
    const authorId = Number(attr(node, 'authorId') ?? '');
    const pos = childOf(node, 'pos');
    const x = emuToPx(Number(attr(pos, 'x') ?? 0));
    const y = emuToPx(Number(attr(pos, 'y') ?? 0));
    const dt = attr(node, 'dt');
    const parsed = dt ? Date.parse(dt) : Number.NaN;
    threads.push({
      id: createCommentId('t'),
      anchor: { kind: 'page', slideId: slidePart, x, y },
      resolved: false,
      comments: [
        {
          id: createCommentId('c'),
          author: authors.get(authorId) ?? 'Author',
          createdAt: Number.isFinite(parsed) ? parsed : Date.now(),
          body,
        },
      ],
    });
  }
  return threads;
}

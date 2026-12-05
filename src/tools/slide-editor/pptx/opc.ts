import JSZip from 'jszip';
import { attr, childrenOf, localNameOf, parseXml, type XmlNode } from './xml';

/**
 * OPC package read/write (ECMA-376 Part 2):
 * handles zip unpacking, relationship (_rels) parsing, relative path normalization and directory layout on write.
 */

export interface Relationship {
  id: string;
  type: string;
  target: string;
  /** External relationship (e.g. a linked image) */
  external?: boolean;
}

/** part path → path of its rels file */
export function relsPathFor(partPath: string): string {
  const slash = partPath.lastIndexOf('/');
  const dir = slash >= 0 ? partPath.slice(0, slash) : '';
  const file = slash >= 0 ? partPath.slice(slash + 1) : partPath;
  return `${dir}/_rels/${file}.rels`.replace(/^\//, '');
}

/** Parse a _rels file (indexed by rId) */
export function parseRels(xml: string): Map<string, Relationship> {
  const map = new Map<string, Relationship>();
  for (const root of parseXml(xml)) {
    if (localNameOf(root) !== 'Relationships') continue;
    for (const node of childrenOf(root)) {
      if (localNameOf(node) !== 'Relationship') continue;
      const id = attr(node, 'Id');
      if (!id) continue;
      map.set(id, {
        id,
        type: attr(node, 'Type') ?? '',
        target: attr(node, 'Target') ?? '',
        external: attr(node, 'TargetMode') === 'External',
      });
    }
  }
  return map;
}

/**
 * Normalize a relationship target path:
 * a relationship's Target is relative to the directory of its part, so strip `/`, `.` and `..` to get the absolute in-package path.
 */
export function normalizePartPath(partPath: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const baseDir = partPath.includes('/') ? partPath.slice(0, partPath.lastIndexOf('/')) : '';
  const stack = baseDir ? baseDir.split('/') : [];
  for (const segment of target.split('/')) {
    if (segment === '.' || segment === '') continue;
    if (segment === '..') stack.pop();
    else stack.push(segment);
  }
  return stack.join('/');
}

/**
 * Drop `[Content_Types].xml` overrides whose part is not in the package.
 *
 * pptxgenjs writes one `slideMaster{idx+1}` override **per slide** (its `contentTypesXml` loops over
 * `slides` and emits both overrides), so any deck with more than one slide declares masters 2..n that
 * were never written. A dangling override is an invalid OPC package — PowerPoint answers it with
 * "needs repair" — so the post-process drops exactly those entries and keeps every real part.
 */
export function pruneOrphanOverrides(typesXml: string, parts: Set<string>): string {
  return typesXml.replace(/<Override\b[^>]*\/>/g, (tag) => {
    const partName = /PartName="([^"]+)"/.exec(tag)?.[1];
    if (!partName) return tag;
    return parts.has(partName.replace(/^\//, '')) ? tag : '';
  });
}

/**
 * Move `p:notesMasterIdLst` in front of `p:sldIdLst`.
 *
 * CT_Presentation 的子元素顺序是 sldMasterIdLst → notesMasterIdLst → handoutMasterIdLst → sldIdLst →
 * sldSz → notesSz …；pptxgenjs 把 notesMasterIdLst 写在 sldIdLst 之后，任何"有备注 + 走 pptxgen"的
 * 导出都会带这处 schema 违规（PowerPoint 容忍，但 `scripts/ooxml-schema-validate.py` 会报）。
 */
export function reorderPresentationParts(xml: string): string {
  const notesMaster = /<p:notesMasterIdLst>[\s\S]*?<\/p:notesMasterIdLst>/.exec(xml)?.[0];
  if (!notesMaster) return xml;
  const sldIdList = xml.indexOf('<p:sldIdLst>');
  if (sldIdList < 0 || xml.indexOf(notesMaster) < sldIdList) return xml;
  return xml.replace(notesMaster, '').replace('<p:sldIdLst>', `${notesMaster}<p:sldIdLst>`);
}

/**
 * Read File contents: prefer the modern `file.arrayBuffer()`,
 * falling back to FileReader when missing (old Safari / jsdom).
 */
export async function readFileBuffer(file: File): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(new Error('READ_FAILED'));
    reader.readAsArrayBuffer(file);
  });
}

export async function loadZip(file: File): Promise<JSZip> {
  const buffer = await readFileBuffer(file);
  return JSZip.loadAsync(buffer);
}

export async function readTextPart(zip: JSZip, path: string): Promise<string | undefined> {
  const entry = zip.file(path);
  if (!entry) return undefined;
  return entry.async('string');
}

export async function readBinaryPart(zip: JSZip, path: string): Promise<Uint8Array | undefined> {
  const entry = zip.file(path);
  if (!entry) return undefined;
  const buffer = await entry.async('uint8array');
  return new Uint8Array(buffer);
}

export async function readRels(zip: JSZip, partPath: string): Promise<Map<string, Relationship>> {
  const xml = await readTextPart(zip, relsPathFor(partPath));
  return xml ? parseRels(xml) : new Map();
}

/** List the names of every slide part in the package (used for fallback scanning) */
export function listSlidePartNames(zip: JSZip): string[] {
  return Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
}

/** rels → absolute target part path */
export function targetPath(partPath: string, rel: Relationship): string {
  return normalizePartPath(partPath, rel.target);
}

/** off/ext/rot/flip inside an xfrm node */
export interface Xfrm {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  flipX?: boolean;
  flipY?: boolean;
}

export function readXfrm(node: XmlNode | undefined): Xfrm | undefined {
  const off = node ? offParent(node) : undefined;
  const offNode = off?.off;
  const extNode = off?.ext;
  if (!offNode && !extNode) return undefined;
  return {
    x: offNode ? Number(attr(offNode, 'x') ?? 0) : 0,
    y: offNode ? Number(attr(offNode, 'y') ?? 0) : 0,
    width: extNode ? Number(attr(extNode, 'cx') ?? 0) : 0,
    height: extNode ? Number(attr(extNode, 'cy') ?? 0) : 0,
    rotation: numMaybe(attr(node, 'rot')),
    flipX: attr(node, 'flipH') === '1',
    flipY: attr(node, 'flipV') === '1',
  };
}

function offParent(node: XmlNode): { off?: XmlNode; ext?: XmlNode } {
  return {
    off: childrenOf(node).find((c) => localNameOf(c) === 'off'),
    ext: childrenOf(node).find((c) => localNameOf(c) === 'ext'),
  };
}

function numMaybe(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export type { XmlNode };

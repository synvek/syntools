#!/usr/bin/env tsx
/**
 * Builds the comprehensive slide-editor sample deck:
 * `fixtures/samples/slide-editor-comprehensive.pptx`.
 *
 * Why generate instead of shipping a random real-world deck: the sample has to cover the *model*
 * (every element kind, every fill, motion, sections, media), and the only reliable authoring tool
 * for that is the editor's own exporter. So this script builds a `SlideDoc` and runs the
 * hand-written channel (`legacy`), then grafts the native chart parts produced by the pptxgen
 * channel — that channel cannot write transitions/animations/sections/media, while the hand-written
 * one degrades charts to placeholder boxes.
 *
 * Usage: pnpm tsx scripts/gen-slide-sample.ts
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import JSZip from 'jszip';
import * as pako from 'pako';
import {
  createChartElement,
  createDoc,
  createSlide,
} from '../src/tools/slide-editor/model/factory';
import type {
  ChartElement,
  GroupElement,
  LineElement,
  MediaAsset,
  ShapeElement,
  Slide,
  SlideDoc,
  TableCell,
  TableElement,
  TextElement,
} from '../src/tools/slide-editor/model/types';
import { exportPptx } from '../src/tools/slide-editor/pptx/export';
import { importPptxBytes } from '../src/tools/slide-editor/pptx/import';

const OUT = join(process.cwd(), 'fixtures', 'samples', 'slide-editor-comprehensive.pptx');

/* ------------------------------------------------------------------ *
 * Media: real bytes, encoded here so no binary fixtures are needed.
 * ------------------------------------------------------------------ */

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(typeBytes, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Minimal RGBA PNG writer (filter 0 per row) so the deck carries a real picture */
function makePng(
  width: number,
  height: number,
  pixel: (x: number, y: number) => [number, number, number, number],
): Uint8Array {
  const raw = new Uint8Array((width * 4 + 1) * height);
  let offset = 0;
  for (let y = 0; y < height; y += 1) {
    raw[offset] = 0;
    offset += 1;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixel(x, y);
      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
      raw[offset + 3] = a;
      offset += 4;
    }
  }
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', pako.deflate(raw)),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const png = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    png.set(part, cursor);
    cursor += part.length;
  }
  return png;
}

/** 16-bit PCM mono WAV: PowerPoint plays it, so the audio element is not a dead reference */
function makeWav(seconds = 2, rate = 22050, frequency = 440): Uint8Array {
  const samples = Math.floor(seconds * rate);
  const data = new Uint8Array(samples * 2);
  const view = new DataView(data.buffer);
  for (let i = 0; i < samples; i += 1) {
    const fade = Math.min(1, i / 400, (samples - i) / 400);
    const value = Math.sin((2 * Math.PI * frequency * i) / rate) * 0.35 * fade;
    view.setInt16(i * 2, Math.round(value * 0x7fff), true);
  }
  const header = new Uint8Array(44);
  const headerView = new DataView(header.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) header[offset + i] = text.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  headerView.setUint32(4, 36 + data.length, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  headerView.setUint32(16, 16, true);
  headerView.setUint16(20, 1, true);
  headerView.setUint16(22, 1, true);
  headerView.setUint32(24, rate, true);
  headerView.setUint32(28, rate * 2, true);
  headerView.setUint16(32, 2, true);
  headerView.setUint16(34, 16, true);
  ascii(36, 'data');
  headerView.setUint32(40, data.length, true);
  const wav = new Uint8Array(header.length + data.length);
  wav.set(header);
  wav.set(data, header.length);
  return wav;
}

/* ------------------------------------------------------------------ *
 * Element helpers
 * ------------------------------------------------------------------ */

let elementSeq = 0;
const nextId = (kind: string) => `${kind}_sample_${(elementSeq += 1)}`;

function text(
  box: { x: number; y: number; w: number; h: number },
  body: TextElement['body'],
  extra: Partial<TextElement> = {},
): TextElement {
  return {
    id: nextId('text'),
    type: 'text',
    x: box.x,
    y: box.y,
    width: box.w,
    height: box.h,
    body,
    ...extra,
  };
}

/** Paragraph with one run per style — keeps the verbose rich-text literals readable */
function para(
  runs: {
    text: string;
    style?: TextElement['body']['paragraphs'][number]['runs'][number]['style'];
  }[],
  extra: Partial<TextElement['body']['paragraphs'][number]> = {},
) {
  return { runs, ...extra };
}

function shape(
  box: { x: number; y: number; w: number; h: number },
  geom: ShapeElement['geom'],
  extra: Partial<ShapeElement> = {},
): ShapeElement {
  return {
    id: nextId('shape'),
    type: 'shape',
    x: box.x,
    y: box.y,
    width: box.w,
    height: box.h,
    geom,
    ...extra,
  };
}

function cell(text: string, extra: Partial<TableCell> = {}): TableCell {
  return { text, align: 'center', valign: 'middle', size: 13, ...extra };
}

/* ------------------------------------------------------------------ *
 * Deck
 * ------------------------------------------------------------------ */

function buildDeck(): { doc: SlideDoc; audioId: string } {
  const doc = createDoc('Slide Editor 综合样本', '16:9');
  const layoutId = doc.layouts[0].id;

  /* Real media, so image/audio paths are actually exercised */
  const imageBytes = makePng(640, 400, (x, y) => {
    const gradient = Math.round((x / 640) * 90 + (y / 400) * 60);
    const stripe = (x + y) % 80 < 6 ? 24 : 0;
    const cx = x - 400;
    const cy = y - 180;
    const disc = cx * cx + cy * cy < 90 * 90;
    return disc
      ? [255, 255, 255, 90]
      : [Math.min(255, 12 + gradient + stripe), Math.min(255, 74 + gradient / 2), 190, 255];
  });
  const image: MediaAsset = {
    id: 'media_sample_image',
    mime: 'image/png',
    width: 640,
    height: 400,
    bytes: imageBytes,
    kind: 'image',
  };
  const audio: MediaAsset = {
    id: 'media_sample_audio',
    mime: 'audio/wav',
    width: 0,
    height: 0,
    bytes: makeWav(),
    kind: 'audio',
  };
  doc.media[image.id] = image;
  doc.media[audio.id] = audio;

  /* Master/layout content: proves shared elements survive the round-trip */
  doc.masters[0].elements = [
    shape(
      { x: 1088, y: 664, w: 128, h: 28 },
      { kind: 'rect', prst: 'rect', radius: 0.5 },
      {
        fill: { type: 'solid', color: '#1D4ED8' },
        body: {
          paragraphs: [
            para([{ text: 'syntools', style: { size: 12, color: '#FFFFFF', bold: true } }], {
              align: 'center',
            }),
          ],
          anchor: 'middle',
          margins: { left: 4, top: 0, right: 4, bottom: 0 },
        },
      },
    ),
  ];
  doc.layouts[0].name = 'Content';
  doc.layouts[0].elements = [
    shape(
      { x: 0, y: 0, w: 1280, h: 6 },
      { kind: 'rect', prst: 'rect' },
      { fill: { type: 'solid', color: '#1D4ED8' } },
    ),
  ];

  const addSlide = (configure: (slide: Slide) => void): Slide => {
    const slide = createSlide(layoutId);
    configure(slide);
    doc.slides.push(slide);
    return slide;
  };
  doc.slides = []; // rebuild from scratch so ids stay predictable

  /* ---------- 1. Cover: gradient background + rich typography ---------- */
  addSlide((slide) => {
    slide.background = {
      type: 'gradient',
      angle: 35,
      stops: [
        { offset: 0, color: '#0B1220' },
        { offset: 0.55, color: '#122647' },
        { offset: 1, color: '#1D4ED8' },
      ],
    };
    slide.elements = [
      shape(
        { x: 96, y: 300, w: 116, h: 8 },
        { kind: 'rect', prst: 'rect', radius: 0.5 },
        {
          fill: { type: 'solid', color: '#38BDF8' },
          glow: { color: '#38BDF8', radius: 12, opacity: 0.7 },
        },
      ),
      text(
        { x: 96, y: 150, w: 980, h: 130 },
        {
          paragraphs: [
            para([
              {
                text: '综合样本 · PPTX 全要素演示',
                style: { size: 46, bold: true, color: '#F8FAFC' },
              },
            ]),
            para(
              [
                {
                  text: '覆盖 12 类元素 / 5 种填充 / 表格合并 / 连接线与组合 / 原生图表 / 切换与动画 / 分节与备注',
                  style: { size: 18, color: '#CBD5E1', spacing: 0.5 },
                },
              ],
              { spaceBefore: 14 },
            ),
          ],
          wrap: true,
          margins: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      ),
      shape(
        { x: 96, y: 392, w: 292, h: 48 },
        { kind: 'rect', prst: 'roundRect', radius: 0.5 },
        {
          fill: { type: 'solid', color: '#FFFFFF', alpha: 0.14 },
          stroke: { color: '#93C5FD', width: 1.5 },
          body: {
            paragraphs: [
              para(
                [
                  {
                    text: '生成器：scripts/gen-slide-sample.ts',
                    style: { size: 13, color: '#E2E8F0' },
                  },
                ],
                { align: 'center' },
              ),
            ],
            anchor: 'middle',
          },
        },
      ),
      text(
        { x: 96, y: 470, w: 620, h: 40 },
        {
          paragraphs: [
            para([
              { text: '仓库：', style: { size: 14, color: '#94A3B8' } },
              {
                text: 'github.com/synvek/syntools',
                style: {
                  size: 14,
                  color: '#7DD3FC',
                  hyperlink: 'https://github.com/synvek/syntools',
                },
              },
            ]),
          ],
        },
      ),
      {
        id: nextId('line'),
        type: 'line',
        x: 760,
        y: 360,
        width: 420,
        height: 160,
        points: [0, 0, 420, 160],
        stroke: { color: '#38BDF8', width: 2, dash: [10, 6] },
        tail: 'triangle',
        head: 'oval',
        route: 'straight',
      } as LineElement,
    ];
  });

  /* ---------- 2. Rich text runs, lists, vertical text ---------- */
  addSlide((slide) => {
    slide.notes =
      '备注示例：这一页用于检查 run 级样式（粗斜下划删除线/高亮/上下标/字距/链接）与段落级设置。\n第二段备注用于验证换行。';
    slide.elements = [
      text(
        { x: 72, y: 56, w: 620, h: 56 },
        {
          paragraphs: [
            para([{ text: '富文本与段落', style: { size: 30, bold: true, color: '#0F172A' } }]),
          ],
        },
      ),
      text(
        { x: 72, y: 132, w: 700, h: 420 },
        {
          paragraphs: [
            para([
              { text: 'Bold ', style: { bold: true, size: 20 } },
              { text: 'Italic ', style: { italic: true, size: 20 } },
              { text: 'Underline ', style: { underline: true, size: 20 } },
              { text: 'Strike ', style: { strike: true, size: 20 } },
              { text: 'Highlight', style: { highlight: '#FEF08A', size: 20 } },
              { text: ' x', style: { size: 20, baseline: 30000 } },
              { text: 'H2O', style: { size: 20, baseline: -25000 } },
              {
                text: ' link',
                style: { size: 20, hyperlink: 'https://example.com', color: '#0563C1' },
              },
            ]),
            para([{ text: '项目符号 level 0（buChar）', style: { size: 18 } }], { bullet: true }),
            para([{ text: '项目符号 level 0 第二项', style: { size: 18 } }], { bullet: true }),
            para([{ text: '自动编号（buAutoNum）', style: { size: 18 } }], { numbering: true }),
            para([{ text: '自动编号第二项', style: { size: 18 } }], { numbering: true }),
            para(
              [
                {
                  text: '两端对齐 + 1.5 倍行距 + 段前 12px + 缩进 24px：这段文字足够长，可以看到 justify 与 lineSpacing 的效果，同时验证 spaceBefore/indent 的导出映射。',
                  style: { size: 17, color: '#334155' },
                },
              ],
              { align: 'justify', lineSpacing: 1.5, spaceBefore: 12, indent: 24 },
            ),
          ],
          wrap: true,
          anchor: 'top',
          margins: { left: 12, top: 8, right: 12, bottom: 8 },
        },
      ),
      shape(
        { x: 812, y: 132, w: 180, h: 420 },
        { kind: 'rect', prst: 'roundRect', radius: 0.08 },
        {
          fill: { type: 'solid', color: '#EFF6FF' },
          stroke: { color: '#BFDBFE', width: 1.5 },
          body: {
            paragraphs: [
              para(
                [
                  {
                    text: '纵向文本 vert270 · 锚点居中 · 自动换行',
                    style: { size: 18, color: '#1E3A8A', bold: true },
                  },
                ],
                { align: 'center' },
              ),
            ],
            anchor: 'middle',
            wrap: true,
            vert: 'vert270',
          },
        },
      ),
      shape(
        { x: 1012, y: 132, w: 196, h: 180 },
        { kind: 'star', prst: 'star5', innerRatio: 0.4 },
        {
          fill: {
            type: 'gradient',
            angle: 90,
            stops: [
              { offset: 0, color: '#FDE68A' },
              { offset: 1, color: '#F59E0B' },
            ],
          },
          stroke: { color: '#B45309', width: 2 },
          body: {
            paragraphs: [
              para([{ text: '文本落形状\n上下留白', style: { size: 12, color: '#7C2D12' } }], {
                align: 'center',
              }),
            ],
            anchor: 'middle',
            wrap: true,
            autoFit: 'autofit',
            margins: { left: 18, top: 26, right: 18, bottom: 26 },
          },
          rotation: 8,
          shadow: { color: '#78350F', blur: 16, offsetX: 6, offsetY: 8, opacity: 0.35 },
        },
      ),
    ];
  });

  /* ---------- 3. Shapes, fills and effects ---------- */
  addSlide((slide) => {
    slide.elements = [
      text(
        { x: 72, y: 48, w: 700, h: 48 },
        {
          paragraphs: [
            para([
              { text: '形状 · 填充 · 效果', style: { size: 28, bold: true, color: '#0F172A' } },
            ]),
          ],
        },
      ),
      // Adjustment values (a:avLst) + gradient
      shape(
        { x: 72, y: 120, w: 200, h: 140 },
        { kind: 'rect', prst: 'roundRect', adj: { adj1: 0.18 } },
        {
          fill: {
            type: 'gradient',
            angle: 45,
            stops: [
              { offset: 0, color: '#7C3AED' },
              { offset: 1, color: '#22D3EE' },
            ],
          },
          stroke: { color: '#4C1D95', width: 2, dash: [8, 4] },
          body: {
            paragraphs: [
              para(
                [
                  {
                    text: 'roundRect\nadj1=0.18',
                    style: { size: 13, color: '#FFFFFF', bold: true },
                  },
                ],
                { align: 'center' },
              ),
            ],
            anchor: 'middle',
          },
        },
      ),
      // Pattern fill (a:pattFill)
      shape(
        { x: 296, y: 120, w: 200, h: 140 },
        { kind: 'rect', prst: 'rect' },
        {
          fill: { type: 'pattern', prst: 'pct20', fgColor: '#1D4ED8', bgColor: '#DBEAFE' },
          stroke: { color: '#1E40AF', width: 1.5 },
          body: {
            paragraphs: [
              para([{ text: 'pattern pct20', style: { size: 13, color: '#1E3A8A' } }], {
                align: 'center',
              }),
            ],
            anchor: 'middle',
          },
        },
      ),
      // Picture fill, tiled
      shape(
        { x: 520, y: 120, w: 200, h: 140 },
        { kind: 'rect', prst: 'rect' },
        {
          fill: { type: 'image', mediaId: image.id, mode: 'tile', scale: 45, alpha: 0.85 },
          stroke: { color: '#0F172A', width: 1.5 },
        },
      ),
      // Picture fill, stretched + semi transparent
      shape(
        { x: 744, y: 120, w: 200, h: 140 },
        { kind: 'ellipse', prst: 'ellipse' },
        {
          fill: { type: 'image', mediaId: image.id, mode: 'stretch', alpha: 0.7 },
          softEdge: { radius: 8 },
        },
      ),
      // Alpha solid + glow
      shape(
        { x: 968, y: 120, w: 200, h: 140 },
        { kind: 'rect', prst: 'rect', radius: 0.12 },
        {
          fill: { type: 'solid', color: '#F43F5E', alpha: 0.55 },
          stroke: { color: '#BE123C', width: 2 },
          glow: { color: '#FB7185', radius: 18, opacity: 0.85 },
          body: {
            paragraphs: [
              para(
                [{ text: 'alpha 55% + glow', style: { size: 13, color: '#FFFFFF', bold: true } }],
                { align: 'center' },
              ),
            ],
            anchor: 'middle',
          },
        },
      ),
      // Custom geometry (a:custGeom)
      shape(
        { x: 72, y: 300, w: 220, h: 190 },
        { kind: 'path', prst: 'rect' },
        {
          geom: {
            kind: 'path',
            prst: 'rect',
            custGeom: [
              { c: 'M', x: 0.5, y: 0.95 },
              { c: 'C', x1: 0.05, y1: 0.62, x2: 0.08, y2: 0.12, x: 0.5, y: 0.22 },
              { c: 'C', x1: 0.92, y1: 0.12, x2: 0.95, y2: 0.62, x: 0.5, y: 0.95 },
              { c: 'Z' },
            ],
          },
          fill: { type: 'solid', color: '#E11D48' },
          innerShadow: { color: '#7F1D1D', blur: 10, offsetX: 4, offsetY: 4, opacity: 0.6 },
          body: {
            paragraphs: [
              para(
                [{ text: 'custGeom\n心形路径', style: { size: 13, color: '#FFFFFF', bold: true } }],
                { align: 'center' },
              ),
            ],
            anchor: 'middle',
          },
        },
      ),
      // Shadow + rotation + flip
      shape(
        { x: 320, y: 300, w: 180, h: 190 },
        { kind: 'polygon', prst: 'triangle', points: [0.5, 0, 1, 1, 0, 1] },
        {
          fill: { type: 'solid', color: '#0EA5E9' },
          stroke: { color: '#075985', width: 2 },
          shadow: { color: '#0C4A6E', blur: 20, offsetX: 8, offsetY: 10, opacity: 0.45 },
          rotation: -12,
          flipX: true,
        },
      ),
      shape(
        { x: 528, y: 300, w: 180, h: 190 },
        { kind: 'rect', prst: 'rect' },
        {
          fill: { type: 'solid', color: '#22C55E' },
          opacity: 0.65,
          innerShadow: { color: '#14532D', blur: 14, offsetX: 0, offsetY: 6, opacity: 0.5 },
          body: {
            paragraphs: [
              para(
                [
                  {
                    text: '元素 opacity 65%\n+ innerShadow',
                    style: { size: 13, color: '#052E16' },
                  },
                ],
                { align: 'center' },
              ),
            ],
            anchor: 'middle',
          },
        },
      ),
      shape(
        { x: 736, y: 300, w: 180, h: 190 },
        { kind: 'rect', prst: 'rect', radius: 0.5 },
        {
          fill: {
            type: 'gradient',
            angle: 135,
            stops: [
              { offset: 0, color: '#FEF3C7' },
              { offset: 1, color: '#F59E0B' },
            ],
          },
          stroke: { color: '#B45309', width: 1.5 },
          glow: { color: '#FCD34D', radius: 16, opacity: 0.8 },
          softEdge: { radius: 6 },
          body: {
            paragraphs: [
              para(
                [{ text: 'glow + softEdge', style: { size: 13, color: '#78350F', bold: true } }],
                { align: 'center' },
              ),
            ],
            anchor: 'middle',
          },
        },
      ),
      // Dash/alpha stroke line (not a connector: no cxnSp bindings)
      {
        id: nextId('line'),
        type: 'line',
        x: 72,
        y: 540,
        width: 1096,
        height: 0,
        points: [0, 0, 1096, 0],
        stroke: { color: '#475569', width: 3, dash: [12, 8], alpha: 0.8 },
        head: 'diamond',
        tail: 'stealth',
      } as LineElement,
      text(
        { x: 72, y: 560, w: 1000, h: 40 },
        {
          paragraphs: [
            para([
              {
                text: '上排：渐变 / 图案 / 图片平铺 / 图片拉伸 / 半透明+发光　下排：自定义路径 / 阴影+旋转+翻转 / 元素透明度+内阴影 / 发光+柔边',
                style: { size: 13, color: '#475569' },
              },
            ]),
          ],
        },
      ),
    ];
  });

  /* ---------- 4. Connectors bound to shapes + nested groups ---------- */
  addSlide((slide) => {
    const left = shape(
      { x: 96, y: 150, w: 200, h: 120 },
      { kind: 'rect', prst: 'roundRect', radius: 0.1 },
      {
        id: 'cxn_shape_left',
        fill: { type: 'solid', color: '#DBEAFE' },
        stroke: { color: '#2563EB', width: 2 },
        body: {
          paragraphs: [
            para([{ text: '起点形状', style: { size: 15, color: '#1E3A8A' } }], {
              align: 'center',
            }),
          ],
          anchor: 'middle',
        },
      },
    );
    const right = shape(
      { x: 620, y: 400, w: 220, h: 120 },
      { kind: 'rect', prst: 'roundRect', radius: 0.1 },
      {
        id: 'cxn_shape_right',
        fill: { type: 'solid', color: '#DCFCE7' },
        stroke: { color: '#16A34A', width: 2 },
        body: {
          paragraphs: [
            para([{ text: '终点形状', style: { size: 15, color: '#14532D' } }], {
              align: 'center',
            }),
          ],
          anchor: 'middle',
        },
      },
    );
    // Children are stored relative to the group origin; the group itself is rotated to prove the
    // child coordinate system is not double-offset on export.
    const group: GroupElement = {
      id: 'sample_group',
      type: 'group',
      x: 300,
      y: 470,
      width: 420,
      height: 190,
      rotation: 6,
      children: [
        shape(
          { x: 0, y: 0, w: 200, h: 120 },
          { kind: 'ellipse', prst: 'ellipse' },
          {
            fill: { type: 'solid', color: '#FDE68A' },
            stroke: { color: '#B45309', width: 2 },
          },
        ),
        shape(
          { x: 180, y: 60, w: 160, h: 100 },
          { kind: 'rect', prst: 'rect', radius: 0.15 },
          {
            fill: { type: 'solid', color: '#A78BFA' },
            stroke: { color: '#5B21B6', width: 1.5 },
          },
        ),
        {
          id: 'nested_group',
          type: 'group',
          x: 210,
          y: 0,
          width: 190,
          height: 70,
          children: [
            text(
              { x: 0, y: 0, w: 190, h: 70 },
              {
                paragraphs: [
                  para(
                    [
                      {
                        text: '嵌套组合\n（相对坐标）',
                        style: { size: 14, color: '#1E293B', bold: true },
                      },
                    ],
                    { align: 'center' },
                  ),
                ],
                anchor: 'middle',
              },
              {
                fill: { type: 'solid', color: '#E2E8F0', alpha: 0.9 },
                cornerRadius: 8,
              },
            ),
          ],
        },
      ],
    };
    slide.elements = [
      text(
        { x: 72, y: 48, w: 700, h: 48 },
        {
          paragraphs: [
            para([{ text: '连接线与组合', style: { size: 28, bold: true, color: '#0F172A' } }]),
          ],
        },
      ),
      left,
      right,
      {
        id: nextId('line'),
        type: 'line',
        x: 296,
        y: 210,
        width: 324,
        height: 250,
        points: [0, 0, 324, 250],
        stroke: { color: '#2563EB', width: 2.5 },
        head: 'none',
        tail: 'triangle',
        startCxn: { shapeId: 'cxn_shape_left', site: 2 },
        endCxn: { shapeId: 'cxn_shape_right', site: 6 },
        route: 'straight',
      } as LineElement,
      {
        id: nextId('line'),
        type: 'line',
        x: 196,
        y: 270,
        width: 524,
        height: 230,
        points: [0, 0, 524, 230],
        stroke: { color: '#16A34A', width: 2.5, dash: [8, 5] },
        head: 'oval',
        tail: 'arrow',
        startCxn: { shapeId: 'cxn_shape_left', site: 4 },
        endCxn: { shapeId: 'cxn_shape_right', site: 0 },
        route: 'elbow',
      } as LineElement,
      group,
      text(
        { x: 72, y: 620, w: 1140, h: 60 },
        {
          paragraphs: [
            para([
              { text: '两条线都绑定到形状连接点：', style: { size: 13, color: '#475569' } },
              { text: 'stCxn/endCxn idx', style: { size: 13, color: '#0F172A', bold: true } },
              {
                text: '（0 上 / 2 右 / 4 下 / 6 左），绿线用 bentConnector3 走折线。组合内的子元素坐标相对组原点，组再旋转 6°。',
                style: { size: 13, color: '#475569' },
              },
            ]),
          ],
        },
      ),
    ];
  });

  /* ---------- 5. Tables: merges, per-side borders, styles ---------- */
  addSlide((slide) => {
    slide.notes = '表格备注：单元格边框属于单元格，共享边需要两侧都显式关闭才会消失。';
    const tableA: TableElement = {
      id: nextId('table'),
      type: 'table',
      x: 72,
      y: 128,
      width: 700,
      height: 296,
      style: 'accent',
      headerRow: true,
      bandRow: true,
      borderColor: '#93C5FD',
      colWidths: [220, 160, 160, 160],
      rowHeights: [56, 48, 48, 48, 48],
      rows: [
        [
          cell('合并表头（2 列）', {
            colSpan: 2,
            bold: true,
            size: 15,
            color: '#FFFFFF',
            fill: '#1D4ED8',
          }),
          { ...cell(''), covered: true, coveredBy: 'h' },
          cell('指标 A', { bold: true, size: 14, color: '#FFFFFF', fill: '#1D4ED8' }),
          cell('指标 B', { bold: true, size: 14, color: '#FFFFFF', fill: '#1D4ED8' }),
        ],
        [
          cell('跨行合并（2 行）', { rowSpan: 2, bold: true, fill: '#EFF6FF', color: '#1E3A8A' }),
          cell('10', { align: 'right' }),
          cell('20', { align: 'right' }),
          cell('30', { align: 'right', borders: { right: null } }),
        ],
        [
          { ...cell(''), covered: true, coveredBy: 'v' },
          cell('11', { align: 'right' }),
          cell('21', { align: 'right', borders: { left: '#F59E0B', bottom: null } }),
          cell('31', { align: 'right', fill: '#FEF3C7', color: '#92400E', bold: true }),
        ],
        [
          cell('行 3', { align: 'left' }),
          cell('多行\n文本', { valign: 'top', align: 'left' }),
          cell('22', { align: 'right' }),
          cell('32', { align: 'right' }),
        ],
        [
          cell('行 4（右边框已删）', { align: 'left', borders: { right: null } }),
          cell('13', { align: 'right' }),
          cell('23', { align: 'right' }),
          cell('33', { align: 'right' }),
        ],
      ],
    };
    const tableB: TableElement = {
      id: nextId('table'),
      type: 'table',
      x: 812,
      y: 128,
      width: 396,
      height: 216,
      style: 'minimal',
      headerRow: false,
      bandRow: true,
      borderColor: '#94A3B8',
      colWidths: [132, 132, 132],
      rowHeights: [56, 56, 56, 48],
      rows: [
        [
          cell('minimal', { bold: true }),
          cell('bandRow', { bold: true }),
          cell('无表头', { bold: true }),
        ],
        [cell('A1'), cell('B1'), cell('C1')],
        [cell('A2'), cell('B2'), cell('C2')],
        [
          cell('合并两格', { colSpan: 2, fill: '#E2E8F0', bold: true }),
          { ...cell(''), covered: true, coveredBy: 'h' },
          cell('C3', { borders: { bottom: null } }),
        ],
      ],
    };
    slide.elements = [
      text(
        { x: 72, y: 48, w: 800, h: 48 },
        {
          paragraphs: [
            para([
              {
                text: '表格 · 合并 · 逐边边框 · 配色方案',
                style: { size: 28, bold: true, color: '#0F172A' },
              },
            ]),
          ],
        },
      ),
      tableA,
      tableB,
      text(
        { x: 72, y: 556, w: 1140, h: 110 },
        {
          paragraphs: [
            para([
              { text: '左表 ', style: { size: 14, bold: true, color: '#0F172A' } },
              {
                text: 'accent 方案 + firstRow + bandRow：gridSpan=2 / rowSpan=2 的合并，被覆盖单元格保留 hMerge/vMerge 占位；第 1 行第 4 列右边框显式 noFill，第 3 行第 3 列左边框改橙色并关闭底边。',
                style: { size: 14, color: '#475569' },
              },
            ]),
            para([
              { text: '右表 ', style: { size: 14, bold: true, color: '#0F172A' } },
              {
                text: 'minimal 方案 + 自定义 borderColor：无表头、隔行填充，最后一行横向合并。',
                style: { size: 14, color: '#475569' },
              },
            ]),
          ],
        },
      ),
    ];
  });

  /* ---------- 6. Pictures + audio + click actions ---------- */
  addSlide((slide) => {
    slide.elements = [
      text(
        { x: 72, y: 48, w: 800, h: 48 },
        {
          paragraphs: [
            para([
              {
                text: '图片 · 裁剪 · 媒体 · 动作',
                style: { size: 28, bold: true, color: '#0F172A' },
              },
            ]),
          ],
        },
      ),
      {
        id: nextId('image'),
        type: 'image',
        x: 72,
        y: 128,
        width: 420,
        height: 262,
        mediaId: image.id,
        crop: { left: 0.08, top: 0.06, right: 0.08, bottom: 0.06 },
        adjust: { brightness: 8, contrast: 6 },
        clipShape: 'roundRect',
        cornerRadius: 14,
        stroke: { color: '#1D4ED8', width: 2 },
      },
      {
        id: nextId('image'),
        type: 'image',
        x: 520,
        y: 128,
        width: 300,
        height: 300,
        mediaId: image.id,
        clipShape: 'ellipse',
        shadow: { color: '#0F172A', blur: 22, offsetX: 0, offsetY: 10, opacity: 0.4 },
      },
      {
        id: nextId('audio'),
        type: 'audio',
        x: 860,
        y: 128,
        width: 348,
        height: 88,
        mediaId: audio.id,
        playTrigger: 'click',
        loop: true,
        volume: 80,
      },
      text(
        { x: 860, y: 232, w: 348, h: 80 },
        {
          paragraphs: [
            para([
              {
                text: 'WAV 音频元素：单击播放、循环、音量 80（音量仅本地放映生效，导出不写音量节点）。',
                style: { size: 13, color: '#475569' },
              },
            ]),
          ],
        },
      ),
      shape(
        { x: 860, y: 330, w: 348, h: 100 },
        { kind: 'rect', prst: 'roundRect', radius: 0.12 },
        {
          fill: { type: 'solid', color: '#F1F5F9' },
          stroke: { color: '#CBD5E1', width: 1.5 },
          action: { type: 'url', url: 'https://example.com/slide-editor' },
          hyperlink: 'https://example.com/slide-editor',
          body: {
            paragraphs: [
              para(
                [
                  {
                    text: '单击动作：打开链接\n（action.url + hlinkClick）',
                    style: { size: 14, color: '#1D4ED8', bold: true },
                  },
                ],
                { align: 'center' },
              ),
            ],
            anchor: 'middle',
          },
        },
      ),
      {
        id: nextId('image'),
        type: 'image',
        x: 72,
        y: 430,
        width: 420,
        height: 200,
        mediaId: image.id,
        crop: { left: 0, top: 0.25, right: 0, bottom: 0.25 },
        adjust: { brightness: -12, contrast: 15 },
      },
      text(
        { x: 520, y: 452, w: 320, h: 150 },
        {
          paragraphs: [
            para(
              [
                {
                  text: '左上：圆角矩形裁剪 + 亮度/对比度调整',
                  style: { size: 13, color: '#475569' },
                },
              ],
              { spaceAfter: 6 },
            ),
            para([{ text: '中上：椭圆裁剪 + 外阴影', style: { size: 13, color: '#475569' } }], {
              spaceAfter: 6,
            }),
            para([{ text: '左下：上下裁边 + 降低亮度', style: { size: 13, color: '#475569' } }]),
          ],
        },
      ),
    ];
  });

  /* ---------- 7. Native charts (grafted after export) ---------- */
  addSlide((slide) => {
    slide.elements = [
      text(
        { x: 72, y: 40, w: 900, h: 48 },
        {
          paragraphs: [
            para([
              { text: '原生图表（可编辑数据）', style: { size: 28, bold: true, color: '#0F172A' } },
            ]),
          ],
        },
      ),
      text(
        { x: 72, y: 664, w: 1140, h: 40 },
        {
          paragraphs: [
            para([
              {
                text: '图表部件由 pptxgenjs 通道生成后嫁接进本包：条形图为双系列，饼图为单系列，均带内嵌工作簿，可在 PowerPoint 里“编辑数据”。',
                style: { size: 13, color: '#475569' },
              },
            ]),
          ],
        },
      ),
    ];
    slide.notes =
      '图表页备注：这一页的 chart1.xml / chart2.xml 与内嵌 xlsx 不是手写通道产出的，导入时应解析为 ChartElement。';
  });

  /* ---------- 8. Formula + placeholder fallback ---------- */
  addSlide((slide) => {
    slide.elements = [
      text(
        { x: 72, y: 48, w: 800, h: 48 },
        {
          paragraphs: [
            para([{ text: '公式与降级占位', style: { size: 28, bold: true, color: '#0F172A' } }]),
          ],
        },
      ),
      {
        id: nextId('formula'),
        type: 'formula',
        x: 72,
        y: 140,
        width: 300,
        height: 120,
        latex: 'E = mc^2',
        fontSize: 40,
        color: '#0F172A',
      },
      text(
        { x: 72, y: 280, w: 460, h: 120 },
        {
          paragraphs: [
            para([
              {
                text: '公式元素：手写通道目前把 LaTeX 源画成文本框（pptxgenjs 通道没有 OMML 能力），这里保留以获得导出/再导入的覆盖。',
                style: { size: 13, color: '#475569' },
              },
            ]),
          ],
        },
      ),
      {
        id: nextId('placeholder'),
        type: 'placeholder',
        x: 620,
        y: 140,
        width: 560,
        height: 240,
        sourceKind: 'diagram',
        label: 'SmartArt 图示导出的降级占位',
      },
      text(
        { x: 620, y: 396, w: 560, h: 80 },
        {
          paragraphs: [
            para([
              {
                text: 'PlaceholderElement：导入不支持的 chart/diagram/oleObj 时保留 sourceKind 与 label，导出写回带说明的占位框。',
                style: { size: 13, color: '#475569' },
              },
            ]),
          ],
        },
      ),
    ];
  });

  /* ---------- 9. Transition + entrance animations ---------- */
  addSlide((slide) => {
    slide.transition = { type: 'push', duration: 600, advanceOnClick: true };
    const title = text(
      { x: 72, y: 60, w: 1000, h: 70 },
      {
        paragraphs: [
          para([{ text: '切换与入场动画', style: { size: 30, bold: true, color: '#0F172A' } }]),
        ],
      },
    );
    const items = [
      text(
        { x: 132, y: 190, w: 900, h: 70 },
        {
          paragraphs: [
            para([{ text: '① fadeIn · 单击触发 · 600ms', style: { size: 22, color: '#1D4ED8' } }]),
          ],
        },
      ),
      text(
        { x: 132, y: 290, w: 900, h: 70 },
        {
          paragraphs: [
            para([
              {
                text: '② flyIn · 与上一动画同时 · 延迟 200ms',
                style: { size: 22, color: '#7C3AED' },
              },
            ]),
          ],
        },
      ),
      text(
        { x: 132, y: 390, w: 900, h: 70 },
        {
          paragraphs: [
            para([
              { text: '③ wipeIn · 上一动画之后 · 450ms', style: { size: 22, color: '#0F766E' } },
            ]),
          ],
        },
      ),
    ];
    slide.elements = [title, ...items];
    slide.animations = [
      {
        id: 'anim_1',
        elementId: title.id,
        effect: 'fadeIn',
        duration: 500,
        delay: 0,
        trigger: 'onClick',
      },
      {
        id: 'anim_2',
        elementId: items[0].id,
        effect: 'fadeIn',
        duration: 600,
        delay: 0,
        trigger: 'withPrevious',
      },
      {
        id: 'anim_3',
        elementId: items[1].id,
        effect: 'flyIn',
        duration: 700,
        delay: 200,
        trigger: 'withPrevious',
      },
      {
        id: 'anim_4',
        elementId: items[2].id,
        effect: 'wipeIn',
        duration: 450,
        delay: 0,
        trigger: 'afterPrevious',
      },
    ];
    slide.notes =
      '动画页备注：fadeIn / flyIn / wipeIn 三种效果与 onClick / withPrevious / afterPrevious 三种触发都已写入 p:timing。';
  });

  /* ---------- 10. Hidden slide with pattern background ---------- */
  addSlide((slide) => {
    slide.hidden = true;
    slide.background = {
      type: 'pattern',
      prst: 'ltDnDiag',
      fgColor: '#E2E8F0',
      bgColor: '#F8FAFC',
    };
    slide.notes =
      '隐藏页备注：hidden=true 对应 p:sld@show="0"，放映与打印都跳过，但仍可编辑、仍随文档保存。';
    slide.elements = [
      text(
        { x: 96, y: 120, w: 1000, h: 90 },
        {
          paragraphs: [
            para([
              { text: '隐藏页（放映时跳过）', style: { size: 30, bold: true, color: '#334155' } },
            ]),
          ],
        },
      ),
      text(
        { x: 96, y: 230, w: 900, h: 200 },
        {
          paragraphs: [
            para(
              [{ text: '页面背景使用图案填充 ltDnDiag；', style: { size: 18, color: '#475569' } }],
              { spaceAfter: 8 },
            ),
            para([{ text: 'p:sld@show="0" 已写入；', style: { size: 18, color: '#475569' } }], {
              spaceAfter: 8,
            }),
            para([{ text: '备注见演讲者视图。', style: { size: 18, color: '#475569' } }]),
          ],
        },
      ),
    ];
  });

  /* Sections + comments: both only exist in the hand-written channel */
  doc.sections = [
    { id: 'section_intro', name: '开场', startSlideId: doc.slides[0].id },
    { id: 'section_content', name: '内容', startSlideId: doc.slides[1].id },
    { id: 'section_motion', name: '演示与收尾', startSlideId: doc.slides[8].id },
  ];
  doc.comments = [
    {
      id: 'thread_sample_1',
      anchor: {
        kind: 'element',
        slideId: doc.slides[2].id,
        elementId: doc.slides[2].elements[1].id,
        dx: 0.5,
        dy: 0.25,
      },
      resolved: false,
      comments: [
        {
          id: 'comment_sample_1',
          author: 'sample',
          createdAt: Date.UTC(2026, 0, 1),
          body: '示例评论：检查渐变填充与圆角调整值的导出结果。',
        },
      ],
    },
  ];

  return { doc, audioId: audio.id };
}

/* ------------------------------------------------------------------ *
 * Native chart graft
 * ------------------------------------------------------------------ */

type ChartKind = 'bar' | 'pie';

interface ChartSpec {
  slideIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  kind: ChartKind;
  name: string;
}

const CHART_SPECS: ChartSpec[] = [
  { slideIndex: 6, x: 72, y: 104, width: 604, height: 544, kind: 'bar', name: '季度收入与成本' },
  { slideIndex: 6, x: 704, y: 104, width: 504, height: 544, kind: 'pie', name: '渠道占比' },
];

/** Chart-only deck through pptxgenjs, whose chart parts are natively editable */
async function buildChartParts(): Promise<
  Map<ChartKind, { chart: string; rels?: string; embeddings: Map<string, Uint8Array> }>
> {
  const doc = createDoc('chart-parts');
  const bar = createChartElement(doc) as ChartElement;
  bar.chartType = 'bar';
  bar.categories = ['Q1', 'Q2', 'Q3', 'Q4'];
  bar.series = [
    { name: '收入', values: [12.4, 18.2, 9.6, 22.1] },
    { name: '成本', values: [7.8, 11.4, 6.9, 13.5] },
  ];
  bar.title = '季度收入与成本（万元）';
  bar.options = { legend: true, dataLabels: false, gridLines: true };
  bar.x = 40;
  bar.y = 40;
  bar.width = 600;
  bar.height = 400;
  const pie = createChartElement(doc) as ChartElement;
  pie.chartType = 'pie';
  pie.categories = ['官网', '渠道', '直客', '其他'];
  pie.series = [{ name: '占比', values: [42, 28, 20, 10] }];
  pie.title = '渠道占比';
  pie.options = { legend: true, dataLabels: true };
  pie.x = 40;
  pie.y = 480;
  pie.width = 600;
  pie.height = 400;
  doc.slides[0].elements = [bar, pie];

  const result = await exportPptx(doc, { channel: 'pptxgen' });
  if (!result.ok) throw new Error(`chart export failed: ${result.error}`);
  const zip = await JSZip.loadAsync(result.value);
  const parts = new Map<
    ChartKind,
    { chart: string; rels?: string; embeddings: Map<string, Uint8Array> }
  >();
  const chartNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/charts\/chart\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
  for (const chartName of chartNames) {
    const xml = await zip.file(chartName)!.async('string');
    const kind: ChartKind | null = xml.includes('<c:barChart>')
      ? 'bar'
      : xml.includes('<c:pieChart>')
        ? 'pie'
        : null;
    if (!kind || parts.has(kind)) continue;
    const relsName = chartName.replace('charts/', 'charts/_rels/') + '.rels';
    const rels = zip.file(relsName) ? await zip.file(relsName)!.async('string') : undefined;
    const embeddings = new Map<string, Uint8Array>();
    if (rels) {
      for (const match of rels.matchAll(/Target="\.\.\/embeddings\/([^"]+)"/g)) {
        const file = zip.file(`ppt/embeddings/${match[1]}`);
        if (file) embeddings.set(match[1], await file.async('uint8array'));
      }
    }
    parts.set(kind, { chart: xml, rels, embeddings });
  }
  for (const kind of ['bar', 'pie'] as ChartKind[]) {
    if (!parts.has(kind)) throw new Error(`no native ${kind} chart part produced`);
  }
  return parts;
}

function graphicFrameXml(spec: ChartSpec, rId: string, shapeId: number): string {
  const emu = (px: number) => Math.round(px * 9525);
  const name = spec.name.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return [
    '<p:graphicFrame>',
    `<p:nvGraphicFramePr><p:cNvPr id="${shapeId}" name="${name}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>`,
    `<p:xfrm><a:off x="${emu(spec.x)}" y="${emu(spec.y)}"/><a:ext cx="${emu(spec.width)}" cy="${emu(spec.height)}"/></p:xfrm>`,
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">',
    `<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${rId}"/>`,
    '</a:graphicData></a:graphic>',
    '</p:graphicFrame>',
  ].join('');
}

const CHART_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function graftCharts(bytes: Uint8Array): Promise<Uint8Array> {
  const parts = await buildChartParts();
  const zip = await JSZip.loadAsync(bytes);
  const contentTypes = await zip.file('[Content_Types].xml')!.async('string');
  const extraTypes: string[] = [];

  let chartNumber = 0;
  for (const spec of CHART_SPECS) {
    chartNumber += 1;
    const part = parts.get(spec.kind)!;
    const chartName = `ppt/charts/chart${chartNumber}.xml`;
    const relsName = `ppt/charts/_rels/chart${chartNumber}.xml.rels`;
    zip.file(chartName, part.chart);
    const rels = part.rels;
    if (rels) {
      // Embeddings keep their source names (the target package has no embeddings yet)
      for (const [file, data] of part.embeddings) zip.file(`ppt/embeddings/${file}`, data);
      zip.file(relsName, rels);
    }
    extraTypes.push(`<Override PartName="/${chartName}" ContentType="${CHART_CONTENT_TYPE}"/>`);
    if (part.embeddings.size > 0 && !contentTypes.includes('Extension="xlsx"')) {
      extraTypes.push(`<Default Extension="xlsx" ContentType="${XLSX_CONTENT_TYPE}"/>`);
    }

    // Slide relationship: rId must not collide with layout/media/notes/action rIds
    const slideNo = spec.slideIndex + 1;
    const relsPath = `ppt/slides/_rels/slide${slideNo}.xml.rels`;
    const slideRels = await zip.file(relsPath)!.async('string');
    const used = [...slideRels.matchAll(/Id="rId(\d+)"/g)].map((m) => Number(m[1]));
    const rId = `rId${Math.max(0, ...used) + 1}`;
    zip.file(
      relsPath,
      slideRels.replace(
        '</Relationships>',
        `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${chartNumber}.xml"/></Relationships>`,
      ),
    );

    // Slide XML: the graphicFrame goes last so it sits on top of the caption text
    const slidePath = `ppt/slides/slide${slideNo}.xml`;
    const slideXml = await zip.file(slidePath)!.async('string');
    zip.file(
      slidePath,
      slideXml.replace(
        '</p:spTree>',
        `${graphicFrameXml(spec, rId, 900 + chartNumber)}</p:spTree>`,
      ),
    );
  }

  zip.file(
    '[Content_Types].xml',
    contentTypes.replace('</Types>', `${extraTypes.join('')}</Types>`),
  );
  const output = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });
  return new Uint8Array(output);
}

/* ------------------------------------------------------------------ *
 * Inspect + write
 * ------------------------------------------------------------------ */

function describe(doc: SlideDoc): string {
  const counts = new Map<string, number>();
  const walk = (elements: SlideDoc['slides'][number]['elements']) => {
    for (const element of elements) {
      counts.set(element.type, (counts.get(element.type) ?? 0) + 1);
      if (element.type === 'group') walk(element.children);
    }
  };
  for (const slide of doc.slides) walk(slide.elements);
  return [...counts.entries()].map(([type, n]) => `${type}×${n}`).join('  ');
}

async function main(): Promise<void> {
  const { doc } = buildDeck();
  const black = await exportPptx(doc, { channel: 'legacy' });
  if (!black.ok) throw new Error(`legacy export failed: ${black.error}`);
  const bytes = await graftCharts(black.value);
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, bytes);

  const check = await importPptxBytes(bytes, 'slide-editor-comprehensive.pptx');
  if (!check.ok) throw new Error(`sample does not re-import: ${check.error}`);
  const imported = check.value.doc;
  console.log(`wrote ${OUT} (${(bytes.length / 1024).toFixed(1)} KB)`);
  console.log(`slides: ${imported.slides.length}, media: ${Object.keys(imported.media).length}`);
  console.log(`source elements: ${describe(doc)}`);
  console.log(`re-imported elements: ${describe(imported)}`);
  const report = check.value.report;
  console.log(
    `re-import report: placeholders=${report.placeholders}, skipped=${report.skipped.length}, unsupportedMotion=${report.unsupportedMotion?.length ?? 0}`,
  );
  if (report.skipped.length > 0)
    console.log(`  skipped: ${report.skipped.slice(0, 12).join(', ')}`);
  if (report.unsupportedMotion?.length)
    console.log(`  motion: ${report.unsupportedMotion.join(', ')}`);
}

await main();

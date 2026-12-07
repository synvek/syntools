import Konva from 'konva';
import { slideBackgroundOf } from '../core';
import type { Slide, SlideDoc } from '../model/types';
import { backgroundFillProps, backgroundImage } from '../render/background';
import { createElementNode } from '../render/nodes';

/**
 * Per-slide raster export (PDF / PNG).
 *
 * A separate offscreen stage from thumbnails: export resolution is far higher (1920px+), and sharing the
 * cache would push large images into the thumbnail LRU, wasting memory.
 */

/** Target width for export: at least 1920px; widescreen documents take the larger of that and 2× the original size */
const MIN_EXPORT_WIDTH = 1920;

let host: HTMLDivElement | null = null;
let stage: Konva.Stage | null = null;
let layer: Konva.Layer | null = null;

function ensureStage(width: number, height: number): boolean {
  if (typeof document === 'undefined') return false;
  if (!host) {
    host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    Object.assign(host.style, {
      position: 'absolute',
      left: '-99999px',
      top: '0',
      pointerEvents: 'none',
    });
    document.body.appendChild(host);
  }
  if (!stage) {
    stage = new Konva.Stage({ container: host, width, height });
    layer = new Konva.Layer();
    stage.add(layer);
  }
  stage.size({ width, height });
  return true;
}

/** One slide → PNG dataURL */
export function renderSlideToDataUrl(
  doc: SlideDoc,
  slide: Slide,
  width?: number,
): string | undefined {
  const pixelWidth = Math.max(width ?? MIN_EXPORT_WIDTH, doc.width * 2);
  const scale = pixelWidth / doc.width;
  const pixelHeight = Math.round(doc.height * scale);
  if (!ensureStage(pixelWidth, pixelHeight) || !layer || !stage) return undefined;

  layer.destroyChildren();
  layer.scale({ x: scale, y: scale });
  layer.position({ x: 0, y: 0 });
  const background = slideBackgroundOf(doc, slide);
  layer.add(
    new Konva.Rect({
      width: doc.width,
      height: doc.height,
      // Export cannot await decoding; callers prewarm the cache by rendering the canvas first
      ...backgroundFillProps(
        background,
        doc.width,
        doc.height,
        '#FFFFFF',
        backgroundImage(background, doc.media, () => undefined),
      ),
    }),
  );
  for (const element of slide.elements) {
    if (element.visible === false) continue;
    const node = createElementNode(element, {
      media: doc.media,
      // Offscreen export has no chance to await async decoding: undecoded images draw a placeholder, and callers
      // can prewarm through imageCache (trigger one canvas render before exporting) to avoid it
      onImageReady: () => undefined,
    });
    node.listening(false);
    layer.add(node);
  }
  layer.draw();
  return stage.toDataURL({ pixelRatio: 1, mimeType: 'image/png' });
}

/** PNG dataURL → bytes */
export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] ?? '';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function disposeRaster(): void {
  stage?.destroy();
  host?.remove();
  stage = null;
  layer = null;
  host = null;
}

/**
 * Speaker notes → PNG for handout PDFs (M2-4).
 *
 * Rasterized rather than drawn with pdf-lib's standard fonts: Helvetica carries no CJK glyphs, so
 * Chinese notes would print as boxes. A bitmap has no such limit and matches the slide bitmaps
 * sitting next to it.
 */
export function renderNotesToDataUrl(
  notes: string,
  width: number,
  height: number,
): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const text = notes.trim();
  if (!text || width <= 0 || height <= 0) return undefined;

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext('2d');
  if (!context) return undefined;

  const fontSize = Math.max(8, Math.round(canvas.height / 7));
  const lineHeight = Math.round(fontSize * 1.3);
  context.font = `${fontSize}px system-ui, -apple-system, sans-serif`;
  context.fillStyle = '#374151';
  context.textBaseline = 'top';

  let line = '';
  let y = 0;
  for (const char of text) {
    const candidate = line + char;
    if (char === '\n' || context.measureText(candidate).width > canvas.width - 4) {
      context.fillText(line, 2, y);
      y += lineHeight;
      line = char === '\n' ? '' : char;
      // Remaining lines would be clipped anyway; stop before drawing outside the strip
      if (y > canvas.height - lineHeight) return canvas.toDataURL('image/png');
    } else {
      line = candidate;
    }
  }
  if (line && y <= canvas.height - lineHeight) context.fillText(line, 2, y);
  return canvas.toDataURL('image/png');
}

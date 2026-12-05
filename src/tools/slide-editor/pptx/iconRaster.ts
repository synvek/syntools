import { findIcon, iconSvg } from '../model/icons';
import type { IconElement, SlideDoc, SlideElement } from '../model/types';

/**
 * Built-in SVG icons → PNG (M4-2).
 *
 * Icons are vectors on the canvas (`Konva.Path`), but neither pptxgenjs nor the hand-written writer can
 * express an SVG path, so a 24×24 icon is rasterized once per export and inserted as a picture. The
 * rasterizer needs a browser canvas: in a non-browser environment (jsdom, unit tests) it returns `null`
 * and the callers fall back to a labelled placeholder box, so an export never silently loses the icon.
 */

/** Rasterized icon bytes plus the data URL pptxgenjs wants */
export interface RasterizedIcon {
  bytes: Uint8Array;
  dataUrl: string;
}

/**
 * Decoding an SVG data URL has no intrinsic timeout, and a non-browser environment never fires `load`.
 * Bounding it keeps a stuck decode from hanging the whole export.
 */
const DECODE_TIMEOUT_MS = 1000;

/** Rasterize an SVG string; `null` when canvas / image decoding is unavailable */
export async function rasterizeIconPng(svg: string, size: number): Promise<RasterizedIcon | null> {
  try {
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    try {
      const image = new Image();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('svg decode timed out')),
          DECODE_TIMEOUT_MS,
        );
        const done = (finish: () => void) => () => {
          clearTimeout(timer);
          finish();
        };
        image.onload = done(resolve);
        image.onerror = done(() => reject(new Error('svg load failed')));
        image.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext('2d');
      if (!context) return null;
      context.drawImage(image, 0, 0, size, size);
      const dataUrl = canvas.toDataURL('image/png');
      const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      const binary = atob(base64);
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      return bytes.byteLength > 0 ? { bytes, dataUrl } : null;
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

/** Pixels per icon edge used for the bitmap (2× the on-canvas size keeps it crisp when scaled) */
export function iconRasterSize(element: Pick<IconElement, 'width' | 'height'>): number {
  return Math.max(1, Math.round(Math.min(element.width, element.height) * 2));
}

/** Identical icons share one media part, so the key ignores position but keeps tint and size */
export function iconElementKey(
  element: Pick<IconElement, 'iconId' | 'color' | 'width' | 'height'>,
): string {
  return `${element.iconId}|${element.color ?? ''}|${iconRasterSize(element)}`;
}

/** mediaId used for an icon inside `relMap` (it has no `doc.media` entry of its own) */
export function iconMediaId(key: string): string {
  return `icon:${key}`;
}

export interface IconMediaEntry {
  key: string;
  mediaId: string;
  fileName: string;
  bytes: Uint8Array;
}

/** Every visible icon in a slide, groups included */
export function collectIconElements(elements: SlideElement[]): IconElement[] {
  const icons: IconElement[] = [];
  const walk = (list: SlideElement[]): void => {
    for (const element of list) {
      if (element.visible === false) continue;
      if (element.type === 'group') {
        walk(element.children);
        continue;
      }
      if (element.type === 'icon') icons.push(element);
    }
  };
  walk(elements);
  return icons;
}

/**
 * Rasterize the document's icons, once per distinct key.
 *
 * `firstImageIndex` continues the `imageN` naming of the surrounding package (media entries are
 * numbered before the icons), so an icon never overwrites a real picture.
 */
export async function collectIconMedia(
  doc: SlideDoc,
  firstImageIndex: number,
): Promise<Map<string, IconMediaEntry>> {
  const entries = new Map<string, IconMediaEntry>();
  let index = firstImageIndex;

  for (const slide of doc.slides) {
    for (const element of collectIconElements(slide.elements ?? [])) {
      const key = iconElementKey(element);
      if (entries.has(key)) continue;
      const icon = findIcon(element.iconId);
      if (!icon) continue;
      const raster = await rasterizeIconPng(
        iconSvg(icon, element.color ?? '#2563EB'),
        iconRasterSize(element),
      );
      if (!raster) continue;
      entries.set(key, {
        key,
        mediaId: iconMediaId(key),
        fileName: `image${index}.png`,
        bytes: raster.bytes,
      });
      index += 1;
    }
  }

  return entries;
}

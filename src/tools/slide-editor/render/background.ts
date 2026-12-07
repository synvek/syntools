import type { RectConfig } from 'konva/lib/shapes/Rect';
import { normalizeBackground } from '../core';
import type { MediaAsset, SlideBackground } from '../model/types';
import { acquireImage } from './imageCache';
import { patternTile } from './patternTile';

/**
 * Slide background → Konva fill props.
 *
 * Since v2 backgrounds support linear gradients, and canvas / thumbnail / presentation / raster export all
 * render it, this lives in one pure function instead of repeating the angle math in four places.
 *
 * Angular convention matches PowerPoint: 0° left→right, 90° top→bottom, 180° right→left, 270° bottom→top.
 */

/** Gradient direction vector → start/end points on the bounding box */
export function gradientEnds(
  angle: number,
  width: number,
  height: number,
): [{ x: number; y: number }, { x: number; y: number }] {
  const rad = (angle * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  // Projected length of the direction line onto the bounding box
  const length = Math.abs(width * dx) + Math.abs(height * dy);
  const cx = width / 2;
  const cy = height / 2;
  return [
    { x: cx - (dx * length) / 2, y: cy - (dy * length) / 2 },
    { x: cx + (dx * length) / 2, y: cy + (dy * length) / 2 },
  ];
}

/**
 * Decoded bitmap of an image background (`p:bgPr/a:blipFill`).
 *
 * Returns `undefined` until the picture is ready and calls `onReady` when it arrives, so the caller
 * can repaint. Background pictures were previously dropped entirely, leaving the page blank.
 */
export function backgroundImage(
  bg: SlideBackground | undefined,
  media: Record<string, MediaAsset> | undefined,
  onReady: () => void,
): HTMLImageElement | undefined {
  const fill = normalizeBackground(bg);
  if (fill?.type !== 'image') return undefined;
  const asset = media?.[fill.mediaId];
  if (!asset) return undefined;
  return acquireImage(asset, (image) => {
    if (image) onReady();
  });
}

/**
 * Build the fill config for a Konva.Rect.
 *
 * - solid / default → `{ fill }`
 * - gradient → the `fillLinearGradient*` trio
 * - picture → a stretched pattern tile (`image` comes from `backgroundImage`)
 * - no fill → `{ fill: 'transparent' }` (the node is still needed to cover the page area)
 */
export function backgroundFillProps(
  bg: SlideBackground | undefined,
  width: number,
  height: number,
  fallback = '#FFFFFF',
  image?: HTMLImageElement,
): RectConfig {
  const fill = normalizeBackground(bg);
  if (!fill || fill.type === 'none') return { fill: 'transparent' };
  if (fill.type === 'solid') return { fill: fill.color };
  if (fill.type === 'pattern') {
    const tile = patternTile(fill);
    if (!tile) return { fill: fill.bgColor };
    return {
      // Same tile as the shape fills; the page rect is just a much larger consumer of it
      fillPatternImage: tile as unknown as HTMLImageElement,
      fillPatternRepeat: 'repeat',
      fillPatternScale: { x: 1, y: 1 },
      fillPriority: 'pattern',
    };
  }

  if (fill.type === 'image') {
    if (!image) return { fill: fallback };
    // `a:stretch/a:fillRect` covers the page: one tile scaled to the page box
    const sourceWidth = image.naturalWidth || width;
    const sourceHeight = image.naturalHeight || height;
    return {
      fillPatternImage: image,
      fillPatternRepeat: 'no-repeat',
      fillPatternScale: { x: width / sourceWidth, y: height / sourceHeight },
      fillPriority: 'pattern',
    };
  }
  const stops = fill.stops.length > 0 ? fill.stops : [{ offset: 0, color: fallback }];
  const [start, end] = gradientEnds(fill.angle ?? 0, width, height);
  const colorStops: (number | string)[] = [];
  for (const stop of [...stops].sort((a, b) => a.offset - b.offset)) {
    colorStops.push(Math.min(1, Math.max(0, stop.offset)), stop.color);
  }
  return {
    fillLinearGradientStartPoint: start,
    fillLinearGradientEndPoint: end,
    fillLinearGradientColorStops: colorStops,
  };
}

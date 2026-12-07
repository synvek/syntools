import type { SlideElement } from '../model/types';

/**
 * Flip the content **inside** the element box.
 *
 * Konva mirrors around the node origin, so `scaleX: -1` alone drew the shape to the left of its
 * x (a flipped picture landed on top of its neighbour). PowerPoint keeps the bounding box and
 * mirrors within it, which is exactly what the matching offset does.
 *
 * Kept in its own module so the mapping can be unit-tested without loading Konva.
 */
export function flipAttrs(element: SlideElement): {
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
} {
  return {
    scaleX: element.flipX ? -1 : 1,
    scaleY: element.flipY ? -1 : 1,
    offsetX: element.flipX ? element.width : 0,
    offsetY: element.flipY ? element.height : 0,
  };
}

import type { Slide } from './types';

/**
 * Hidden-slide navigation (M2-4).
 *
 * A hidden slide stays in the deck and stays editable, but presentations and printing skip it.
 * Everything here is pure so the "next slide" button, the presenter and the print pipeline agree.
 */

/** Indexes of the slides that should be shown, in order. All of them when nothing is hidden. */
export function visibleSlideIndexes(slides: readonly Slide[]): number[] {
  const indexes: number[] = [];
  slides.forEach((slide, index) => {
    if (!slide.hidden) indexes.push(index);
  });
  return indexes;
}

/**
 * Next visible slide from `from`, walking by `step` (+1 / -1) and wrapping at both ends.
 *
 * Returning `from` when nothing else is visible keeps a single-slide deck usable instead of jumping
 * to `-1`; `count` of 0 yields -1 so callers can bail out.
 */
export function nextVisibleIndex(slides: readonly Slide[], from: number, step: 1 | -1): number {
  const visible = visibleSlideIndexes(slides);
  if (visible.length === 0) return -1;

  const position = visible.indexOf(from);
  if (position === -1) {
    // Currently on a hidden slide: continue from the nearest visible one in the walking direction
    if (step === 1) {
      const ahead = visible.find((index) => index > from);
      return ahead ?? visible[0];
    }
    const behind = [...visible].reverse().find((index) => index < from);
    return behind ?? visible[visible.length - 1];
  }

  const next = position + step;
  if (next >= visible.length) return visible[0];
  if (next < 0) return visible[visible.length - 1];
  return visible[next];
}

/** First visible slide, or -1 when the deck is empty or fully hidden */
export function firstVisibleIndex(slides: readonly Slide[]): number {
  return visibleSlideIndexes(slides)[0] ?? -1;
}

/** Slide numbers (1-based) of visible slides, used for the counter "3 / 12" skipping hidden ones */
export function visibleSlidePosition(slides: readonly Slide[], index: number): number {
  const visible = visibleSlideIndexes(slides);
  const position = visible.indexOf(index);
  return position === -1 ? 0 : position + 1;
}

import type { SlideDoc, SlideElement, TextBody } from './types';

/**
 * Font availability probe (M0-4).
 *
 * A pptx only stores font *names*; whether the family exists on the viewer's machine is a rendering
 * concern. A deck that looks right on the author's Mac can silently reflow on Windows, so import
 * collects the families actually used and reports the ones this browser cannot resolve.
 *
 * Pure functions plus one thin browser adapter, so the collection logic is unit-testable.
 */

/** Theme font references (`+mj-lt`, `+mn-ea`…) are resolved through the theme, not installed families */
const THEME_FONT_REF = /^\+(mj|mn)-[a-z]{2}$/i;

/** Generic CSS families always resolve to something, so probing them is meaningless */
const GENERIC_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
  'emoji',
  'math',
  'fangsong',
]);

function collectFromBody(body: TextBody | undefined, into: Set<string>): void {
  if (!body) return;
  for (const paragraph of body.paragraphs) {
    for (const run of paragraph.runs) {
      const font = run.style?.font?.trim();
      if (font && !THEME_FONT_REF.test(font)) into.add(font);
    }
  }
}

function collectFromElement(element: SlideElement, into: Set<string>): void {
  if (element.type === 'text' || element.type === 'shape') {
    collectFromBody(element.body, into);
    return;
  }
  if (element.type === 'group') {
    for (const child of element.children) collectFromElement(child, into);
  }
}

/**
 * Every non-theme family the deck draws text with, across slides, layouts and masters
 * (master/layout text shows on the canvas too, so a missing family there matters as much).
 */
export function documentFonts(doc: SlideDoc): string[] {
  const fonts = new Set<string>();
  for (const themeFont of [doc.theme?.majorFont, doc.theme?.minorFont]) {
    const name = themeFont?.latin?.trim();
    if (name && !THEME_FONT_REF.test(name)) fonts.add(name);
  }
  for (const container of [...(doc.slides ?? []), ...(doc.layouts ?? []), ...(doc.masters ?? [])]) {
    for (const element of container.elements ?? []) collectFromElement(element, fonts);
  }
  return [...fonts].sort((a, b) => a.localeCompare(b));
}

export type FontChecker = (family: string) => boolean;

/** Families in `doc` that `isAvailable` rejects; generic CSS families are never reported */
export function findMissingFonts(doc: SlideDoc, isAvailable: FontChecker): string[] {
  return documentFonts(doc).filter(
    (family) => !GENERIC_FAMILIES.has(family.toLowerCase()) && !isAvailable(family),
  );
}

/**
 * Canvas width comparison: an unknown family falls back to the generic one, so the rendered width
 * stays identical. A resolvable family changes it. `FontFaceSet.check()` cannot be used here — it
 * returns `true` for any system font *name*, installed or not.
 */
function canvasChecker(): FontChecker | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext?.('2d');
  if (!context) return null;
  const probe = 'mmmmmmmmmmlli1WQ@#';
  context.font = '72px monospace';
  const baseline = context.measureText(probe).width;
  return (family) => {
    try {
      context.font = `72px "${family.replace(/"/g, '')}", monospace`;
      return Math.abs(context.measureText(probe).width - baseline) > 0.5;
    } catch {
      // A malformed family name must not be reported as a data-loss issue
      return true;
    }
  };
}

/** Browser entry: families this machine cannot render (empty when canvas is unavailable) */
export function detectMissingFonts(doc: SlideDoc): string[] {
  const checker = canvasChecker();
  if (!checker) return [];
  return findMissingFonts(doc, checker);
}

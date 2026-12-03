import { ptToPx } from '../../../core/drawing/geometry';
import { scaleBodyFonts } from '../model/text';
import type { Paragraph, RunStyle, TextBody, VAlign } from '../model/types';

/**
 * Text layout: turns a TextBody (paragraphs + run-level mixing) into drawable lines and fragments.
 *
 * Konva.Text only supports one uniform style for the whole block and can't express `<a:r>` mixing inside a pptx
 * paragraph, so line breaking is done here with an offline canvas measureText, and each run fragment is drawn
 * by its own positioned Konva.Text node, preserving bold/color/size differences.
 */

export interface LayoutSegment {
  text: string;
  style: RunStyle;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutLine {
  y: number;
  height: number;
  segments: LayoutSegment[];
}

export interface TextLayout {
  lines: LayoutLine[];
  /** Total layout height (px, including paragraph spacing) */
  height: number;
}

export const DEFAULT_SIZE = 18;
/**
 * PowerPoint's default body font is Calibri; Carlito is its metric-compatible substitute, so line
 * breaking here lands on the same widths as PowerPoint whenever either family is available.
 *
 * Exported because the canvas must draw with the exact same stack the layout measured with —
 * a second copy of this string in `nodes.ts` had already drifted apart once.
 */
export const DEFAULT_FONT = 'Calibri, Carlito, Arial, Helvetica, sans-serif';

/** Default padding (px): a missing bodyPr in pptx is roughly 0.1 inch */
const DEFAULT_MARGIN = { left: 9, top: 5, right: 9, bottom: 5 };

let measureCtx: CanvasRenderingContext2D | null = null;
/** jsdom / SSR have no 2d context: remember the failure instead of retrying on every line */
let measureCtxUnavailable = false;

function getMeasureContext(): CanvasRenderingContext2D | null {
  if (measureCtx) return measureCtx;
  if (measureCtxUnavailable) return null;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  measureCtx = canvas.getContext('2d');
  if (!measureCtx) measureCtxUnavailable = true;
  return measureCtx;
}

export function fontString(style: RunStyle = {}): string {
  const weight = style.bold ? 'bold ' : '';
  const slant = style.italic ? 'italic ' : '';
  const size = style.size ?? DEFAULT_SIZE;
  return `${slant}${weight}${size}px ${style.font || DEFAULT_FONT}`;
}

/**
 * `a:spc` in canvas px. The model keeps the DrawingML unit (pt), canvas letter spacing is px @96dpi.
 */
export function letterSpacingPx(style: RunStyle = {}): number {
  return style.spacing ? ptToPx(style.spacing) : 0;
}

function measure(ctx: CanvasRenderingContext2D, text: string, style: RunStyle): number {
  ctx.font = fontString(style);
  // Canvas letter spacing (Konva's, and context.letterSpacing) is applied after *every* character,
  // including the last one — matching that here keeps measured widths and drawn glyphs in sync
  return ctx.measureText(text).width + letterSpacingPx(style) * text.length;
}

/**
 * DrawingML `a:baseline` in pixels: the value is a percentage in 1/1000 of a percent, so 30000 means
 * "raise by 30 % of the run's own font size". Positive raises (superscript), negative lowers.
 */
export function baselineOffset(style: RunStyle): number {
  const baseline = style.baseline ?? 0;
  if (baseline === 0) return 0;
  return -((baseline / 100000) * (style.size ?? DEFAULT_SIZE));
}

/** CJK characters wrap per character, so they get their own range */
const CJK = '\\u2E80-\\u9FFF\\u3000-\\u303F\\u3040-\\u30FF\\u3400-\\u4DBF\\uAC00-\\uD7AF';
const TOKEN_RE = new RegExp(`(\\s+)|([${CJK}])|(?:[^\\s${CJK}]+)`, 'g');

interface Atom {
  text: string;
  runIndex: number;
  /** `break` is a hard line break (`a:br` / `\n` inside a run), not a drawable fragment */
  kind: 'space' | 'char' | 'break';
  style: RunStyle;
  width: number;
}

/**
 * CJK line-start prohibition (kinsoku): these punctuation marks can't start a line, or they'd be orphaned
 * at the head of the next one. When matched, overflow the current line slightly rather than break before the mark.
 */
const NO_LINE_START = /^[，。、；：！？）」』】》〉…、·,.!?;:)\]}]$/;

/** Split one paragraph into lines (fragments per line, with adjacent same-run atoms merged) */
function layoutParagraph(
  paragraph: Paragraph,
  available: number,
  ctx: CanvasRenderingContext2D,
  startY: number,
  /** Paragraph ordinal (1-based), used only by numbered lists */
  ordinal = 1,
  /** Extra line-spacing factor: `a:normAutofit/@lnSpcReduction` (1 = untouched) */
  lineSpacingScale = 1,
): { lines: LayoutLine[]; height: number } {
  const runs = paragraph.runs.length > 0 ? paragraph.runs : [{ text: '' }];
  const atoms: Atom[] = [];
  runs.forEach((run, runIndex) => {
    const style = run.style ?? {};
    // `a:br` arrives as a "\n" inside the run text (import keeps it that way, export writes `a:br` back),
    // so it has to become a hard break instead of being swallowed by the whitespace token below
    const parts = (run.text ?? '').split('\n');
    parts.forEach((part, partIndex) => {
      if (partIndex > 0) atoms.push({ text: '\n', runIndex, kind: 'break', style, width: 0 });
      for (const match of part.matchAll(TOKEN_RE)) {
        const [raw, space] = match;
        atoms.push({
          text: raw,
          runIndex,
          kind: space ? 'space' : 'char',
          style,
          width: 0,
        });
      }
    });
    if ((run.text ?? '') === '') atoms.push({ text: '', runIndex, kind: 'char', style, width: 0 });
  });

  for (const atom of atoms) atom.width = measure(ctx, atom.text, atom.style);

  // Numbered lists take precedence over bullets: the two are mutually exclusive (numbering comes from buAutoNum)
  const bullet = paragraph.numbering ? `${ordinal}. ` : paragraph.bullet ? '• ' : '';
  const bulletWidth = bullet ? measure(ctx, bullet, runs[0]?.style ?? {}) : 0;

  const fallbackSize = runs[0]?.style?.size ?? DEFAULT_SIZE;
  const lineHeightof = (line: Atom[]) => {
    let max = 0;
    for (const atom of line) max = Math.max(max, atom.style.size ?? DEFAULT_SIZE);
    // An empty line (trailing break, or a paragraph with no runs) still occupies one text line
    return (max || fallbackSize) * (paragraph.lineSpacing ?? 1.2) * 1.15 * lineSpacingScale;
  };

  const lines: Atom[][] = [];
  let current: Atom[] = [];
  let currentWidth = 0;

  for (const atom of atoms) {
    // Hard break: close the current line even when it is empty, matching PowerPoint's Shift+Enter
    if (atom.kind === 'break') {
      lines.push(current);
      current = [];
      currentWidth = 0;
      continue;
    }
    const isFirst = current.length === 0;
    if (isFirst && atom.kind === 'space') continue;
    const projected = currentWidth + atom.width;
    if (current.length > 0 && projected > available) {
      // Kinsoku: punctuation doesn't start a line but follows the previous one (don't force-merge a single atom, to avoid a loop)
      if (current.length > 1 && NO_LINE_START.test(atom.text)) {
        current.push(atom);
        currentWidth += atom.width;
        continue;
      }
      // Trailing spaces don't drop to the next line
      while (current.length > 0 && current[current.length - 1].kind === 'space') {
        const dropped = current.pop();
        currentWidth -= dropped?.width ?? 0;
      }
      lines.push(current);
      current = [];
      currentWidth = 0;
      if (atom.kind === 'space') continue;
    }
    current.push(atom);
    currentWidth += atom.width;
  }
  if (current.length > 0 || lines.length === 0) lines.push(current);

  const out: LayoutLine[] = [];
  let y = startY + (paragraph.spaceBefore ?? 0);
  lines.forEach((lineAtoms, lineIndex) => {
    const lineHeight = lineHeightof(lineAtoms);
    const bulletPad = lineIndex === 0 ? bulletWidth : 0;
    const contentWidth = lineAtoms.reduce((sum, atom) => sum + atom.width, 0);
    const totalWidth = contentWidth + bulletPad;
    const padLeft =
      paragraph.align === 'center'
        ? (available - totalWidth) / 2
        : paragraph.align === 'right'
          ? available - totalWidth
          : (paragraph.indent ?? 0);
    let cursor = padLeft + bulletPad;

    const segments: LayoutSegment[] = [];
    let pending: { text: string; runIndex: number; style: RunStyle; start: number } | null = null;
    const flush = (endX: number) => {
      if (!pending) return;
      segments.push({
        text: pending.text,
        style: pending.style,
        x: pending.start,
        // Superscript / subscript: the box moves with the glyphs, so the canvas, thumbnails and the
        // vector PDF all agree without each painter knowing about `a:baseline`
        y: y + baselineOffset(pending.style),
        width: Math.max(0, endX - pending.start),
        height: lineHeight,
      });
      pending = null;
    };
    for (const atom of lineAtoms) {
      if (!pending || pending.runIndex !== atom.runIndex) {
        flush(cursor);
        pending = { text: '', runIndex: atom.runIndex, style: atom.style, start: cursor };
      }
      pending.text += atom.text;
      cursor += atom.width;
    }
    flush(cursor);

    if (lineIndex === 0 && bullet) {
      segments.unshift({
        text: bullet,
        style: runs[0]?.style ?? {},
        x: padLeft,
        y,
        width: bulletWidth,
        height: lineHeight,
      });
    }

    out.push({ y, height: lineHeight, segments });
    y += lineHeight;
  });

  return { lines: out, height: y - startY + (paragraph.spaceAfter ?? 0) };
}

function verticalStart(anchor: VAlign | undefined, free: number): number {
  if (anchor === 'middle') return free / 2;
  if (anchor === 'bottom') return free;
  return 0;
}

/**
 * `a:normAutofit/@fontScale` is a shrink PowerPoint already computed for the shape, but the run
 * sizes in the file are the *unscaled* ones. Baked here so every painter (canvas, thumbnail,
 * vector PDF) draws the size PowerPoint draws, and so `fitTextBody` doesn't shrink twice.
 */
function applyFontScale(body: TextBody): TextBody {
  const scale = body.fontScale;
  if (!scale || scale <= 0 || scale === 1) return body;
  return { ...scaleBodyFonts(body, scale), fontScale: undefined };
}

/** Compute the layout of a whole text block inside its box */
export function layoutTextBody(body: TextBody, box: { width: number; height: number }): TextLayout {
  const ctx = getMeasureContext();
  const scaledBody = applyFontScale(body);
  const margins = scaledBody.margins ?? DEFAULT_MARGIN;
  const lineSpacingScale = Math.max(0.1, 1 - (scaledBody.lineSpacingReduction ?? 0));
  const innerWidth = Math.max(4, box.width - margins.left - margins.right);
  const paragraphs =
    scaledBody.paragraphs.length > 0 ? scaledBody.paragraphs : [{ runs: [{ text: '' }] }];

  if (!ctx) {
    // Without a canvas (SSR / tests) fall back to a monospace estimate so nothing crashes
    let y = margins.top;
    let ordinal = 0;
    const lines: LayoutLine[] = [];
    for (const paragraph of paragraphs) {
      ordinal = paragraph.numbering ? ordinal + 1 : 0;
      const height = (paragraph.runs[0]?.style?.size ?? DEFAULT_SIZE) * 1.2 * lineSpacingScale;
      const prefix = paragraph.numbering ? `${ordinal}. ` : paragraph.bullet ? '• ' : '';
      // Hard breaks still split the paragraph even in this fallback path
      const chunks: { text: string; style?: RunStyle }[][] = [[]];
      paragraph.runs.forEach((run, index) => {
        (run.text ?? '').split('\n').forEach((part, partIndex) => {
          if (partIndex > 0) chunks.push([]);
          const chunk = chunks[chunks.length - 1];
          chunk.push({
            text: index === 0 && chunks.length === 1 ? prefix + part : part,
            style: run.style,
          });
        });
      });
      for (const chunk of chunks) {
        lines.push({
          y,
          height,
          segments: chunk.map((item) => ({
            text: item.text,
            style: item.style ?? {},
            x: margins.left,
            y: y + baselineOffset(item.style ?? {}),
            width: innerWidth,
            height,
          })),
        });
        y += height;
      }
    }
    return { lines, height: y + margins.bottom };
  }

  // The ordinal increments across consecutive numbered paragraphs and resets on a plain one (matching PowerPoint)
  let ordinal = 0;
  const measured = paragraphs.map((paragraph) => {
    ordinal = paragraph.numbering ? ordinal + 1 : 0;
    return layoutParagraph(paragraph, innerWidth, ctx, 0, ordinal || 1, lineSpacingScale);
  });
  const totalTextHeight = measured.reduce((sum, item) => sum + item.height, 0);
  const freeHeight = Math.max(0, box.height - margins.top - margins.bottom - totalTextHeight);
  let cursor = margins.top + verticalStart(scaledBody.anchor, freeHeight);

  const lines: LayoutLine[] = [];
  measured.forEach((item) => {
    const offset = cursor;
    for (const line of item.lines) {
      lines.push({
        y: line.y + offset,
        height: line.height,
        segments: line.segments.map((segment) => ({
          ...segment,
          x: segment.x + margins.left,
          y: segment.y + offset,
        })),
      });
    }
    cursor += item.height;
  });

  return { lines, height: cursor + margins.bottom };
}

/**
 * Fit a text body into its box.
 *
 * Only `normAutofit` / `spAutoFit` may shrink the text. `a:noAutofit` — and a body without any
 * autofit child, which is PowerPoint's default for a plain text box — must be left alone so the
 * text overflows the shape and stays visible, exactly like PowerPoint shows it.
 *
 * Returns the (possibly rescaled) body and the layout for it; `squash` < 1 means even the 20 % font
 * floor could not fit the text, so the caller compresses vertically as a last resort.
 */
export function fitTextBody(
  body: TextBody,
  box: { width: number; height: number },
): { body: TextBody; layout: TextLayout; squash: number } {
  const layout = layoutTextBody(body, box);
  if (body.autoFit !== 'autofit' || box.height <= 0 || layout.height <= box.height) {
    return { body, layout, squash: 1 };
  }

  // Binary search the largest scale that still fits. A single linear step overshot badly: a 20 pt
  // block that PowerPoint shows at 75 % came out at 53 % because the first shrink rewrapped the text
  // into fewer lines and the reduced height was never re-checked. Never grow past PowerPoint's own
  // `a:normAutofit/@fontScale` either — beyond that the deck was authored to be that size.
  const ceiling = body.fontScale && body.fontScale < 1 ? body.fontScale : 1;
  let low = 0.2;
  let high = ceiling;
  let best: { body: TextBody; layout: TextLayout } | null = null;
  for (let attempt = 0; attempt < 7; attempt += 1) {
    const mid = (low + high) / 2;
    const candidate: TextBody = { ...scaleBodyFonts(body, mid), fontScale: undefined };
    const candidateLayout = layoutTextBody(candidate, box);
    if (candidateLayout.height <= box.height) {
      best = { body: candidate, layout: candidateLayout };
      low = mid;
    } else {
      high = mid;
    }
  }
  if (best) return { ...best, squash: 1 };

  // Even the 20 % floor overflows: keep it and let the caller compress vertically
  const smallest: TextBody = { ...scaleBodyFonts(body, 0.2), fontScale: undefined };
  const smallestLayout = layoutTextBody(smallest, box);
  return {
    body: smallest,
    layout: smallestLayout,
    squash: smallestLayout.height > box.height ? box.height / smallestLayout.height : 1,
  };
}

/** Estimate the natural text height (auto-grow / autofit cases) */
export function measureTextBodyHeight(body: TextBody, width: number, minHeight: number): number {
  const lines = layoutTextBody(body, { width, height: 100000 });
  const natural = lines.lines.reduce((sum, line) => sum + line.height, 0);
  const margins = body.margins ?? DEFAULT_MARGIN;
  return Math.max(minHeight, natural + margins.top + margins.bottom);
}

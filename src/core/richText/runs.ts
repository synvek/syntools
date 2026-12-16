/**
 * Shared rich-text inline model for editor-owned text (currently the shape text of the word
 * processor, spreadsheet and slide editors).
 *
 * A text is a flat list of runs; each run carries an optional style patch. `\n` is kept inside the
 * run text so a single range-offset space matches DOM selections, textareas and plain-text fields.
 * Paragraph-level properties (alignment, bullets, line spacing…) stay owned by each editor's own
 * model and are not part of this module.
 */

export interface RichTextStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  /** Font size in CSS px */
  size?: number;
  color?: string;
  font?: string;
  /** Character highlight background (#RRGGBB) */
  highlight?: string;
  /** DrawingML baseline offset (0.1% units, slide editor) */
  baseline?: number;
  /** Letter spacing in px (slide editor) */
  spacing?: number;
  /** Run-level hyperlink (slide editor) */
  hyperlink?: string;
}

export interface RichTextRun extends RichTextStyle {
  text: string;
}

export const RICH_TEXT_STYLE_KEYS = [
  'bold',
  'italic',
  'underline',
  'strike',
  'size',
  'color',
  'font',
  'highlight',
  'baseline',
  'spacing',
  'hyperlink',
] as const satisfies readonly (keyof RichTextStyle)[];

export type RichTextStyleKey = (typeof RICH_TEXT_STYLE_KEYS)[number];

export type RichTextFlag = 'bold' | 'italic' | 'underline' | 'strike';

export const RICH_TEXT_FLAGS: readonly RichTextFlag[] = ['bold', 'italic', 'underline', 'strike'];

/** Style without the text payload (or `null` for a missing style) */
export function styleOfRun(run: RichTextRun): RichTextStyle {
  const { text: _text, ...style } = run;
  void _text;
  return cleanStyle(style);
}

/** Drop keys whose value is undefined so equality/normalization are deterministic */
export function cleanStyle(style: RichTextStyle): RichTextStyle {
  const out: RichTextStyle = {};
  for (const key of RICH_TEXT_STYLE_KEYS) {
    const value = style[key];
    if (value !== undefined) (out as Record<string, unknown>)[key] = value;
  }
  return out;
}

export function mergeRichTextStyle(
  base: RichTextStyle | undefined,
  patch: RichTextStyle | undefined,
): RichTextStyle {
  return cleanStyle({ ...(base ?? {}), ...(patch ?? {}) });
}

function stylesEqual(a: RichTextStyle, b: RichTextStyle): boolean {
  for (const key of RICH_TEXT_STYLE_KEYS) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/** Merge adjacent equal-style runs and remove empty runs; always keeps at least one run */
export function normalizeRichTextRuns(runs: readonly RichTextRun[]): RichTextRun[] {
  const out: RichTextRun[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    const style = styleOfRun(run);
    const last = out[out.length - 1];
    if (last && stylesEqual(styleOfRun(last), style)) {
      last.text += run.text;
    } else {
      out.push({ ...style, text: run.text });
    }
  }
  if (out.length === 0) return [{ text: '' }];
  return out;
}

export function plainTextOfRuns(runs: readonly RichTextRun[]): string {
  return runs.map((run) => run.text).join('');
}

export function runsFromText(text: string, style?: RichTextStyle): RichTextRun[] {
  return normalizeRichTextRuns([{ ...cleanStyle(style ?? {}), text }]);
}

/** Apply a style patch to a half-open UTF-16 range [start, end), splitting runs as needed */
export function applyStyleRange(
  runs: readonly RichTextRun[],
  start: number,
  end: number,
  patch: RichTextStyle,
): RichTextRun[] {
  if (end <= start) return normalizeRichTextRuns(runs);
  const out: RichTextRun[] = [];
  let pos = 0;
  for (const run of runs) {
    const len = run.text.length;
    if (len === 0) continue;
    const runStart = pos;
    const runEnd = pos + len;
    pos = runEnd;
    if (runEnd <= start || runStart >= end) {
      out.push({ ...run });
      continue;
    }
    const localStart = Math.max(0, start - runStart);
    const localEnd = Math.min(len, end - runStart);
    const style = styleOfRun(run);
    if (localStart > 0) out.push({ ...style, text: run.text.slice(0, localStart) });
    out.push({
      ...mergeRichTextStyle(style, patch),
      text: run.text.slice(localStart, localEnd),
    });
    if (localEnd < len) out.push({ ...style, text: run.text.slice(localEnd) });
  }
  return normalizeRichTextRuns(out.length > 0 ? out : runs);
}

/** Apply a patch to the entire text (ribbon / panel controls that format the whole shape) */
export function applyStyleToAllRuns(
  runs: readonly RichTextRun[],
  patch: RichTextStyle,
): RichTextRun[] {
  return applyStyleRange(runs, 0, plainTextOfRuns(runs).length, patch);
}

function charStyles(runs: readonly RichTextRun[]): { char: string; style: RichTextStyle }[] {
  const chars: { char: string; style: RichTextStyle }[] = [];
  for (const run of runs) {
    const style = styleOfRun(run);
    for (let i = 0; i < run.text.length; i += 1) chars.push({ char: run.text[i]!, style });
  }
  return chars;
}

function charsToRuns(chars: readonly { char: string; style: RichTextStyle }[]): RichTextRun[] {
  return normalizeRichTextRuns(chars.map((item) => ({ ...item.style, text: item.char })));
}

/**
 * Replace [start, end) with `text`; inserted characters inherit the style of the character before
 * the insertion point (PowerPoint / Word behaviour), falling back to the next character.
 */
export function spliceRunsText(
  runs: readonly RichTextRun[],
  start: number,
  end: number,
  text: string,
): RichTextRun[] {
  const chars = charStyles(runs);
  const from = Math.max(0, Math.min(start, chars.length));
  const to = Math.max(from, Math.min(end, chars.length));
  const inherited = chars[from - 1]?.style ?? chars[to]?.style ?? chars[from]?.style ?? {};
  const inserted = text.split('').map((char) => ({ char, style: inherited }));
  const next = [...chars.slice(0, from), ...inserted, ...chars.slice(to)];
  if (next.length === 0) return [{ text: '' }];
  return charsToRuns(next);
}

/**
 * Replace [start, end) with `text` using `style` for the inserted characters. Used when a collapsed
 * caret carries a pending typing style: newly typed text gets that style, not its neighbours'.
 */
export function insertStyledText(
  runs: readonly RichTextRun[],
  start: number,
  end: number,
  text: string,
  style: RichTextStyle,
): RichTextRun[] {
  const chars = charStyles(runs);
  const from = Math.max(0, Math.min(start, chars.length));
  const to = Math.max(from, Math.min(end, chars.length));
  const insertedStyle = cleanStyle(style);
  const inserted = text.split('').map((char) => ({ char, style: insertedStyle }));
  const next = [...chars.slice(0, from), ...inserted, ...chars.slice(to)];
  if (next.length === 0) return [{ text: '' }];
  return charsToRuns(next);
}

/**
 * Map new plain text onto an existing runs array while preserving unchanged styles.
 * Common prefix/suffix stay byte-identical; the edited middle inherits the preceding character.
 */
export function replaceRunsText(runs: readonly RichTextRun[], nextText: string): RichTextRun[] {
  const chars = charStyles(runs);
  const oldText = chars.map((item) => item.char).join('');
  let prefix = 0;
  const maxPrefix = Math.min(oldText.length, nextText.length);
  while (prefix < maxPrefix && oldText[prefix] === nextText[prefix]) prefix += 1;
  let suffix = 0;
  const maxSuffix = Math.min(oldText.length - prefix, nextText.length - prefix);
  while (
    suffix < maxSuffix &&
    oldText[oldText.length - 1 - suffix] === nextText[nextText.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const inherited = chars[Math.max(0, prefix - 1)]?.style ?? chars[prefix]?.style ?? {};
  const tailLength = oldText.length - suffix;
  const middle = nextText.slice(prefix, nextText.length - suffix);
  const merged = [
    ...chars.slice(0, prefix),
    ...middle.split('').map((char) => ({ char, style: inherited })),
    ...chars.slice(tailLength),
  ];
  if (merged.length === 0) return [{ text: '' }];
  return charsToRuns(merged);
}

/** Whether every character in [start, end) has each flag set (drives toolbar pressed states) */
export function queryStyleRange(
  runs: readonly RichTextRun[],
  start: number,
  end: number,
): Record<RichTextFlag, boolean> {
  const chars = charStyles(runs);
  const from = Math.max(0, Math.min(start, chars.length));
  const to = Math.max(from, Math.min(end, chars.length));
  const flags: Record<RichTextFlag, boolean> = {
    bold: false,
    italic: false,
    underline: false,
    strike: false,
  };
  if (to <= from) return flags;
  for (const flag of RICH_TEXT_FLAGS) {
    flags[flag] = chars.slice(from, to).every((item) => item.style[flag] === true);
  }
  return flags;
}

/** Flags of the character at `position` (or directly before it), used for collapsed carets */
export function styleFlagsAtOffset(
  runs: readonly RichTextRun[],
  position: number,
): Record<RichTextFlag, boolean> {
  const chars = charStyles(runs);
  if (chars.length === 0) {
    return { bold: false, italic: false, underline: false, strike: false };
  }
  const index = Math.min(
    chars.length - 1,
    Math.max(0, position >= chars.length ? position - 1 : position),
  );
  const style = chars[index]?.style ?? {};
  return {
    bold: style.bold === true,
    italic: style.italic === true,
    underline: style.underline === true,
    strike: style.strike === true,
  };
}

export function richTextStyleToCss(style: RichTextStyle): Record<string, string | number> {
  const css: Record<string, string | number> = {};
  css.fontWeight = style.bold ? 700 : 400;
  css.fontStyle = style.italic ? 'italic' : 'normal';
  const decorations: string[] = [];
  if (style.underline) decorations.push('underline');
  if (style.strike) decorations.push('line-through');
  css.textDecoration = decorations.length > 0 ? decorations.join(' ') : 'none';
  if (style.size !== undefined) css.fontSize = `${style.size}px`;
  if (style.color) css.color = style.color;
  if (style.font) css.fontFamily = style.font;
  if (style.highlight) css.backgroundColor = style.highlight;
  if (style.baseline !== undefined && style.baseline !== 0) {
    css.verticalAlign = style.baseline > 0 ? 'super' : 'sub';
  }
  if (style.spacing !== undefined) css.letterSpacing = `${style.spacing}px`;
  return css;
}

function cssString(style: RichTextStyle): string {
  return Object.entries(richTextStyleToCss(style))
    .map(([key, value]) => {
      const prop = key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
      return `${prop}:${String(value)}`;
    })
    .join(';');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Serialize runs to the contentEditable HTML subset. Every run carries its full effective style
 * (base merged with its own overrides) in `data-rt-style` so edits and formatting round-trip even
 * for editor-specific style keys that CSS alone does not represent (hyperlink, baseline…).
 */
export function runsToHtml(
  runs: readonly RichTextRun[],
  baseStyle?: RichTextStyle,
  scale = 1,
): string {
  return runs
    .filter((run) => run.text.length > 0)
    .map((run) => {
      const style = mergeRichTextStyle(baseStyle, styleOfRun(run));
      const visual =
        scale !== 1
          ? {
              ...style,
              ...(style.size !== undefined ? { size: style.size * scale } : {}),
              ...(style.spacing !== undefined ? { spacing: style.spacing * scale } : {}),
            }
          : style;
      return `<span data-rt-style="${escapeHtml(JSON.stringify(style))}" style="${escapeHtml(
        cssString(visual),
      )}">${escapeHtml(run.text)}</span>`;
    })
    .join('');
}

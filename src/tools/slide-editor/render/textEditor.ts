import type { Paragraph, RunStyle, TextBody, TextRun } from '../model/types';
import { pxToPt, ptToPx } from '../../../core/drawing/geometry';
import {
  parseRunsFromElement,
  renderRunsToElement,
  setSelectionOffsets,
} from '../../../core/richText/dom';
import {
  cleanStyle,
  normalizeRichTextRuns,
  plainTextOfRuns,
  styleOfRun,
  type RichTextRun,
  type RichTextStyle,
} from '../../../core/richText/runs';
import { isRibbonNode, openInlineRichTextSession } from '../../../core/richText/inlineSession';
import { DEFAULT_FONT, DEFAULT_SIZE } from './textLayout';

/**
 * Inline text editing: Konva has no DOM input, so a contentEditable overlay is positioned above the
 * canvas and aligned to the text box using page coordinates and the view scale.
 *
 * The editable surface renders the same run-level model as the canvas using the shared rich-text
 * DOM helpers: every run is a styled span, the floating toolbar (B/I/U/S, font size, colour) acts on
 * the current selection, and committing maps the DOM runs back onto the TextBody while preserving
 * paragraph-level properties (alignment, spacing, bullets, indentation…) and body-level properties
 * (`fontScale`, margins, vertical text…).
 */

/** Text box editable in place: text elements and "shapes with text" both satisfy this minimal contract */
export interface EditableTextBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  body: TextBody;
}

export interface TextEditorHandle {
  destroy: () => void;
  focus: () => void;
}

/** Toolbar labels, injected by the caller for i18n */
export interface TextEditorLabels {
  bold: string;
  italic: string;
  underline: string;
  strike: string;
  fontSize?: string;
  color?: string;
}

export interface TextEditorHost {
  /** Relatively positioned container (same size and level as the canvas) */
  host: HTMLDivElement;
  transform: { scale: number; x: number; y: number };
  onCommit: (id: string, body: TextBody) => void;
  labels?: TextEditorLabels;
  /**
   * Called when the overlay is destroyed (Esc cancel, blur without changes, etc. never reach onCommit).
   * The host uses it to restore the static text it hid during editing, so the text doesn't vanish for good.
   */
  onClose?: () => void;
}

const BAR_HEIGHT = 28;
const DEFAULT_TEXT_COLOR = '#000000';
const FONT_SIZES = [10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 44, 48, 54, 60, 72] as const;

type StyleFlag = 'bold' | 'italic' | 'underline' | 'strike';

const FLAGS: { flag: StyleFlag; glyph: string; css: Partial<CSSStyleDeclaration> }[] = [
  { flag: 'bold', glyph: 'B', css: { fontWeight: '700' } },
  { flag: 'italic', glyph: 'I', css: { fontStyle: 'italic' } },
  { flag: 'underline', glyph: 'U', css: { textDecoration: 'underline' } },
  { flag: 'strike', glyph: 'S', css: { textDecoration: 'line-through' } },
];

function cloneBody(body: TextBody): TextBody {
  return JSON.parse(JSON.stringify(body)) as TextBody;
}

function propsOf(paragraph: Paragraph | undefined): Omit<Paragraph, 'runs'> {
  if (!paragraph) return {};
  const { runs: _runs, ...rest } = paragraph;
  void _runs;
  return rest;
}

/** RunStyle → shared RichTextStyle (letter spacing is pt in the slide model, px in the DOM layer) */
function styleToRich(style: RunStyle | undefined): RichTextStyle {
  if (!style) return {};
  const out: RichTextStyle = { ...style };
  if (style.spacing !== undefined) out.spacing = ptToPx(style.spacing);
  return out;
}

/** Shared RichTextStyle → slide RunStyle (spacing converts back to pt; DOM default keys are stripped) */
function styleToRun(style: RichTextStyle): RunStyle {
  const cleaned = cleanStyle(style);
  const out: RunStyle = { ...cleaned };
  if (cleaned.spacing !== undefined) out.spacing = pxToPt(cleaned.spacing);
  if (out.color === DEFAULT_TEXT_COLOR) delete out.color;
  if (out.font === DEFAULT_FONT) delete out.font;
  if (out.bold === false) delete out.bold;
  if (out.italic === false) delete out.italic;
  if (out.underline === false) delete out.underline;
  if (out.strike === false) delete out.strike;
  return out;
}

/** TextBody → flat rich runs (`\n` between paragraphs), used to render the editable DOM */
export function bodyToRichRuns(body: TextBody, base: RichTextStyle = {}): RichTextRun[] {
  const runs: RichTextRun[] = [];
  body.paragraphs.forEach((paragraph, index) => {
    if (index > 0) runs.push({ ...base, text: '\n' });
    for (const run of paragraph.runs) {
      runs.push({ ...base, ...styleToRich(run.style), text: run.text });
    }
  });
  return normalizeRichTextRuns(runs);
}

/**
 * Flat rich runs (the DOM result) → TextBody. Paragraph boundaries follow the `\n` characters and
 * keep each source paragraph's properties; extra lines inherit the last paragraph's properties,
 * matching the previous plain-text editor's replacement contract.
 */
export function richRunsToBody(
  runs: readonly RichTextRun[],
  source: TextBody,
  defaults: { color?: string; font?: string } = {},
): TextBody {
  const lines: RichTextRun[][] = [[]];
  for (const run of runs) {
    const style = styleToRun(run);
    const parts = run.text.split('\n');
    parts.forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part) lines[lines.length - 1]!.push({ ...style, text: part });
    });
  }
  const oldCount = source.paragraphs.length;
  const paragraphs: Paragraph[] = lines.map((lineRuns, index) => {
    const sourceIndex =
      lines.length === oldCount ? index : Math.min(index, Math.max(0, oldCount - 1));
    const sourceParagraph = source.paragraphs[sourceIndex];
    const runsOut: TextRun[] =
      lineRuns.length > 0
        ? lineRuns.map((run) => {
            const style = styleOfRun(run);
            if (defaults.color && style.color === defaults.color) delete style.color;
            if (defaults.font && style.font === defaults.font) delete style.font;
            return Object.keys(style).length > 0 ? { text: run.text, style } : { text: run.text };
          })
        : [{ text: '' }];
    return { ...propsOf(sourceParagraph), runs: runsOut };
  });
  return { ...source, paragraphs };
}

function hexForInput(color: string | undefined): string {
  if (!color) return DEFAULT_TEXT_COLOR;
  const value = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(value)) return value;
  if (/^#[0-9a-fA-F]{3}$/.test(value)) {
    return `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`;
  }
  return DEFAULT_TEXT_COLOR;
}

export function openTextEditor(
  element: EditableTextBox,
  { host, transform, onCommit, labels, onClose }: TextEditorHost,
): TextEditorHandle {
  const sourceBody = cloneBody(element.body);
  const margins = element.body.margins ?? { left: 9, top: 5, right: 9, bottom: 5 };
  const bodyScale = element.body.fontScale ?? 1;
  const scale = bodyScale * transform.scale;
  const align = element.body.paragraphs[0]?.align ?? 'left';
  const base: RichTextStyle = { color: DEFAULT_TEXT_COLOR, font: DEFAULT_FONT };
  const runs = bodyToRichRuns(sourceBody, base);
  let dirty = false;

  const area = document.createElement('div');
  area.setAttribute('contenteditable', 'true');
  area.setAttribute('role', 'textbox');
  area.setAttribute('aria-multiline', 'true');
  area.setAttribute('aria-label', 'edit text');
  area.setAttribute('spellcheck', 'false');
  area.setAttribute('suppresscontenteditablewarning', 'true');
  Object.assign(area.style, {
    position: 'absolute',
    boxSizing: 'border-box',
    left: `${transform.x + element.x * transform.scale}px`,
    top: `${transform.y + element.y * transform.scale}px`,
    width: `${element.width * transform.scale}px`,
    height: `${element.height * transform.scale}px`,
    margin: '0',
    padding: `${margins.top * transform.scale}px ${margins.right * transform.scale}px ${margins.bottom * transform.scale}px ${margins.left * transform.scale}px`,
    border: '2px solid #2563EB',
    borderRadius: '2px',
    outline: 'none',
    resize: 'none',
    overflow: 'hidden',
    // Background must be transparent: this is a DOM layer above the canvas, and a fill would also cover
    // the elements layered above it, making the edited element look like it jumped to the top (and back after editing).
    // The element's fill/border is drawn by the canvas; the overlay renders the text alone (the caller hides the static text).
    background: 'transparent',
    color: base.color ?? DEFAULT_TEXT_COLOR,
    fontFamily: base.font ?? DEFAULT_FONT,
    fontSize: `${DEFAULT_SIZE * scale}px`,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    lineHeight: '1.35',
    textAlign: align === 'center' ? 'center' : align === 'right' ? 'right' : 'left',
    zIndex: '20',
  } satisfies Partial<CSSStyleDeclaration>);

  renderRunsToElement(area, runs, base, scale);

  let cancelled = false;
  let disposed = false;

  /* ------------------------- Selection-level style toolbar ------------------------- */

  const bar = document.createElement('div');
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'text format');
  const left = transform.x + element.x * transform.scale;
  const topAbove = transform.y + element.y * transform.scale - BAR_HEIGHT - 8;
  Object.assign(bar.style, {
    position: 'absolute',
    left: `${left}px`,
    // When there is no room above, attach below the text box so the canvas top doesn't clip it
    top: `${topAbove >= 0 ? topAbove : transform.y + element.y * transform.scale + element.height * transform.scale + 4}px`,
    display: 'flex',
    alignItems: 'center',
    gap: '2px',
    padding: '2px',
    border: '1px solid #CBD5E1',
    borderRadius: '6px',
    background: '#FFFFFF',
    boxShadow: '0 2px 8px rgba(15,23,42,0.18)',
    zIndex: '21',
  } satisfies Partial<CSSStyleDeclaration>);

  const buttons = new Map<StyleFlag, HTMLButtonElement>();
  for (const item of FLAGS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = item.glyph;
    button.setAttribute('aria-label', labels?.[item.flag] ?? item.flag);
    button.setAttribute('aria-pressed', 'false');
    const label = labels?.[item.flag];
    if (label) button.title = label;
    Object.assign(button.style, {
      width: '24px',
      height: '22px',
      border: 'none',
      borderRadius: '4px',
      background: 'transparent',
      color: '#334155',
      cursor: 'pointer',
      fontSize: '12px',
      lineHeight: '1',
      ...item.css,
    } satisfies Partial<CSSStyleDeclaration>);
    // Key: prevent default to keep the contentEditable selection, otherwise clicking a button blurs and commits first
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => toggleStyle(item.flag));
    buttons.set(item.flag, button);
    bar.appendChild(button);
  }

  const sizeSelect = document.createElement('select');
  sizeSelect.setAttribute('aria-label', labels?.fontSize ?? 'font size');
  if (labels?.fontSize) sizeSelect.title = labels.fontSize;
  Object.assign(sizeSelect.style, {
    height: '22px',
    borderRadius: '4px',
    border: '1px solid #CBD5E1',
    background: '#FFFFFF',
    color: '#334155',
    fontSize: '11px',
    padding: '0 2px',
  } satisfies Partial<CSSStyleDeclaration>);
  for (const size of FONT_SIZES) {
    const option = document.createElement('option');
    option.value = String(size);
    option.textContent = String(size);
    sizeSelect.appendChild(option);
  }
  sizeSelect.addEventListener('change', () => {
    const next = Number(sizeSelect.value);
    if (!Number.isFinite(next) || next <= 0) return;
    applyToSelection({ size: next }, true);
  });
  bar.appendChild(sizeSelect);

  const colorInput = document.createElement('input');
  colorInput.type = 'color';
  colorInput.value = DEFAULT_TEXT_COLOR;
  colorInput.setAttribute('aria-label', labels?.color ?? 'color');
  if (labels?.color) colorInput.title = labels.color;
  Object.assign(colorInput.style, {
    width: '24px',
    height: '22px',
    border: '1px solid #CBD5E1',
    borderRadius: '4px',
    background: 'transparent',
    padding: '0',
    cursor: 'pointer',
  } satisfies Partial<CSSStyleDeclaration>);
  colorInput.addEventListener('change', () => {
    applyToSelection({ color: colorInput.value }, true);
  });
  bar.appendChild(colorInput);

  bar.addEventListener('mousedown', () => {
    session.captureSelection();
  });

  // The active session keeps ribbon controls and the floating toolbar in sync and handles pending
  // typing styles for a collapsed caret.
  const session = openInlineRichTextSession({
    root: area,
    getBase: () => base,
    getScale: () => scale,
    onApply: () => {
      dirty = true;
    },
    onStateChange: () => {
      refreshStates();
    },
  });

  function setDynamicSize(value: number): void {
    for (const option of Array.from(sizeSelect.querySelectorAll('option[data-dynamic]'))) {
      option.remove();
    }
    const text = String(value);
    sizeSelect.value = text;
    if (sizeSelect.value !== text) {
      const option = document.createElement('option');
      option.value = text;
      option.textContent = text;
      option.dataset.dynamic = '1';
      sizeSelect.appendChild(option);
      sizeSelect.value = text;
    }
  }

  function refreshStates(): void {
    if (disposed) return;
    const flags = session.queryFlags();
    for (const [flag, button] of buttons) {
      const pressed = flags[flag];
      button.style.background = pressed ? '#DBEAFE' : 'transparent';
      button.style.color = pressed ? '#1D4ED8' : '#334155';
      button.setAttribute('aria-pressed', String(pressed));
    }
    const runStyle = session.queryStyle();
    const size = runStyle.size ?? DEFAULT_SIZE;
    setDynamicSize(Math.round(size * 10) / 10);
    colorInput.value = hexForInput(runStyle.color ?? base.color);
  }

  function applyToSelection(patch: RichTextStyle, preferSaved = false): void {
    if (preferSaved) session.captureSelection();
    session.applyStyle(patch);
    refreshStates();
  }

  function toggleStyle(flag: StyleFlag): void {
    session.toggleFlag(flag);
  }

  /* ------------------------------ Lifecycle ------------------------------ */

  const commit = () => {
    if (cancelled || disposed) return;
    if (!dirty) return;
    const nextRuns = normalizeRichTextRuns(parseRunsFromElement(area, base));
    const nextBody = richRunsToBody(nextRuns, sourceBody, base);
    onCommit(element.id, nextBody);
  };

  const onSelectionChange = () => {
    if (!disposed && document.activeElement === area) refreshStates();
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    document.removeEventListener('selectionchange', onSelectionChange);
    document.removeEventListener('pointerdown', onOutsidePointerDown, true);
    session.dispose();
    area.remove();
    bar.remove();
    onClose?.();
  };

  const onOutsidePointerDown = (event: PointerEvent) => {
    const target = event.target as Node | null;
    if (!target) return;
    if (area.contains(target) || bar.contains(target)) return;
    if (isRibbonNode(target)) return;
    commit();
    dispose();
  };

  area.addEventListener('keyup', refreshStates);
  area.addEventListener('mouseup', refreshStates);
  area.addEventListener('blur', (event) => {
    const next = event.relatedTarget as Node | null;
    if (next && (bar.contains(next) || next === area)) return;
    // Focus moved to a ribbon control: keep editing so the command formats the selection
    if (isRibbonNode(next)) return;
    commit();
    dispose();
  });
  area.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelled = true;
      dispose();
      return;
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      area.blur();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey) {
      const key = event.key.toLowerCase();
      const flag =
        key === 'b'
          ? 'bold'
          : key === 'i'
            ? 'italic'
            : key === 'u'
              ? 'underline'
              : key === 's'
                ? 'strike'
                : null;
      if (flag) {
        event.preventDefault();
        event.stopPropagation();
        session.toggleFlag(flag);
      }
    }
  });
  document.addEventListener('selectionchange', onSelectionChange);
  document.addEventListener('pointerdown', onOutsidePointerDown, true);

  host.appendChild(bar);
  host.appendChild(area);
  requestAnimationFrame(() => {
    area.focus();
    // Select all by default, so styles or a full replacement apply right away
    const end = plainTextOfRuns(parseRunsFromElement(area, base)).length;
    setSelectionOffsets(area, 0, end);
    refreshStates();
  });

  return {
    destroy: () => {
      cancelled = true;
      dispose();
    },
    focus: () => area.focus(),
  };
}

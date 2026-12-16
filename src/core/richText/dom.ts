import {
  applyStyleRange,
  mergeRichTextStyle,
  normalizeRichTextRuns,
  plainTextOfRuns,
  queryStyleRange,
  richTextStyleToCss,
  runsToHtml,
  spliceRunsText,
  styleFlagsAtOffset,
  styleOfRun,
  type RichTextFlag,
  type RichTextRun,
  type RichTextStyle,
} from './runs';

/**
 * DOM helpers for the shared contentEditable rich-text surface.
 *
 * The DOM is the editing source of truth: browser typing/backspace runs natively, formatting
 * buttons read the current selection, patch the run list with the pure helpers in `runs.ts`,
 * re-render the same HTML subset and restore the selection offsets. Every styled run carries its
 * complete effective style in `data-rt-style`, so style keys that CSS cannot express survive.
 */

const BLOCK_TAGS = new Set([
  'DIV',
  'P',
  'LI',
  'UL',
  'OL',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'BLOCKQUOTE',
  'PRE',
]);

function parseStyleAttr(raw: string | null): RichTextStyle | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const out: RichTextStyle = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value !== undefined && value !== null) {
        (out as Record<string, unknown>)[key] = value;
      }
    }
    return out;
  } catch {
    return null;
  }
}

function inlineStyleOverrides(element: HTMLElement): RichTextStyle {
  const overrides: RichTextStyle = {};
  const style = element.style;
  const weight = style.fontWeight;
  if (weight === 'bold' || weight === 'bolder' || Number(weight) >= 600) overrides.bold = true;
  else if (weight === 'normal' || (weight && Number(weight) < 600)) overrides.bold = false;
  if (style.fontStyle === 'italic' || style.fontStyle === 'oblique') overrides.italic = true;
  else if (style.fontStyle === 'normal') overrides.italic = false;
  const decoration = style.textDecorationLine || style.textDecoration;
  if (decoration) {
    overrides.underline = decoration.includes('underline');
    overrides.strike = decoration.includes('line-through');
  }
  if (style.fontSize) {
    const px = Number.parseFloat(style.fontSize);
    if (Number.isFinite(px)) overrides.size = px;
  }
  if (style.color) overrides.color = style.color;
  if (style.fontFamily) overrides.font = style.fontFamily;
  if (style.backgroundColor) overrides.highlight = style.backgroundColor;
  return overrides;
}

function elementStyle(element: HTMLElement, base: RichTextStyle): RichTextStyle {
  const raw = parseStyleAttr(element.getAttribute('data-rt-style'));
  if (raw) return mergeRichTextStyle(base, raw);
  const tag = element.tagName.toUpperCase();
  const overrides: RichTextStyle = {};
  if (tag === 'B' || tag === 'STRONG') overrides.bold = true;
  if (tag === 'I' || tag === 'EM') overrides.italic = true;
  if (tag === 'U') overrides.underline = true;
  if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') overrides.strike = true;
  Object.assign(overrides, inlineStyleOverrides(element));
  return mergeRichTextStyle(base, overrides);
}

function normalizeText(text: string): string {
  return text.replace(/\u00a0/g, ' ');
}

/** Parse the contentEditable DOM into effective rich-text runs */
export function parseRunsFromElement(root: HTMLElement, base: RichTextStyle = {}): RichTextRun[] {
  const runs: RichTextRun[] = [];
  const push = (text: string, style: RichTextStyle) => {
    if (text) runs.push({ ...style, text });
  };
  const endsWithNewline = () => {
    const last = runs[runs.length - 1];
    return !last || last.text.endsWith('\n');
  };
  const walkChildren = (parent: Node, style: RichTextStyle) => {
    const children = Array.from(parent.childNodes);
    let previousBlock = false;
    children.forEach((child, index) => {
      const element = child.nodeType === 1 ? (child as HTMLElement) : null;
      const tag = element?.tagName.toUpperCase() ?? '';
      if (tag === 'BR') {
        push('\n', style);
        previousBlock = false;
        return;
      }
      const isBlock = Boolean(element && BLOCK_TAGS.has(tag));
      if (index > 0 && (isBlock || previousBlock) && !endsWithNewline()) {
        push('\n', style);
      }
      if (child.nodeType === 3) {
        push(normalizeText(child.nodeValue ?? ''), style);
      } else if (child.nodeType === 1 && element) {
        walkChildren(child, elementStyle(element, style));
      }
      previousBlock = isBlock;
    });
  };
  walkChildren(root, mergeRichTextStyle(base, {}));
  return normalizeRichTextRuns(runs);
}

interface NodeOffset {
  start: number;
  end: number;
}

function buildNodeOffsets(root: HTMLElement): Map<Node, NodeOffset> {
  const map = new Map<Node, NodeOffset>();
  let position = 0;
  const visit = (node: Node): NodeOffset => {
    if (node.nodeType === 3) {
      const length = node.nodeValue?.length ?? 0;
      const entry = { start: position, end: position + length };
      map.set(node, entry);
      position += length;
      return entry;
    }
    if (node.nodeType === 1 && (node as Element).tagName.toUpperCase() === 'BR') {
      const entry = { start: position, end: position + 1 };
      map.set(node, entry);
      position += 1;
      return entry;
    }
    const start = position;
    const children = Array.from(node.childNodes);
    for (const child of children) visit(child);
    const entry = { start, end: position };
    map.set(node, entry);
    return entry;
  };
  visit(root);
  return map;
}

function boundaryOffset(map: Map<Node, NodeOffset>, container: Node, offset: number): number {
  const entry = map.get(container);
  if (container.nodeType === 3) {
    const base = entry?.start ?? 0;
    const length = container.nodeValue?.length ?? 0;
    return base + Math.min(Math.max(offset, 0), length);
  }
  if (!entry) return 0;
  const children = Array.from(container.childNodes);
  if (offset <= 0) return entry.start;
  if (offset >= children.length) return entry.end;
  const child = children[offset];
  if (!child) return entry.end;
  if (child.nodeType === 3) return map.get(child)?.start ?? entry.start;
  if (child.nodeType === 1 && (child as Element).tagName.toUpperCase() === 'BR') {
    return map.get(child)?.start ?? entry.start;
  }
  // Entering an element child at its start
  const nested = map.get(child);
  if (nested) return nested.start;
  // Element children are mapped too (visit records them), so this is only a guard
  return entry.start;
}

export interface SelectionOffsets {
  start: number;
  end: number;
}

/** Selection offsets relative to the root's plain text, or null when outside the root */
export function getSelectionOffsets(root: HTMLElement): SelectionOffsets | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const map = buildNodeOffsets(root);
  const start = boundaryOffset(map, range.startContainer, range.startOffset);
  const end = boundaryOffset(map, range.endContainer, range.endOffset);
  return start <= end ? { start, end } : { start: end, end: start };
}

function pointAtOffset(
  root: HTMLElement,
  map: Map<Node, NodeOffset>,
  offset: number,
): { node: Node; offset: number } {
  const total = map.get(root)?.end ?? 0;
  const clamped = Math.min(Math.max(offset, 0), total);
  const state: { lastText: Text | null } = { lastText: null };
  const walk = (node: Node): { node: Node; offset: number } | null => {
    if (node.nodeType === 3) {
      const text = node as Text;
      const entry = map.get(node);
      if (!entry) return null;
      state.lastText = text;
      if (clamped <= entry.end) {
        return { node: text, offset: Math.max(0, clamped - entry.start) };
      }
      return null;
    }
    if (node.nodeType === 1 && (node as Element).tagName.toUpperCase() === 'BR') {
      const entry = map.get(node);
      if (entry && clamped <= entry.start) {
        return {
          node: node.parentNode ?? root,
          offset: Array.from(node.parentNode?.childNodes ?? []).indexOf(node as ChildNode),
        };
      }
      return null;
    }
    for (const child of Array.from(node.childNodes)) {
      const found = walk(child);
      if (found) return found;
    }
    return null;
  };
  const found = walk(root);
  if (found) return found;
  if (state.lastText) return { node: state.lastText, offset: state.lastText.length };
  return { node: root, offset: root.childNodes.length };
}

/** Put the DOM selection at the two character offsets (collapsed when equal) */
export function setSelectionOffsets(root: HTMLElement, start: number, end: number): void {
  const selection = window.getSelection();
  if (!selection) return;
  const map = buildNodeOffsets(root);
  const startPoint = pointAtOffset(root, map, start);
  const endPoint = end === start ? startPoint : pointAtOffset(root, map, end);
  const range = document.createRange();
  try {
    range.setStart(startPoint.node, startPoint.offset);
    range.setEnd(endPoint.node, endPoint.offset);
  } catch {
    range.selectNodeContents(root);
    range.collapse(false);
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Render runs into the contentEditable root using the shared HTML subset */
export function renderRunsToElement(
  root: HTMLElement,
  runs: readonly RichTextRun[],
  base: RichTextStyle = {},
  scale = 1,
): void {
  root.innerHTML = runsToHtml(runs, base, scale);
}

/** Apply a style patch to a captured range (used after a toolbar input took focus) */
export function applyStyleToDomRange(
  root: HTMLElement,
  base: RichTextStyle,
  offsets: SelectionOffsets,
  patch: RichTextStyle,
  scale = 1,
): void {
  if (offsets.end <= offsets.start) return;
  const runs = parseRunsFromElement(root, base);
  const next = applyStyleRange(runs, offsets.start, offsets.end, patch);
  renderRunsToElement(root, next, base, scale);
  setSelectionOffsets(root, offsets.start, offsets.end);
}

/** Apply a style patch to the current DOM selection; returns false when nothing is selected */
export function applyStyleToDomSelection(
  root: HTMLElement,
  base: RichTextStyle,
  patch: RichTextStyle,
  scale = 1,
): boolean {
  const offsets = getSelectionOffsets(root);
  if (!offsets || offsets.end <= offsets.start) return false;
  applyStyleToDomRange(root, base, offsets, patch, scale);
  return true;
}

/** Replace the current selection with `text`, inheriting the adjacent run style */
export function insertTextAtDomSelection(
  root: HTMLElement,
  base: RichTextStyle,
  text: string,
): void {
  const offsets = getSelectionOffsets(root) ?? {
    start: plainTextOfRuns(parseRunsFromElement(root, base)).length,
    end: 0,
  };
  const end = offsets.end >= offsets.start ? offsets.end : offsets.start;
  const runs = parseRunsFromElement(root, base);
  const next = spliceRunsText(runs, offsets.start, end, text);
  renderRunsToElement(root, next, base);
  setSelectionOffsets(root, offsets.start + text.length, offsets.start + text.length);
}

/** Active pressed-state flags for the current selection (or the caret's character) */
export function queryDomSelectionFlags(
  root: HTMLElement,
  base: RichTextStyle,
): Record<RichTextFlag, boolean> {
  const runs = parseRunsFromElement(root, base);
  const offsets = getSelectionOffsets(root);
  if (!offsets) return { bold: false, italic: false, underline: false, strike: false };
  if (offsets.end > offsets.start) return queryStyleRange(runs, offsets.start, offsets.end);
  return styleFlagsAtOffset(runs, offsets.start);
}

/** Base CSS for the editable root: run CSS plus pre-wrap so literal newlines render as breaks */
export function editableRootStyle(base: RichTextStyle): Record<string, string | number> {
  return {
    ...richTextStyleToCss(base),
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  };
}

export function plainTextOfElement(root: HTMLElement, base: RichTextStyle = {}): string {
  return plainTextOfRuns(parseRunsFromElement(root, base));
}

export function styleOfRunAt(runs: readonly RichTextRun[], offset: number): RichTextStyle {
  let position = 0;
  for (const run of runs) {
    const end = position + run.text.length;
    if (offset >= position && offset < end) return styleOfRun(run);
    position = end;
  }
  const last = runs[runs.length - 1];
  return last ? styleOfRun(last) : {};
}

import {
  applyStyleToDomRange,
  getSelectionOffsets,
  parseRunsFromElement,
  renderRunsToElement,
  setSelectionOffsets,
  styleOfRunAt,
  type SelectionOffsets,
} from './dom';
import {
  applyStyleRange,
  insertStyledText,
  mergeRichTextStyle,
  plainTextOfRuns,
  queryStyleRange,
  type RichTextFlag,
  type RichTextRun,
  type RichTextStyle,
} from './runs';

/**
 * Active inline rich-text session shared by the shape text editors.
 *
 * While a shape's text is edited in place, the DOM selection is the formatting target. Ribbon
 * commands and the floating toolbars consult the active session before patching the model as a
 * whole: selected ranges are formatted in place, a collapsed caret records a pending typing style
 * for newly inserted text, and state changes are broadcast so both toolbars stay in sync.
 */

export interface InlineRichTextSessionHost {
  root: HTMLElement;
  getBase: () => RichTextStyle;
  getScale: () => number;
  /** Called when text or run styles actually changed (typed input or selection formatting) */
  onApply?: () => void;
  /** Called on any session state change (selection, pending typing style, formatting) */
  onStateChange?: () => void;
}

export interface InlineRichTextSession {
  readonly root: HTMLElement;
  /** Remember the current selection so controls that take focus (inputs/selects) can apply to it */
  captureSelection: () => void;
  queryFlags: () => Record<RichTextFlag, boolean>;
  queryStyle: () => RichTextStyle;
  applyStyle: (patch: RichTextStyle) => boolean;
  toggleFlag: (flag: RichTextFlag) => boolean;
  dispose: () => void;
}

let activeSession: InlineRichTextSession | null = null;
let sessionVersion = 0;
const listeners = new Set<() => void>();

export function getInlineRichTextSession(): InlineRichTextSession | null {
  return activeSession;
}

export function subscribeInlineSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getInlineSessionVersion(): number {
  return sessionVersion;
}

function emitGlobalSessionChange(): void {
  sessionVersion += 1;
  for (const listener of Array.from(listeners)) listener();
}

/** True when a focus/pointer target lives inside a ribbon (controls there must not end editing) */
export function isRibbonNode(target: Node | null | undefined): boolean {
  if (!target) return false;
  const element =
    target.nodeType === 1 ? (target as Element) : (target.parentElement as Element | null);
  return Boolean(element?.closest('[data-ribbon-root="true"]'));
}

function styleFlags(style: RichTextStyle): Record<RichTextFlag, boolean> {
  return {
    bold: style.bold === true,
    italic: style.italic === true,
    underline: style.underline === true,
    strike: style.strike === true,
  };
}

export function openInlineRichTextSession(host: InlineRichTextSessionHost): InlineRichTextSession {
  const { root, getBase, getScale, onApply, onStateChange } = host;
  let saved: SelectionOffsets | null = null;
  /** Formatting chosen with a collapsed caret, applied to the next typed characters only */
  let pendingStyle: RichTextStyle | null = null;
  let pendingOffset: number | null = null;
  let composing = false;
  let compositionStart: number | null = null;

  const notify = () => {
    sessionVersion += 1;
    onStateChange?.();
    for (const listener of Array.from(listeners)) listener();
  };

  const clearPending = () => {
    if (pendingStyle === null && pendingOffset === null) return;
    pendingStyle = null;
    pendingOffset = null;
  };

  const captureSelection = () => {
    const offsets = getSelectionOffsets(root);
    if (offsets) saved = offsets;
  };

  /** Prefer a live non-empty selection, then the last non-empty one, then the collapsed caret */
  const resolveOffsets = (): SelectionOffsets | null => {
    const live = getSelectionOffsets(root);
    if (live && live.end > live.start) return live;
    if (saved && saved.end > saved.start) return saved;
    return live ?? saved;
  };

  const effectiveOffsets = (): SelectionOffsets | null => getSelectionOffsets(root) ?? saved;

  const styleAt = (runs: readonly RichTextRun[], offset: number): RichTextStyle => {
    if (pendingStyle) return pendingStyle;
    const base = getBase();
    if (runs.every((run) => run.text.length === 0)) return mergeRichTextStyle(base, {});
    return mergeRichTextStyle(base, styleOfRunAt(runs, offset));
  };

  const queryStyle = (): RichTextStyle => {
    const offsets = effectiveOffsets();
    if (!offsets) return mergeRichTextStyle(getBase(), pendingStyle ?? {});
    const base = getBase();
    const runs = parseRunsFromElement(root, base);
    if (offsets.end > offsets.start) {
      return mergeRichTextStyle(base, styleOfRunAt(runs, Math.max(0, offsets.end - 1)));
    }
    return styleAt(runs, offsets.start);
  };

  const queryFlags = (): Record<RichTextFlag, boolean> => {
    const offsets = effectiveOffsets();
    if (!offsets) return styleFlags(mergeRichTextStyle(getBase(), pendingStyle ?? {}));
    const base = getBase();
    const runs = parseRunsFromElement(root, base);
    if (offsets.end > offsets.start) {
      return queryStyleRange(runs, offsets.start, offsets.end);
    }
    return styleFlags(styleAt(runs, offsets.start));
  };

  const applyStyle = (patch: RichTextStyle): boolean => {
    const offsets = resolveOffsets();
    if (!offsets) return false;
    const base = getBase();
    if (offsets.end > offsets.start) {
      applyStyleToDomRange(root, base, offsets, patch, getScale());
      clearPending();
      root.focus();
      setSelectionOffsets(root, offsets.start, offsets.end);
      saved = offsets;
      onApply?.();
      notify();
      return true;
    }
    // Collapsed caret: keep existing text untouched and style only what gets typed next
    const runs = parseRunsFromElement(root, base);
    pendingStyle = mergeRichTextStyle(styleAt(runs, offsets.start), patch);
    pendingOffset = offsets.start;
    saved = offsets;
    root.focus();
    setSelectionOffsets(root, offsets.start, offsets.start);
    notify();
    return true;
  };

  const toggleFlag = (flag: RichTextFlag): boolean => {
    const flags = queryFlags();
    return applyStyle({ [flag]: !flags[flag] });
  };

  const onSelectionChange = () => {
    if (document.activeElement !== root) return;
    const offsets = getSelectionOffsets(root);
    if (!offsets) return;
    saved = offsets;
    if (composing) return;
    if (offsets.end > offsets.start) {
      clearPending();
    } else if (pendingStyle && pendingOffset !== null && offsets.start !== pendingOffset) {
      clearPending();
    }
    notify();
  };

  const onBeforeInput = (event: Event) => {
    const input = event as InputEvent;
    if (!pendingStyle || composing) return;
    if (input.inputType !== 'insertText' && input.inputType !== 'insertReplacementText') return;
    const data = input.data;
    if (!data) return;
    const offsets = getSelectionOffsets(root);
    if (!offsets || offsets.end !== offsets.start) return;
    event.preventDefault();
    const base = getBase();
    const runs = parseRunsFromElement(root, base);
    const length = plainTextOfRuns(runs).length;
    const caret = Math.min(offsets.start, length);
    const next = insertStyledText(runs, caret, caret, data, pendingStyle);
    renderRunsToElement(root, next, base, getScale());
    const nextCaret = caret + data.length;
    root.focus();
    setSelectionOffsets(root, nextCaret, nextCaret);
    pendingOffset = nextCaret;
    saved = { start: nextCaret, end: nextCaret };
    onApply?.();
    notify();
  };

  const onInput = () => {
    if (!composing && pendingStyle) {
      const offsets = getSelectionOffsets(root);
      if (!offsets || offsets.end !== offsets.start || offsets.start !== pendingOffset) {
        clearPending();
      }
    }
    onApply?.();
    notify();
  };

  const onCompositionStart = () => {
    composing = true;
    if (pendingStyle) {
      const offsets = getSelectionOffsets(root);
      compositionStart = offsets ? offsets.start : pendingOffset;
    } else {
      compositionStart = null;
    }
  };

  const onCompositionEnd = () => {
    composing = false;
    const base = getBase();
    if (pendingStyle && compositionStart !== null) {
      const offsets = getSelectionOffsets(root);
      if (offsets) {
        const start = Math.min(compositionStart, offsets.end);
        const end = Math.max(compositionStart, offsets.end);
        if (end > start) {
          const runs = parseRunsFromElement(root, base);
          const length = plainTextOfRuns(runs).length;
          const from = Math.max(0, Math.min(start, length));
          const to = Math.max(from, Math.min(end, length));
          if (to > from) {
            const next = applyStyleRange(runs, from, to, pendingStyle);
            renderRunsToElement(root, next, base, getScale());
            root.focus();
            setSelectionOffsets(root, to, to);
            pendingOffset = to;
            saved = { start: to, end: to };
          }
        }
      }
    }
    compositionStart = null;
    onApply?.();
    notify();
  };

  document.addEventListener('selectionchange', onSelectionChange);
  root.addEventListener('beforeinput', onBeforeInput);
  root.addEventListener('input', onInput);
  root.addEventListener('compositionstart', onCompositionStart);
  root.addEventListener('compositionend', onCompositionEnd);

  const session: InlineRichTextSession = {
    root,
    captureSelection,
    queryFlags,
    queryStyle,
    applyStyle,
    toggleFlag,
    dispose: () => {
      document.removeEventListener('selectionchange', onSelectionChange);
      root.removeEventListener('beforeinput', onBeforeInput);
      root.removeEventListener('input', onInput);
      root.removeEventListener('compositionstart', onCompositionStart);
      root.removeEventListener('compositionend', onCompositionEnd);
      if (activeSession === session) activeSession = null;
      emitGlobalSessionChange();
    },
  };
  activeSession = session;
  emitGlobalSessionChange();
  return session;
}

/** Apply a style patch to the active inline editor's selection; false when no inline editor is open */
export function applyInlineRichTextStyle(patch: RichTextStyle): boolean {
  return activeSession?.applyStyle(patch) ?? false;
}

/** Toggle a character flag on the active inline editor's selection; false when no inline editor is open */
export function toggleInlineRichTextFlag(flag: RichTextFlag): boolean {
  return activeSession?.toggleFlag(flag) ?? false;
}

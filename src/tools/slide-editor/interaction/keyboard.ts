/**
 * Editor shortcuts: active only when the outer container has focus or no input element is focused,
 * avoiding clashes with browser/system shortcuts and inline text editing.
 */

export interface KeyboardCallbacks {
  onDelete: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onDuplicate: () => void;
  onNudge: (dx: number, dy: number) => void;
  onSelectAll: () => void;
  onEscape: () => void;
  onCopy: () => void;
  onCut: () => void;
  onPaste: () => void;
  onGroup: () => void;
  onUngroup: () => void;
  onPrevSlide: () => void;
  onNextSlide: () => void;
  onPresent: () => void;
  /** ⌘/Ctrl + F: open the find & replace popover */
  onFind: () => void;
  /** ⌘/Ctrl + Shift + C: copy formatting (format painter step 1) */
  onCopyFormat: () => void;
  /** ⌘/Ctrl + Shift + V: apply formatting (format painter step 2) */
  onPasteFormat: () => void;
  /** ⌘/Ctrl + M: toggle between normal and master view */
  onToggleMaster: () => void;
  /** ⌘/Ctrl + S: save the project file (wins even inside a text field) */
  onSave: () => void;
  /** ⌘/Ctrl + ] and ⌘/Ctrl + [ : layer order, with Shift for front/back */
  onBringForward: () => void;
  onSendBackward: () => void;
  onBringToFront: () => void;
  onSendToBack: () => void;
  /** Tab / Shift+Tab: cycle through the objects on the current slide */
  onCycleSelection: (backward: boolean) => void;
  /** Enter: start editing the selected element's text */
  onEnterEdit: () => void;
  /** ⌘/Ctrl + B / I / U: toggle bold / italic / underline on the selection */
  onToggleBold: () => void;
  onToggleItalic: () => void;
  onToggleUnderline: () => void;
}

const EDIT_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

function isEditing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (EDIT_TAGS.has(target.tagName)) return true;
  return target.isContentEditable;
}

export function handleShortcut(event: KeyboardEvent, callbacks: KeyboardCallbacks): boolean {
  // ⌘S is checked before the "is editing" guard: a text field must not let the browser's save dialog win
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    callbacks.onSave();
    return true;
  }
  if (isEditing(event.target)) return false;
  // A popup (context menu, ribbon menu) consumed the key in the capture phase. Without this the
  // editor would ALSO act on it — closing a menu with Esc would clear the selection as well.
  if (event.defaultPrevented) return false;
  const meta = event.metaKey || event.ctrlKey;

  if (meta && event.key.toLowerCase() === 'z') {
    event.preventDefault();
    if (event.shiftKey) callbacks.onRedo();
    else callbacks.onUndo();
    return true;
  }
  if (meta && event.key.toLowerCase() === 'y') {
    event.preventDefault();
    callbacks.onRedo();
    return true;
  }
  if (meta && event.key.toLowerCase() === 'd') {
    event.preventDefault();
    callbacks.onDuplicate();
    return true;
  }
  if (meta && event.key.toLowerCase() === 'a') {
    event.preventDefault();
    callbacks.onSelectAll();
    return true;
  }
  // Order matters: Shift combos (format painter) must be checked before plain copy/paste
  if (meta && event.shiftKey && event.key.toLowerCase() === 'c') {
    event.preventDefault();
    callbacks.onCopyFormat();
    return true;
  }
  if (meta && event.shiftKey && event.key.toLowerCase() === 'v') {
    event.preventDefault();
    callbacks.onPasteFormat();
    return true;
  }
  if (meta && !event.shiftKey && event.key.toLowerCase() === 'c') {
    event.preventDefault();
    callbacks.onCopy();
    return true;
  }
  if (meta && event.key.toLowerCase() === 'x') {
    event.preventDefault();
    callbacks.onCut();
    return true;
  }
  if (meta && !event.shiftKey && event.key.toLowerCase() === 'v') {
    event.preventDefault();
    callbacks.onPaste();
    return true;
  }
  if (meta && event.key.toLowerCase() === 'g') {
    event.preventDefault();
    if (event.shiftKey) callbacks.onUngroup();
    else callbacks.onGroup();
    return true;
  }
  if (meta && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    callbacks.onFind();
    return true;
  }
  if (meta && event.key.toLowerCase() === 'm') {
    event.preventDefault();
    callbacks.onToggleMaster();
    return true;
  }
  // Layer order: same keys as PowerPoint (Shift jumps to front/back)
  if (meta && (event.code === 'BracketRight' || event.key === ']' || event.key === '}')) {
    event.preventDefault();
    if (event.shiftKey) callbacks.onBringToFront();
    else callbacks.onBringForward();
    return true;
  }
  if (meta && (event.code === 'BracketLeft' || event.key === '[' || event.key === '{')) {
    event.preventDefault();
    if (event.shiftKey) callbacks.onSendToBack();
    else callbacks.onSendBackward();
    return true;
  }
  // Character style toggles
  if (meta && event.key.toLowerCase() === 'b') {
    event.preventDefault();
    callbacks.onToggleBold();
    return true;
  }
  if (meta && event.key.toLowerCase() === 'i') {
    event.preventDefault();
    callbacks.onToggleItalic();
    return true;
  }
  if (meta && event.key.toLowerCase() === 'u') {
    event.preventDefault();
    callbacks.onToggleUnderline();
    return true;
  }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault();
    callbacks.onDelete();
    return true;
  }
  if (event.key === 'Escape') {
    callbacks.onEscape();
    return true;
  }
  // Tab cycles objects in z-order (Shift reverses); Enter opens the text editor like PowerPoint
  if (event.key === 'Tab') {
    event.preventDefault();
    callbacks.onCycleSelection(event.shiftKey);
    return true;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    callbacks.onEnterEdit();
    return true;
  }
  if (event.key === 'ArrowLeft') {
    event.preventDefault();
    callbacks.onNudge(event.shiftKey ? -10 : -1, 0);
    return true;
  }
  if (event.key === 'ArrowRight') {
    event.preventDefault();
    callbacks.onNudge(event.shiftKey ? 10 : 1, 0);
    return true;
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    callbacks.onNudge(0, event.shiftKey ? -10 : -1);
    return true;
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    callbacks.onNudge(0, event.shiftKey ? 10 : 1);
    return true;
  }
  if (event.key === 'PageDown' || event.key === 'PageUp') {
    event.preventDefault();
    if (event.key === 'PageDown') callbacks.onNextSlide();
    else callbacks.onPrevSlide();
    return true;
  }
  if (event.key === 'F5') {
    event.preventDefault();
    callbacks.onPresent();
    return true;
  }
  return false;
}

export function attachKeyboard(callbacks: KeyboardCallbacks): () => void {
  const listener = (event: KeyboardEvent) => {
    handleShortcut(event, callbacks);
  };
  window.addEventListener('keydown', listener);
  return () => window.removeEventListener('keydown', listener);
}

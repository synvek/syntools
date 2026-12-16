import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getSelectionOffsets,
  parseRunsFromElement,
  renderRunsToElement,
  setSelectionOffsets,
} from './dom';
import {
  getInlineRichTextSession,
  getInlineSessionVersion,
  openInlineRichTextSession,
  subscribeInlineSession,
} from './inlineSession';
import { plainTextOfRuns, type RichTextRun, type RichTextStyle } from './runs';

function dispatchInput(root: HTMLElement, inputType: string, data?: string): Event {
  const init: InputEventInit = { inputType, data: data ?? null, bubbles: true, cancelable: true };
  const event =
    typeof InputEvent === 'function'
      ? new InputEvent('beforeinput', init)
      : new Event('beforeinput', { bubbles: true, cancelable: true });
  root.dispatchEvent(event);
  return event;
}

function mount(runs: RichTextRun[] = [{ text: '红绿' }]) {
  const root = document.createElement('div');
  root.setAttribute('contenteditable', 'true');
  document.body.appendChild(root);
  const base: RichTextStyle = { color: '#000000', font: 'Arial' };
  renderRunsToElement(root, runs, base, 1);
  const onApply = vi.fn();
  const onStateChange = vi.fn();
  const session = openInlineRichTextSession({
    root,
    getBase: () => base,
    getScale: () => 1,
    onApply,
    onStateChange,
  });
  return { root, base, onApply, onStateChange, session };
}

const roots: HTMLElement[] = [];

afterEach(() => {
  getInlineRichTextSession()?.dispose();
  for (const root of roots.splice(0)) root.remove();
});

function setup(runs?: RichTextRun[]) {
  const mounted = mount(runs);
  roots.push(mounted.root);
  return mounted;
}

describe('inline rich text session', () => {
  it('formats only the selected range and keeps the selection', () => {
    const { root, base, session, onApply, onStateChange } = setup();
    setSelectionOffsets(root, 1, 2);

    expect(session.toggleFlag('underline')).toBe(true);
    expect(session.queryFlags()).toEqual({
      bold: false,
      italic: false,
      underline: true,
      strike: false,
    });
    const runs = parseRunsFromElement(root, base);
    expect(plainTextOfRuns(runs)).toBe('红绿');
    expect(runs.find((run) => run.text === '红')?.underline).toBeFalsy();
    expect(runs.find((run) => run.text === '绿')?.underline).toBe(true);
    expect(getSelectionOffsets(root)).toEqual({ start: 1, end: 2 });
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onStateChange).toHaveBeenCalled();
  });

  it('keeps a collapsed caret pending style for newly typed text only', () => {
    const { root, base, session, onApply } = setup();
    setSelectionOffsets(root, 2, 2);
    const before = root.innerHTML;

    expect(session.toggleFlag('underline')).toBe(true);
    // Existing text is untouched, but the control reflects the pending typing style
    expect(root.innerHTML).toBe(before);
    expect(session.queryFlags().underline).toBe(true);
    expect(session.queryStyle()).toMatchObject({ underline: true, color: '#000000' });
    expect(onApply).not.toHaveBeenCalled();

    const event = dispatchInput(root, 'insertText', '新');
    expect(event.defaultPrevented).toBe(true);
    let runs = parseRunsFromElement(root, base);
    expect(plainTextOfRuns(runs)).toBe('红绿新');
    const inserted = runs.find((run) => run.text === '新');
    expect(inserted?.underline).toBe(true);
    expect(inserted?.bold).toBeFalsy();
    expect(runs.filter((run) => run.text !== '新').every((run) => !run.underline)).toBe(true);
    expect(getSelectionOffsets(root)).toEqual({ start: 3, end: 3 });
    expect(onApply).toHaveBeenCalledTimes(1);

    // The pending style stays active for the next characters typed at the same caret
    dispatchInput(root, 'insertText', '字');
    runs = parseRunsFromElement(root, base);
    expect(plainTextOfRuns(runs)).toBe('红绿新字');
    expect(runs.find((run) => run.text === '新字')?.underline).toBe(true);
    expect(getSelectionOffsets(root)).toEqual({ start: 4, end: 4 });
  });

  it('toggles a pending typing flag back off without touching existing text', () => {
    const { root, base, session } = setup();
    setSelectionOffsets(root, 2, 2);

    session.toggleFlag('bold');
    expect(session.queryFlags().bold).toBe(true);
    session.toggleFlag('bold');
    expect(session.queryFlags().bold).toBe(false);

    dispatchInput(root, 'insertText', '新');
    const runs = parseRunsFromElement(root, base);
    expect(plainTextOfRuns(runs)).toBe('红绿新');
    expect(runs.find((run) => run.text === '新')?.bold).toBeFalsy();
    expect(runs.find((run) => run.text === '红绿')?.bold).toBeFalsy();
  });

  it('applies the pending style to composed IME text on composition end', () => {
    const { root, base, session } = setup();
    setSelectionOffsets(root, 2, 2);
    session.toggleFlag('underline');

    root.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    // Simulate the browser inserting composed text into the editable DOM
    root.appendChild(document.createTextNode('中'));
    setSelectionOffsets(root, 3, 3);
    root.dispatchEvent(new Event('compositionend', { bubbles: true }));

    const runs = parseRunsFromElement(root, base);
    expect(plainTextOfRuns(runs)).toBe('红绿中');
    const composed = runs.find((run) => run.text === '中');
    expect(composed?.underline).toBe(true);
    expect(runs.filter((run) => run.text !== '中').every((run) => !run.underline)).toBe(true);
    expect(getSelectionOffsets(root)).toEqual({ start: 3, end: 3 });
  });

  it('notifies subscribers when session state or lifecycle changes', () => {
    expect(getInlineRichTextSession()).toBeNull();
    const listener = vi.fn();
    const unsubscribe = subscribeInlineSession(listener);
    const version = getInlineSessionVersion();
    const { root, session } = setup();
    expect(getInlineRichTextSession()).toBe(session);

    setSelectionOffsets(root, 1, 2);
    session.toggleFlag('italic');
    expect(getInlineSessionVersion()).toBeGreaterThan(version);
    expect(listener).toHaveBeenCalled();

    const afterApply = getInlineSessionVersion();
    session.dispose();
    expect(getInlineRichTextSession()).toBeNull();
    expect(getInlineSessionVersion()).toBeGreaterThan(afterApply);
    unsubscribe();
  });
});

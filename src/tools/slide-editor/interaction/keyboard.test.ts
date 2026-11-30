import { describe, expect, it, vi } from 'vitest';
import { handleShortcut, type KeyboardCallbacks } from './keyboard';

function callbacks(overrides: Partial<KeyboardCallbacks> = {}): KeyboardCallbacks {
  const noop = () => {};
  return {
    onDelete: noop,
    onUndo: noop,
    onRedo: noop,
    onDuplicate: noop,
    onNudge: noop,
    onSelectAll: noop,
    onEscape: noop,
    onCopy: noop,
    onCut: noop,
    onPaste: noop,
    onGroup: noop,
    onUngroup: noop,
    onPrevSlide: noop,
    onNextSlide: noop,
    onPresent: noop,
    onFind: noop,
    onCopyFormat: noop,
    onPasteFormat: noop,
    onToggleMaster: noop,
    onSave: noop,
    onBringForward: noop,
    onSendBackward: noop,
    onBringToFront: noop,
    onSendToBack: noop,
    onCycleSelection: noop,
    onEnterEdit: noop,
    onToggleBold: noop,
    onToggleItalic: noop,
    onToggleUnderline: noop,
    ...overrides,
  };
}

function key(init: KeyboardEventInit & { target?: EventTarget }): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  if (init.target) Object.defineProperty(event, 'target', { value: init.target });
  return event;
}

describe('快捷键 M1-1', () => {
  it('⌘S 在文本输入框内仍然触发保存', () => {
    const onSave = vi.fn();
    const textarea = document.createElement('textarea');
    const event = key({ key: 's', metaKey: true, target: textarea });

    expect(handleShortcut(event, callbacks({ onSave }))).toBe(true);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('文本输入框内不劫持 ⌘B', () => {
    const onToggleBold = vi.fn();
    const textarea = document.createElement('textarea');
    const event = key({ key: 'b', metaKey: true, target: textarea });

    expect(handleShortcut(event, callbacks({ onToggleBold }))).toBe(false);
    expect(onToggleBold).not.toHaveBeenCalled();
  });

  it('Tab 与 Shift+Tab 循环对象', () => {
    const onCycleSelection = vi.fn();

    expect(handleShortcut(key({ key: 'Tab' }), callbacks({ onCycleSelection }))).toBe(true);
    expect(onCycleSelection).toHaveBeenLastCalledWith(false);

    expect(
      handleShortcut(key({ key: 'Tab', shiftKey: true }), callbacks({ onCycleSelection })),
    ).toBe(true);
    expect(onCycleSelection).toHaveBeenLastCalledWith(true);
  });

  it('Enter 进入文本编辑', () => {
    const onEnterEdit = vi.fn();
    const event = key({ key: 'Enter' });

    expect(handleShortcut(event, callbacks({ onEnterEdit }))).toBe(true);
    expect(onEnterEdit).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('⌘] 上移一层，⌘⇧] 置顶', () => {
    const onBringForward = vi.fn();
    const onBringToFront = vi.fn();

    handleShortcut(
      key({ key: ']', code: 'BracketRight', metaKey: true }),
      callbacks({ onBringForward, onBringToFront }),
    );
    expect(onBringForward).toHaveBeenCalledTimes(1);
    expect(onBringToFront).not.toHaveBeenCalled();

    handleShortcut(
      key({ key: '}', code: 'BracketRight', metaKey: true, shiftKey: true }),
      callbacks({ onBringForward, onBringToFront }),
    );
    expect(onBringToFront).toHaveBeenCalledTimes(1);
    expect(onBringForward).toHaveBeenCalledTimes(1);
  });

  it('⌘[ 下移一层，⌘⇧[ 置底', () => {
    const onSendBackward = vi.fn();
    const onSendToBack = vi.fn();

    handleShortcut(
      key({ key: '[', code: 'BracketLeft', metaKey: true }),
      callbacks({ onSendBackward, onSendToBack }),
    );
    expect(onSendBackward).toHaveBeenCalledTimes(1);

    handleShortcut(
      key({ key: '{', code: 'BracketLeft', metaKey: true, shiftKey: true }),
      callbacks({ onSendBackward, onSendToBack }),
    );
    expect(onSendToBack).toHaveBeenCalledTimes(1);
  });

  it('⌘B / ⌘I / ⌘U 切换字符样式', () => {
    const onToggleBold = vi.fn();
    const onToggleItalic = vi.fn();
    const onToggleUnderline = vi.fn();
    const handler = callbacks({ onToggleBold, onToggleItalic, onToggleUnderline });

    handleShortcut(key({ key: 'b', metaKey: true }), handler);
    handleShortcut(key({ key: 'I', metaKey: true }), handler);
    handleShortcut(key({ key: 'u', ctrlKey: true }), handler);

    expect(onToggleBold).toHaveBeenCalledTimes(1);
    expect(onToggleItalic).toHaveBeenCalledTimes(1);
    expect(onToggleUnderline).toHaveBeenCalledTimes(1);
  });

  it('无修饰的普通字符不拦截，交还浏览器', () => {
    const handler = callbacks();
    expect(handleShortcut(key({ key: 'a' }), handler)).toBe(false);
  });
});

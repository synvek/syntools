import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SHEET_VIEWPORT,
  buildSheetLayout,
  createSheetShape,
  type SheetShapeConfig,
} from '../shapes';
import { ShapeLayer } from './ShapeOverlay';

/**
 * Shape text is edited in place: double-clicking the shape body mounts a contentEditable
 * overlay pre-filled with the existing text; Enter / Escape / blur close it and commit only
 * when the text actually changed. The pointerdown drag path calls preventDefault, so the
 * component detects the double press from two quick pointerdowns on the body.
 */

const layout = buildSheetLayout({ defaultColumnWidth: 100, defaultRowHeight: 25 });

function makeShape(overrides: Partial<SheetShapeConfig> = {}): SheetShapeConfig {
  return {
    ...createSheetShape({
      prst: 'roundRect',
      from: { col: 1, row: 1, colOff: 10, rowOff: 5 },
      width: 160,
      height: 80,
    }),
    ...overrides,
  };
}

function renderLayer(shape: SheetShapeConfig) {
  const onChange = vi.fn();
  const utils = render(
    <ShapeLayer
      shapes={[shape]}
      layout={layout}
      selectedId={shape.id}
      onSelect={vi.fn()}
      onChange={onChange}
      bounds={{ width: 900, height: 600 }}
      viewport={{ ...DEFAULT_SHEET_VIEWPORT, width: 800, height: 500 }}
    />,
  );
  const shapeEl = screen.getByTestId('sheet-shape');
  // The drag surface is the shape's inner wrapper (the one carrying the drag hint title)
  const dragSurface = shapeEl.querySelector('[title]') as HTMLElement;
  return { ...utils, shapeEl, dragSurface, onChange };
}

/** jsdom lacks PointerEvent: dispatch a MouseEvent under the pointer event name so clientX/Y survive */
function pointerDown(el: Element, x: number, y: number): void {
  act(() => {
    el.dispatchEvent(
      new MouseEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: x,
        clientY: y,
      }),
    );
  });
  act(() => {
    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
  });
}

describe('sheet shape inline text editing', () => {
  it('double-clicking the shape body opens an editor prefilled with its text; Enter commits', () => {
    const shape = makeShape({ text: '旧文本' });
    const { dragSurface, onChange } = renderLayer(shape);

    expect(screen.queryByTestId('sheet-shape-text-editor')).toBeNull();

    pointerDown(dragSurface, 100, 50);
    pointerDown(dragSurface, 100, 50);

    const editor = screen.getByTestId('sheet-shape-text-editor');
    expect(editor.textContent).toBe('旧文本');

    editor.textContent = '新文本';
    fireEvent.keyDown(editor, { key: 'Enter' });

    expect(screen.queryByTestId('sheet-shape-text-editor')).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(shape.id, { text: '新文本' });
  });

  it('commits on blur and leaves the model untouched when the text did not change', () => {
    const shape = makeShape({ text: '原样' });
    const { dragSurface, onChange } = renderLayer(shape);

    pointerDown(dragSurface, 40, 20);
    pointerDown(dragSurface, 40, 20);
    const editor = screen.getByTestId('sheet-shape-text-editor');
    fireEvent.blur(editor);
    expect(screen.queryByTestId('sheet-shape-text-editor')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();

    pointerDown(dragSurface, 40, 20);
    pointerDown(dragSurface, 40, 20);
    const again = screen.getByTestId('sheet-shape-text-editor');
    again.textContent = '改成新内容';
    fireEvent.blur(again);
    expect(onChange).toHaveBeenCalledWith(shape.id, { text: '改成新内容' });
  });

  it('two fast presses far apart are not a double-click', () => {
    const { dragSurface, onChange } = renderLayer(makeShape({ text: '文本' }));

    pointerDown(dragSurface, 20, 20);
    pointerDown(dragSurface, 140, 60);

    expect(screen.queryByTestId('sheet-shape-text-editor')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('renders shape text with its run style and mirrors it in the inline editor', () => {
    const shape = makeShape({
      text: '样式',
      textSize: 18,
      textColor: '#ff8800',
      textBold: true,
      textItalic: true,
      textUnderline: true,
      textAlign: 'left',
    });
    const { dragSurface } = renderLayer(shape);
    const box = screen.getByText('样式').parentElement as HTMLElement;
    expect(box.style.fontSize).toBe('18px');
    expect(box.style.fontWeight).toBe('700');
    expect(box.style.fontStyle).toBe('italic');
    expect(box.style.textDecoration).toBe('underline');
    expect(box.style.textAlign).toBe('left');
    expect(box.style.color).not.toBe('');

    pointerDown(dragSurface, 80, 40);
    pointerDown(dragSurface, 80, 40);
    const editor = screen.getByTestId('sheet-shape-text-editor');
    expect(editor.style.fontSize).toBe('18px');
    expect(editor.style.fontWeight).toBe('700');
    expect(editor.style.fontStyle).toBe('italic');
    expect(editor.style.textDecoration).toBe('underline');
    expect(editor.style.textAlign).toBe('left');
  });
});

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SpreadsheetRibbon, type RibbonBaseContext } from './SpreadsheetRibbon';
import type { SheetActions } from './commands';
import type { SheetShapeConfig } from './shapes';

const shape: SheetShapeConfig = {
  id: 'shape-1',
  prst: 'rect',
  from: { col: 0, row: 0, colOff: 0, rowOff: 0 },
  width: 120,
  height: 80,
  rotation: 0,
  fill: '#4472C4',
  stroke: '#2F5597',
  strokeWidth: 1,
  text: '',
  z: 1,
};

function baseCtx(): RibbonBaseContext {
  const actions = new Proxy({}, { get: () => vi.fn() }) as unknown as SheetActions;
  return {
    t: (key: string) => key,
    actions,
    busy: false,
    cellCount: 1,
    canExportXlsx: true,
    sheetCount: 1,
    hasActiveSheet: true,
    activeSheetName: 'Sheet1',
    protectedSheet: false,
    hasTable: false,
    hasDocId: true,
    hasTitle: false,
  };
}

describe('SpreadsheetRibbon contextual shape tab', () => {
  it('enters 形状格式 on shape selection and returns to the previous base tab after deselect', () => {
    const ctx = baseCtx();
    const { rerender } = render(<SpreadsheetRibbon ctx={ctx} host={null} />);
    expect(screen.queryByTestId('ribbon-tab-shape-format')).toBeNull();
    expect(screen.getByTestId('ribbon-tab-home').getAttribute('aria-selected')).toBe('true');

    fireEvent.click(screen.getByTestId('ribbon-tab-insert'));
    expect(screen.getByTestId('ribbon-tab-insert').getAttribute('aria-selected')).toBe('true');

    rerender(<SpreadsheetRibbon ctx={ctx} host={null} selectedShape={shape} />);
    expect(screen.getByTestId('ribbon-tab-shape-format').getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(screen.getByTestId('ribbon-shape-style-shape-fill')).toBeTruthy();
    expect(screen.getByTestId('ribbon-shape-text-shape-text')).toBeTruthy();
    expect(screen.getByTestId('ribbon-shape-arrange-shape-remove')).toBeTruthy();

    rerender(<SpreadsheetRibbon ctx={ctx} host={null} selectedShape={null} />);
    expect(screen.queryByTestId('ribbon-tab-shape-format')).toBeNull();
    expect(screen.getByTestId('ribbon-tab-insert').getAttribute('aria-selected')).toBe('true');
  });

  it('keeps a base tab chosen while a shape is selected, and wires shape edits', () => {
    const ctx = baseCtx();
    const onUpdateShape = vi.fn();
    const onRemoveShape = vi.fn();
    const onBringShapeFront = vi.fn();
    const onSendShapeBack = vi.fn();
    const props = {
      ctx,
      host: null,
      selectedShape: shape,
      onUpdateShape,
      onRemoveShape,
      onBringShapeFront,
      onSendShapeBack,
    };
    const { rerender } = render(<SpreadsheetRibbon {...props} />);
    expect(screen.getByTestId('ribbon-tab-shape-format').getAttribute('aria-selected')).toBe(
      'true',
    );

    const text = screen.getByTestId('ribbon-shape-text-shape-text').querySelector('input');
    if (!text) throw new Error('shape text input missing');
    fireEvent.change(text, { target: { value: '销售汇总' } });
    fireEvent.keyDown(text, { key: 'Enter' });
    expect(onUpdateShape).toHaveBeenCalledWith({ text: '销售汇总' });

    fireEvent.click(screen.getByTestId('ribbon-shape-arrange-shape-bring-front'));
    fireEvent.click(screen.getByTestId('ribbon-shape-arrange-shape-send-back'));
    fireEvent.click(screen.getByTestId('ribbon-shape-arrange-shape-remove'));
    expect(onBringShapeFront).toHaveBeenCalledTimes(1);
    expect(onSendShapeBack).toHaveBeenCalledTimes(1);
    expect(onRemoveShape).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('ribbon-tab-home'));
    expect(screen.getByTestId('ribbon-tab-home').getAttribute('aria-selected')).toBe('true');
    rerender(<SpreadsheetRibbon {...props} selectedShape={null} />);
    expect(screen.getByTestId('ribbon-tab-home').getAttribute('aria-selected')).toBe('true');
  });
});

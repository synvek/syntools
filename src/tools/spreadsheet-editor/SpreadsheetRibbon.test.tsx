import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SpreadsheetRibbon, type RibbonBaseContext } from './SpreadsheetRibbon';
import type { SheetActions } from './commands';
import type { SheetShapeConfig } from './shapes';
import type { ChartConfig, ChartData } from './charts';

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
    expect(screen.getByTestId('ribbon-shape-change-change-shape')).toBeTruthy();
    expect(screen.getByTestId('ribbon-shape-style-shape-fill')).toBeTruthy();
    expect(screen.queryByTestId('ribbon-shape-text-shape-text')).toBeNull();
    expect(screen.getByTestId('ribbon-shape-text-font-size')).toBeTruthy();
    expect(screen.getByTestId('ribbon-shape-text-color')).toBeTruthy();
    expect(screen.getByTestId('ribbon-shape-text-bold')).toBeTruthy();
    expect(screen.getByTestId('ribbon-shape-text-italic')).toBeTruthy();
    expect(screen.getByTestId('ribbon-shape-text-underline')).toBeTruthy();
    expect(screen.getByTestId('ribbon-shape-text-align-center')).toBeTruthy();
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
    // Text content editing lives on the shape itself (double-click); styles live in the ribbon
    expect(screen.queryByTestId('ribbon-shape-text-shape-text')).toBeNull();

    // 更改形状 uses the same shape-library gallery as the word processor
    fireEvent.click(screen.getByTestId('ribbon-shape-change-change-shape'));
    const gallery = screen.getByTestId('shape-change-menu');
    expect(gallery).toBeInTheDocument();
    fireEvent.click(gallery.querySelector('[data-shape-preset="ellipse"]') as HTMLElement);
    expect(onUpdateShape).toHaveBeenCalledWith({ prst: 'ellipse', adj: undefined });
    expect(screen.queryByTestId('shape-change-menu')).toBeNull();

    fireEvent.click(screen.getByTestId('ribbon-shape-text-bold'));
    fireEvent.click(screen.getByTestId('ribbon-shape-text-italic'));
    fireEvent.click(screen.getByTestId('ribbon-shape-text-underline'));
    expect(onUpdateShape).toHaveBeenCalledWith({ textBold: true });
    expect(onUpdateShape).toHaveBeenCalledWith({ textItalic: true });
    expect(onUpdateShape).toHaveBeenCalledWith({ textUnderline: true });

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

const chart: ChartConfig = {
  id: 'chart-1',
  type: 'bar',
  range: { startRow: 0, startColumn: 0, endRow: 2, endColumn: 1 },
  x: 40,
  y: 40,
  width: 360,
  height: 240,
};

const chartData: ChartData = {
  categories: ['A', 'B'],
  series: [
    { name: 'S1', data: [1, 2] },
    { name: 'S2', data: [3, 4] },
  ],
  rangeLabel: 'A1:B3',
};

describe('SpreadsheetRibbon contextual chart tab', () => {
  it('enters 图表设置 on chart selection and returns to the previous base tab after deselect', () => {
    const ctx = baseCtx();
    const { rerender } = render(<SpreadsheetRibbon ctx={ctx} host={null} />);
    expect(screen.queryByTestId('ribbon-tab-chart-format')).toBeNull();
    expect(screen.getByTestId('ribbon-tab-home').getAttribute('aria-selected')).toBe('true');

    fireEvent.click(screen.getByTestId('ribbon-tab-insert'));
    expect(screen.getByTestId('ribbon-tab-insert').getAttribute('aria-selected')).toBe('true');

    rerender(
      <SpreadsheetRibbon ctx={ctx} host={null} selectedChart={chart} chartData={chartData} />,
    );
    expect(screen.getByTestId('ribbon-tab-chart-format').getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(screen.getByTestId('ribbon-chart-type-type')).toBeTruthy();
    expect(screen.getByTestId('ribbon-chart-data-range')).toBeTruthy();
    expect(screen.getByTestId('ribbon-chart-data-use-selection')).toBeTruthy();
    expect(screen.getByTestId('ribbon-chart-text-title')).toBeTruthy();
    expect(screen.getByTestId('ribbon-chart-text-legend')).toBeTruthy();
    expect(screen.getByTestId('ribbon-chart-axis-axis-x')).toBeTruthy();
    expect(screen.getByTestId('ribbon-chart-axis-axis-y')).toBeTruthy();
    expect(screen.getByTestId('ribbon-chart-axis-secondary')).toBeTruthy();
    expect(screen.getByTestId('ribbon-chart-labels-data-labels')).toBeTruthy();
    expect(screen.getByTestId('ribbon-chart-labels-gridlines')).toBeTruthy();
    expect(screen.getByTestId('ribbon-chart-actions-export-png')).toBeTruthy();
    expect(screen.getByTestId('ribbon-chart-actions-remove')).toBeTruthy();
    expect(screen.queryByTestId('ribbon-tab-shape-format')).toBeNull();

    rerender(<SpreadsheetRibbon ctx={ctx} host={null} selectedChart={null} chartData={null} />);
    expect(screen.queryByTestId('ribbon-tab-chart-format')).toBeNull();
    expect(screen.getByTestId('ribbon-tab-insert').getAttribute('aria-selected')).toBe('true');
  });

  it('wires chart settings and actions through the contextual tab', () => {
    const ctx = baseCtx();
    const onUpdateChart = vi.fn();
    const onPickChartRange = vi.fn();
    const onRemoveChart = vi.fn();
    const onExportChart = vi.fn();
    render(
      <SpreadsheetRibbon
        ctx={ctx}
        host={null}
        selectedChart={chart}
        chartData={chartData}
        onUpdateChart={onUpdateChart}
        onPickChartRange={onPickChartRange}
        onRemoveChart={onRemoveChart}
        onExportChart={onExportChart}
      />,
    );

    const type = screen.getByTestId('ribbon-chart-type-type');
    fireEvent.click(within(type).getByRole('combobox'));
    fireEvent.click(within(type).getByRole('option', { name: 'tools.sheet.chartLine' }));
    expect(onUpdateChart).toHaveBeenCalledWith({ type: 'line' });

    const rangeInput = within(screen.getByTestId('ribbon-chart-data-range')).getByRole('combobox');
    fireEvent.change(rangeInput, { target: { value: 'B2:C4' } });
    fireEvent.keyDown(rangeInput, { key: 'Enter' });
    expect(onUpdateChart).toHaveBeenCalledWith({
      range: { startRow: 1, startColumn: 1, endRow: 3, endColumn: 2 },
    });

    fireEvent.click(screen.getByTestId('ribbon-chart-data-use-selection'));
    expect(onPickChartRange).toHaveBeenCalledTimes(1);

    const titleInput = within(screen.getByTestId('ribbon-chart-text-title')).getByRole('combobox');
    fireEvent.change(titleInput, { target: { value: '销量' } });
    fireEvent.keyDown(titleInput, { key: 'Enter' });
    expect(onUpdateChart).toHaveBeenCalledWith({ title: '销量' });

    const legend = screen.getByTestId('ribbon-chart-text-legend');
    fireEvent.click(within(legend).getByRole('combobox'));
    fireEvent.click(within(legend).getByRole('option', { name: 'tools.sheet.chartLegendTop' }));
    expect(onUpdateChart).toHaveBeenCalledWith({ legend: 'top' });

    const axisX = within(screen.getByTestId('ribbon-chart-axis-axis-x')).getByRole('combobox');
    fireEvent.change(axisX, { target: { value: '月份' } });
    fireEvent.keyDown(axisX, { key: 'Enter' });
    expect(onUpdateChart).toHaveBeenCalledWith({ axisTitles: { x: '月份' } });

    fireEvent.click(screen.getByTestId('ribbon-chart-axis-secondary'));
    expect(onUpdateChart).toHaveBeenCalledWith({ secondary: true });

    fireEvent.click(screen.getByTestId('ribbon-chart-labels-data-labels'));
    expect(onUpdateChart).toHaveBeenCalledWith({ dataLabels: true });

    fireEvent.click(screen.getByTestId('ribbon-chart-labels-gridlines'));
    expect(onUpdateChart).toHaveBeenCalledWith({ showGridlines: false });

    fireEvent.click(screen.getByTestId('ribbon-chart-actions-export-png'));
    expect(onExportChart).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('ribbon-chart-actions-remove'));
    expect(onRemoveChart).toHaveBeenCalledTimes(1);
  });
});

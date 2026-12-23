import { describe, expect, it, vi } from 'vitest';
import {
  SHEET_COMMANDS,
  buildSheetMenu,
  buildSheetRibbonTabs,
  nextFontSize,
  resolveCommand,
  type SheetActions,
  type SheetRibbonContext,
  type SheetRibbonHost,
} from './commands';
import { EMPTY_SHEET_FORMAT, type SheetFormatState } from './sheetFormat';
import type { SheetShapeConfig } from './shapes';
import type { ChartConfig, ChartData } from './charts';
import type { RibbonGroup, RibbonItem, RibbonTab } from '@/core/components/ribbon/types';

/**
 * The command table is the single source of truth for both the menu bar and the ribbon, so these tests
 * guard the contract between them: ids, disabled rules, toggle semantics and the tab structure.
 */

function fakeHost(overrides: Partial<SheetRibbonHost> = {}): SheetRibbonHost {
  return {
    getFormatState: () => EMPTY_SHEET_FORMAT,
    applyFormat: vi.fn(),
    applyBorder: vi.fn(),
    applyNumberFormat: vi.fn(),
    shiftDecimals: vi.fn(),
    toggleThousandSeparator: vi.fn(),
    mergeSelection: vi.fn(),
    insertCells: vi.fn(),
    deleteCells: vi.fn(),
    autoFit: vi.fn(),
    setFreeze: vi.fn(),
    getFreezeState: () => 'none',
    setGridlinesHidden: vi.fn(),
    areGridlinesHidden: () => false,
    setZoomPercent: vi.fn(),
    getZoomPercent: () => 100,
    sortSelection: vi.fn(),
    sortRange: vi.fn(),
    describeSortRange: () => null,
    readSelectionFormulas: () => [],
    toggleFilter: vi.fn(),
    hasFilter: () => false,
    applyAutoSum: vi.fn(),
    clearFormatting: vi.fn(),
    readSelectionText: () => 'a\tb',
    writeMatrix: vi.fn(),
    clearSelection: vi.fn(),
    setHyperlink: vi.fn(),
    openPanel: vi.fn(),
    onSelectionChange: () => () => undefined,
    ...overrides,
  };
}

function fakeActions(): SheetActions {
  const noop = vi.fn();
  return {
    newDoc: noop,
    importXlsx: noop,
    importCsv: noop,
    exportXlsx: noop,
    exportCsv: noop,
    print: noop,
    library: noop,
    versions: noop,
    clear: noop,
    undo: noop,
    redo: noop,
    insertChart: noop,
    insertShape: noop,
    insertIcon: noop,
    insertFormula: noop,
    insertImage: noop,
    insertPivot: noop,
    openNames: noop,
    insertTable: noop,
    deleteTable: noop,
    addSheet: noop,
    duplicateSheet: noop,
    renameSheet: noop,
    deleteSheet: noop,
    openComments: noop,
    openProtect: noop,
    present: noop,
    promptHyperlink: noop,
    openNumberFormat: noop,
    openFormatCells: noop,
    openShortcuts: noop,
    openSort: noop,
    checkFormulas: noop,
    copyToClipboard: noop,
    pasteFromClipboard: noop,
  };
}

function makeCtx(overrides: Partial<SheetRibbonContext> = {}): SheetRibbonContext {
  return {
    t: (key: string) => key,
    host: fakeHost(),
    format: EMPTY_SHEET_FORMAT,
    actions: fakeActions(),
    busy: false,
    cellCount: 10,
    canExportXlsx: true,
    sheetCount: 2,
    hasActiveSheet: true,
    activeSheetName: 'Sheet1',
    protectedSheet: false,
    hasTable: false,
    hasDocId: true,
    hasTitle: true,
    // Format painter state lives in the component; the tests only need it to exist
    painterActive: false,
    painterSticky: false,
    togglePainter: () => undefined,
    lockPainter: () => undefined,
    // Pending border weight / colour (P1-3), owned by the ribbon component in production
    borderStyle: 'thin',
    borderColor: '#000000',
    setBorderStyle: () => undefined,
    setBorderColor: () => undefined,
    selectedShape: null,
    updateShape: () => undefined,
    shapeChangeOpen: false,
    toggleShapeChange: () => undefined,
    removeShape: () => undefined,
    bringShapeFront: () => undefined,
    sendShapeBack: () => undefined,
    selectedChart: null,
    chartData: null,
    updateChart: () => undefined,
    pickChartRange: () => undefined,
    removeChart: () => undefined,
    exportChart: () => undefined,
    ...overrides,
  };
}

/** Groups may be laid out by rows (Word-style matrix) or columns; both live in the ribbon */
const groupItems = (group: RibbonGroup): RibbonItem[] =>
  group.rows ? group.rows.flat() : group.items;

const allItems = (tabs: RibbonTab[]): RibbonItem[] =>
  tabs.flatMap((tab) => tab.groups.flatMap(groupItems));

describe('sheet command registry', () => {
  it('feeds the ⋯ menu with only the commands the ribbon does not have', () => {
    const menu = buildSheetMenu(makeCtx());
    expect(menu.id).toBe('more');
    const ids = menu.entries
      .filter(
        (entry): entry is Extract<typeof entry, { type?: 'item' }> => entry.type !== 'separator',
      )
      .map((entry) => entry.id);
    expect(ids).toContain('newDoc');
    expect(ids).toContain('exportXlsx');
    // 工具库已有入口 / 快速访问已有撤销重做：菜单里不该再出现第二条路径
    for (const duplicate of [
      'bold',
      'insertChart',
      'print',
      'versions',
      'present',
      'undo',
      'redo',
    ]) {
      expect(ids).not.toContain(duplicate);
    }
  });

  it('greys out export when the workbook has no cells or objects', () => {
    const ctx = makeCtx({ cellCount: 0, canExportXlsx: false });
    expect(resolveCommand(ctx, 'exportXlsx').disabled).toBe(true);
    expect(resolveCommand(ctx, 'exportCsv').disabled).toBe(true);
    expect(resolveCommand(ctx, 'exportXlsx').disabled).toBe(true);
  });

  it('disables document actions while busy', () => {
    const ctx = makeCtx({ busy: true });
    expect(resolveCommand(ctx, 'importXlsx').disabled).toBe(true);
    expect(resolveCommand(ctx, 'addSheet').disabled).toBe(true);
    expect(resolveCommand(ctx, 'insertChart').disabled).toBe(true);
  });

  it('disables editing commands on a protected sheet but keeps navigation', () => {
    const ctx = makeCtx({ protectedSheet: true });
    expect(resolveCommand(ctx, 'bold').disabled).toBe(true);
    expect(resolveCommand(ctx, 'insertRowsAbove').disabled).toBe(true);
    expect(resolveCommand(ctx, 'openNames').disabled).toBe(false);
  });

  it('disables formatting when no Univer instance is ready', () => {
    const ctx = makeCtx({ host: null });
    expect(resolveCommand(ctx, 'bold').disabled).toBe(true);
    expect(resolveCommand(ctx, 'conditionalFormatting').disabled).toBe(true);
  });

  it('toggles bold from the current selection state', () => {
    const host = fakeHost();
    const ctx = makeCtx({ host, format: { ...EMPTY_SHEET_FORMAT, bold: false } });
    resolveCommand(ctx, 'bold').run();
    expect(host.applyFormat).toHaveBeenCalledWith({ bold: true });
  });

  it('treats a mixed selection as "off" so a click turns it on', () => {
    const host = fakeHost();
    const mixed: SheetFormatState = { ...EMPTY_SHEET_FORMAT, bold: 'mixed' };
    const ctx = makeCtx({ host, format: mixed });
    expect(resolveCommand(ctx, 'bold').active).toBe(false);
    resolveCommand(ctx, 'bold').run();
    expect(host.applyFormat).toHaveBeenCalledWith({ bold: true });
  });

  it('clamps zoom between 25% and 400%', () => {
    const host = fakeHost({ getZoomPercent: () => 25 });
    resolveCommand(makeCtx({ host }), 'zoomOut').run();
    expect(host.setZoomPercent).toHaveBeenCalledWith(25);

    const high = fakeHost({ getZoomPercent: () => 400 });
    resolveCommand(makeCtx({ host: high }), 'zoomIn').run();
    expect(high.setZoomPercent).toHaveBeenCalledWith(400);
  });

  it('steps through the font size ladder', () => {
    expect(nextFontSize(11, 1)).toBe(12);
    expect(nextFontSize(11, -1)).toBe(10);
    expect(nextFontSize(72, 1)).toBe(72);
    expect(nextFontSize(8, -1)).toBe(8);
    // Off-ladder sizes snap to the next preset instead of jumping to the extremes
    expect(nextFontSize(13, 1)).toBe(14);
  });
});

describe('spreadsheet ribbon tabs', () => {
  it('exposes the seven Excel tabs in order', () => {
    const tabs = buildSheetRibbonTabs(makeCtx());
    expect(tabs.map((tab) => tab.id)).toEqual([
      'home',
      'insert',
      'layout',
      'formulas',
      'data',
      'review',
      'view',
    ]);
  });

  it('gives every group a caption and unique ids inside each tab', () => {
    const tabs = buildSheetRibbonTabs(makeCtx());
    const groups: RibbonGroup[] = tabs.flatMap((tab) => tab.groups);
    expect(groups.every((group) => group.label.length > 0)).toBe(true);
    // Only one tab renders at a time, and `data-testid` is built from group+item, so per-tab
    // uniqueness is the real requirement (Office repeats commands across tabs too).
    for (const tab of tabs) {
      const ids = tab.groups.flatMap((group) =>
        groupItems(group).map((item) => `${group.id}:${item.id}`),
      );
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('renders formatting commands as toggles with the selection state', () => {
    const ctx = makeCtx({
      format: { ...EMPTY_SHEET_FORMAT, bold: true, underline: true, hAlign: 'center' },
    });
    const items = allItems(buildSheetRibbonTabs(ctx));
    const activeOf = (id: string): boolean | undefined => {
      const item = items.find((candidate) => candidate.id === id);
      return item && 'active' in item ? item.active : undefined;
    };
    expect(items.find((item) => item.id === 'bold')?.kind).toBe('toggle');
    expect(activeOf('bold')).toBe(true);
    expect(activeOf('underline')).toBe(true);
    expect(activeOf('alignCenter')).toBe(true);
    expect(activeOf('alignLeft')).toBe(false);
  });

  it('wires the border split button menu to the border presets', () => {
    const host = fakeHost();
    const tabs = buildSheetRibbonTabs(makeCtx({ host }));
    const borders = allItems(tabs).find((item) => item.id === 'borders');
    expect(borders?.kind).toBe('split');
    if (borders?.kind !== 'split') throw new Error('borders must be a split button');
    expect(borders.menu.map((entry) => entry.id)).toEqual([
      'bottom',
      'top',
      'left',
      'right',
      'none',
      'all',
      'outside',
      'inside',
      'thickOutside',
      // P1-3: the weights follow the presets and only arm the pending style
      'border-style-thin',
      'border-style-medium',
      'border-style-thick',
      'border-style-dashed',
      'border-style-dotted',
      'border-style-double',
    ]);
    borders.menu.find((entry) => entry.id === 'none')?.onSelect();
    expect(host.applyBorder).toHaveBeenCalledWith('none', { style: 'thin', color: '#000000' });
  });

  it('passes the armed border weight and colour to the preset click (P1-3)', () => {
    const host = fakeHost();
    const ctx = makeCtx({ host, borderStyle: 'thick', borderColor: '#123456' });
    const borders = allItems(buildSheetRibbonTabs(ctx)).find((item) => item.id === 'borders');
    if (borders?.kind !== 'split') throw new Error('borders must be a split button');
    borders.menu.find((entry) => entry.id === 'outside')?.onSelect();
    expect(host.applyBorder).toHaveBeenCalledWith('outside', {
      style: 'thick',
      color: '#123456',
    });
  });

  it('picking a weight only arms it — nothing is drawn until a preset is clicked', () => {
    const host = fakeHost();
    const setBorderStyle = vi.fn();
    const borders = allItems(buildSheetRibbonTabs(makeCtx({ host, setBorderStyle }))).find(
      (item) => item.id === 'borders',
    );
    if (borders?.kind !== 'split') throw new Error('borders must be a split button');
    borders.menu.find((entry) => entry.id === 'border-style-dashed')?.onSelect();
    expect(setBorderStyle).toHaveBeenCalledWith('dashed');
    expect(host.applyBorder).not.toHaveBeenCalled();
  });

  it('offers the number format presets and applies the chosen pattern', () => {
    const host = fakeHost();
    const items = allItems(buildSheetRibbonTabs(makeCtx({ host })));
    const select = items.find((item) => item.id === 'number-format');
    expect(select?.kind).toBe('select');
    if (select?.kind !== 'select') throw new Error('number format must be a select');
    expect(select.options.map((option) => option.value)).toContain('0.00%');
    select.onChange('0.00%');
    expect(host.applyNumberFormat).toHaveBeenCalledWith('0.00%');
  });

  it('数字组带"设置单元格格式"启动器（P1-2），且无实例时不可用', () => {
    const actions = fakeActions();
    const tabs = buildSheetRibbonTabs(makeCtx({ actions }));
    const number = tabs.find((tab) => tab.id === 'home')?.groups.find((g) => g.id === 'number');
    expect(number?.onLauncher).toBeTypeOf('function');
    number?.onLauncher?.();
    expect(actions.openFormatCells).toHaveBeenCalledTimes(1);

    const blocked = buildSheetRibbonTabs(makeCtx({ host: null }));
    const blockedNumber = blocked
      .find((tab) => tab.id === 'home')
      ?.groups.find((g) => g.id === 'number');
    expect(blockedNumber?.onLauncher).toBeUndefined();
  });

  it('排序菜单里有"排序…"并打开对话框（P1-5），快捷升降序仍在', () => {
    const actions = fakeActions();
    const sort = allItems(buildSheetRibbonTabs(makeCtx({ actions }))).find(
      (item) => item.id === 'sort-filter',
    );
    expect(sort?.kind).toBe('menu');
    if (sort?.kind !== 'menu') throw new Error('sort-filter must be a menu');
    expect(sort.menu.map((entry) => entry.id)).toEqual([
      'sortAsc',
      'sortDesc',
      'customSort',
      'toggleFilter',
    ]);
    sort.menu.find((entry) => entry.id === 'customSort')?.onSelect();
    expect(actions.openSort).toHaveBeenCalledTimes(1);
  });

  it('公式页签有"检查公式"（P1-10）', () => {
    const actions = fakeActions();
    const item = allItems(buildSheetRibbonTabs(makeCtx({ actions }))).find(
      (entry) => entry.id === 'formulaAudit',
    );
    expect(item).toBeDefined();
    if (!item || !('onSelect' in item) || typeof item.onSelect !== 'function') {
      throw new Error('formulaAudit must be clickable');
    }
    item.onSelect();
    expect(actions.checkFormulas).toHaveBeenCalledTimes(1);
  });

  it('greys out the whole formatting surface when no instance is ready', () => {
    const items = allItems(buildSheetRibbonTabs(makeCtx({ host: null })));
    expect(items.filter((item) => item.disabled).length).toBeGreaterThan(10);
  });

  it('keeps the command table free of duplicate ids', () => {
    const ids = Object.keys(SHEET_COMMANDS);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('contextual shape format tab', () => {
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

  const shapeItems = (ctx: SheetRibbonContext): RibbonItem[] =>
    allItems(buildSheetRibbonTabs(ctx).filter((tab) => tab.id === 'shape-format'));

  it('is absent without a selection and appended after the seven base tabs when selected', () => {
    expect(buildSheetRibbonTabs(makeCtx()).some((tab) => tab.id === 'shape-format')).toBe(false);

    const tabs = buildSheetRibbonTabs(makeCtx({ selectedShape: shape }));
    expect(tabs.map((tab) => tab.id)).toEqual([
      'home',
      'insert',
      'layout',
      'formulas',
      'data',
      'review',
      'view',
      'shape-format',
    ]);
    expect(tabs[tabs.length - 1]?.label).toBe('tools.sheet.shapeFormat');
    expect(tabs[tabs.length - 1]?.groups.map((group) => group.id)).toEqual([
      'shape-change',
      'shape-style',
      'shape-text',
      'shape-arrange',
    ]);
  });

  it('changes the preset geometry through the 更改形状 gallery and clears stale adjustment values', () => {
    const updateShape = vi.fn();
    const toggleShapeChange = vi.fn();
    const shapeTab = buildSheetRibbonTabs(
      makeCtx({ selectedShape: shape, updateShape, shapeChangeOpen: true, toggleShapeChange }),
    ).find((tab) => tab.id === 'shape-format');
    const group = shapeTab?.groups.find((entry) => entry.id === 'shape-change');
    const button = shapeItems(
      makeCtx({ selectedShape: shape, updateShape, shapeChangeOpen: true, toggleShapeChange }),
    ).find((entry) => entry.id === 'change-shape');
    expect(button?.kind).toBe('toggle');
    if (button?.kind === 'toggle') {
      expect(button.active).toBe(true);
      button.onSelect();
      expect(toggleShapeChange).toHaveBeenCalledTimes(1);
    }
    expect(group?.overlay).toBeTruthy();
    const gallery = group?.overlay as { props: { onPick: (prst: string) => void } };
    gallery.props.onPick('ellipse');
    expect(updateShape).toHaveBeenCalledWith({ prst: 'ellipse', adj: undefined });
    expect(toggleShapeChange).toHaveBeenCalledTimes(2);
  });

  it('edits fill, stroke, stroke width and rotation with clamping and normalization', () => {
    const updateShape = vi.fn();
    const items = shapeItems(makeCtx({ selectedShape: shape, updateShape }));
    const byId = (id: string) => {
      const item = items.find((entry) => entry.id === id);
      if (!item) throw new Error(`${id} missing`);
      return item;
    };

    const fill = byId('shape-fill');
    if (fill.kind !== 'color') throw new Error('shape-fill must be a color');
    fill.onPick('#FF0000');
    expect(updateShape).toHaveBeenLastCalledWith({ fill: '#FF0000' });

    const stroke = byId('shape-stroke');
    if (stroke.kind !== 'color') throw new Error('shape-stroke must be a color');
    stroke.onPick('#00FF00');
    expect(updateShape).toHaveBeenLastCalledWith({ stroke: '#00FF00' });

    const width = byId('shape-stroke-width');
    if (width.kind !== 'select') throw new Error('shape-stroke-width must be a select');
    width.onChange('12.34');
    expect(updateShape).toHaveBeenLastCalledWith({ strokeWidth: 12.3 });
    width.onChange('-5');
    expect(updateShape).toHaveBeenLastCalledWith({ strokeWidth: 0 });
    width.onChange('99');
    expect(updateShape).toHaveBeenLastCalledWith({ strokeWidth: 24 });
    expect(width.fromDraft?.('abc')).toBe('1');

    const rotate = byId('shape-rotate');
    if (rotate.kind !== 'select') throw new Error('shape-rotate must be a select');
    rotate.onChange('370');
    expect(updateShape).toHaveBeenLastCalledWith({ rotation: 10 });
    rotate.onChange('-45');
    expect(updateShape).toHaveBeenLastCalledWith({ rotation: 315 });
    expect(rotate.fromDraft?.('abc')).toBe('0');

    // Shape text is edited in place by double-clicking the shape; the ribbon has no text content field
    expect(items.some((entry) => entry.id === 'shape-text')).toBe(false);
  });

  it('styles shape text from the ribbon without a text content field', () => {
    const updateShape = vi.fn();
    const items = shapeItems(makeCtx({ selectedShape: shape, updateShape }));
    const byId = (id: string) => {
      const item = items.find((entry) => entry.id === id);
      if (!item) throw new Error(`${id} missing`);
      return item;
    };

    const size = byId('font-size');
    if (size.kind !== 'select') throw new Error('font-size must be a select');
    expect(size.value).toBe('14');
    expect(size.editable).toBe(true);
    size.onChange('18');
    expect(updateShape).toHaveBeenLastCalledWith({ textSize: 18 });
    size.onChange('0');
    expect(updateShape).toHaveBeenCalledTimes(1);
    expect(size.fromDraft?.('abc')).toBe('14');
    expect(size.fromDraft?.('999')).toBe('400');

    const color = byId('color');
    if (color.kind !== 'color') throw new Error('color must be a color');
    // Icon-only button with tooltip; the dynamic colour bar under the A shows the current colour
    expect(color.size).toBe('small');
    color.onPick('#112233');
    expect(updateShape).toHaveBeenLastCalledWith({ textColor: '#112233' });

    const bold = byId('bold');
    if (bold.kind !== 'toggle') throw new Error('bold must be a toggle');
    expect(bold.active).toBe(false);
    bold.onSelect();
    expect(updateShape).toHaveBeenLastCalledWith({ textBold: true });

    const italic = byId('italic');
    if (italic.kind !== 'toggle') throw new Error('italic must be a toggle');
    italic.onSelect();
    expect(updateShape).toHaveBeenLastCalledWith({ textItalic: true });

    const underline = byId('underline');
    if (underline.kind !== 'toggle') throw new Error('underline must be a toggle');
    underline.onSelect();
    expect(updateShape).toHaveBeenLastCalledWith({ textUnderline: true });

    const strike = byId('strike');
    if (strike.kind !== 'toggle') throw new Error('strike must be a toggle');
    expect(strike.active).toBe(false);
    strike.onSelect();
    expect(updateShape).toHaveBeenLastCalledWith({ textStrike: true });

    const alignCenter = byId('align-center');
    if (alignCenter.kind !== 'toggle') throw new Error('align-center must be a toggle');
    expect(alignCenter.active).toBe(true);
    const alignRight = byId('align-right');
    if (alignRight.kind !== 'toggle') throw new Error('align-right must be a toggle');
    alignRight.onSelect();
    expect(updateShape).toHaveBeenLastCalledWith({ textAlign: 'right' });
    const alignLeft = byId('align-left');
    if (alignLeft.kind !== 'toggle') throw new Error('align-left must be a toggle');
    alignLeft.onSelect();
    expect(updateShape).toHaveBeenLastCalledWith({ textAlign: 'left' });
  });

  it('wires bring-front, send-back and delete to the shape actions', () => {
    const bringShapeFront = vi.fn();
    const sendShapeBack = vi.fn();
    const removeShape = vi.fn();
    const items = shapeItems(
      makeCtx({ selectedShape: shape, bringShapeFront, sendShapeBack, removeShape }),
    );
    const press = (id: string) => {
      const item = items.find((entry) => entry.id === id);
      if (item?.kind !== 'button') throw new Error(`${id} must be a button`);
      item.onSelect();
    };

    press('shape-bring-front');
    press('shape-send-back');
    press('shape-remove');
    expect(bringShapeFront).toHaveBeenCalledTimes(1);
    expect(sendShapeBack).toHaveBeenCalledTimes(1);
    expect(removeShape).toHaveBeenCalledTimes(1);
  });
});

describe('sheet contextual chart format tab', () => {
  const chart = (overrides: Partial<ChartConfig> = {}): ChartConfig => ({
    id: 'chart-1',
    type: 'bar',
    range: { startRow: 0, startColumn: 0, endRow: 2, endColumn: 1 },
    x: 40,
    y: 40,
    width: 360,
    height: 240,
    ...overrides,
  });

  const data = (seriesCount = 2): ChartData => ({
    categories: ['A', 'B'],
    series: Array.from({ length: seriesCount }, (_, index) => ({
      name: `S${index + 1}`,
      data: [1, 2],
    })),
    rangeLabel: 'A1:B3',
  });

  const chartItems = (ctx: SheetRibbonContext): RibbonItem[] =>
    allItems(buildSheetRibbonTabs(ctx).filter((tab) => tab.id === 'chart-format'));

  const itemById = (items: RibbonItem[], id: string): RibbonItem => {
    const item = items.find((entry) => entry.id === id);
    if (!item) throw new Error(`${id} missing`);
    return item;
  };

  it('is absent without a selection and appended after the seven base tabs when selected', () => {
    expect(buildSheetRibbonTabs(makeCtx()).some((tab) => tab.id === 'chart-format')).toBe(false);

    const tabs = buildSheetRibbonTabs(makeCtx({ selectedChart: chart(), chartData: data() }));
    expect(tabs.map((tab) => tab.id)).toEqual([
      'home',
      'insert',
      'layout',
      'formulas',
      'data',
      'review',
      'view',
      'chart-format',
    ]);
    expect(tabs[tabs.length - 1]?.label).toBe('tools.sheet.chartSettings');
    expect(tabs[tabs.length - 1]?.groups.map((group) => group.id)).toEqual([
      'chart-type',
      'chart-data',
      'chart-text',
      'chart-axis',
      'chart-labels',
      'chart-actions',
    ]);
  });

  it('wires chart type, range, selection, title, legend, axes, labels and gridlines', () => {
    const updateChart = vi.fn();
    const pickChartRange = vi.fn();
    const items = chartItems(
      makeCtx({
        selectedChart: chart({
          title: '旧标题',
          legend: 'right',
          axisTitles: { x: '月份', y: '销量' },
        }),
        chartData: data(2),
        updateChart,
        pickChartRange,
      }),
    );

    const type = itemById(items, 'type');
    if (type.kind !== 'select') throw new Error('type must be a select');
    expect(type.value).toBe('bar');
    expect(type.options.map((option) => option.value)).toEqual([
      'bar',
      'line',
      'area',
      'pie',
      'scatter',
      'radar',
      'combo',
    ]);
    type.onChange('line');
    expect(updateChart).toHaveBeenLastCalledWith({ type: 'line' });

    const range = itemById(items, 'range');
    if (range.kind !== 'select') throw new Error('range must be a select');
    expect(range.editable).toBe(true);
    expect(range.value).toBe('A1:B3');
    expect(range.fromDraft?.('nope')).toBe('A1:B3');
    expect(range.fromDraft?.('b2:c4')).toBe('b2:c4');
    range.onChange('b2:c4');
    expect(updateChart).toHaveBeenLastCalledWith({
      range: { startRow: 1, startColumn: 1, endRow: 3, endColumn: 2 },
    });

    const useSelection = itemById(items, 'use-selection');
    if (useSelection.kind !== 'button') throw new Error('use-selection must be a button');
    useSelection.onSelect();
    expect(pickChartRange).toHaveBeenCalledTimes(1);

    const title = itemById(items, 'title');
    if (title.kind !== 'select') throw new Error('title must be a select');
    expect(title.value).toBe('旧标题');
    title.onChange('新标题');
    expect(updateChart).toHaveBeenLastCalledWith({ title: '新标题' });
    title.onChange('   ');
    expect(updateChart).toHaveBeenLastCalledWith({ title: undefined });

    const legend = itemById(items, 'legend');
    if (legend.kind !== 'select') throw new Error('legend must be a select');
    expect(legend.value).toBe('right');
    expect(legend.options.map((option) => option.value)).toEqual([
      'none',
      'top',
      'right',
      'bottom',
      'left',
    ]);
    legend.onChange('top');
    expect(updateChart).toHaveBeenLastCalledWith({ legend: 'top' });

    const axisX = itemById(items, 'axis-x');
    if (axisX.kind !== 'select') throw new Error('axis-x must be a select');
    expect(axisX.value).toBe('月份');
    axisX.onChange('');
    expect(updateChart).toHaveBeenLastCalledWith({ axisTitles: { y: '销量' } });

    const onlyY = chartItems(
      makeCtx({
        selectedChart: chart({ axisTitles: { y: '销量' } }),
        chartData: data(1),
        updateChart,
      }),
    );
    const axisY = itemById(onlyY, 'axis-y');
    if (axisY.kind !== 'select') throw new Error('axis-y must be a select');
    axisY.onChange('');
    expect(updateChart).toHaveBeenLastCalledWith({ axisTitles: undefined });

    const secondary = itemById(items, 'secondary');
    if (secondary.kind !== 'toggle') throw new Error('secondary must be a toggle');
    expect(secondary.active).toBe(false);
    secondary.onSelect();
    expect(updateChart).toHaveBeenLastCalledWith({ secondary: true });

    const dataLabels = itemById(items, 'data-labels');
    if (dataLabels.kind !== 'toggle') throw new Error('data-labels must be a toggle');
    expect(dataLabels.active).toBe(false);
    dataLabels.onSelect();
    expect(updateChart).toHaveBeenLastCalledWith({ dataLabels: true });

    const gridlines = itemById(items, 'gridlines');
    if (gridlines.kind !== 'toggle') throw new Error('gridlines must be a toggle');
    expect(gridlines.active).toBe(true);
    gridlines.onSelect();
    expect(updateChart).toHaveBeenLastCalledWith({ showGridlines: false });
  });

  it('reflects active formatting toggles and hides inapplicable options', () => {
    const updateChart = vi.fn();
    const active = chartItems(
      makeCtx({
        selectedChart: chart({
          type: 'line',
          secondary: true,
          dataLabels: true,
          showGridlines: false,
        }),
        chartData: data(2),
        updateChart,
      }),
    );
    const secondary = itemById(active, 'secondary');
    if (secondary.kind !== 'toggle') throw new Error('secondary must be a toggle');
    expect(secondary.active).toBe(true);
    secondary.onSelect();
    expect(updateChart).toHaveBeenLastCalledWith({ secondary: false });

    const labels = itemById(active, 'data-labels');
    if (labels.kind !== 'toggle') throw new Error('data-labels must be a toggle');
    expect(labels.active).toBe(true);
    labels.onSelect();
    expect(updateChart).toHaveBeenLastCalledWith({ dataLabels: false });

    const gridlines = itemById(active, 'gridlines');
    if (gridlines.kind !== 'toggle') throw new Error('gridlines must be a toggle');
    expect(gridlines.active).toBe(false);
    gridlines.onSelect();
    expect(updateChart).toHaveBeenLastCalledWith({ showGridlines: true });

    // Pie charts have no axes and no gridlines toggle
    const pie = chartItems(
      makeCtx({ selectedChart: chart({ type: 'pie' }), chartData: data(2), updateChart }),
    );
    expect(pie.some((item) => item.id === 'gridlines')).toBe(false);
    expect(pie.some((item) => item.id === 'axis-x')).toBe(false);
    expect(pie.some((item) => item.id === 'secondary')).toBe(false);

    // A single series cannot use a secondary axis; radar charts have no axis title inputs
    const single = chartItems(
      makeCtx({ selectedChart: chart({ type: 'bar' }), chartData: data(1), updateChart }),
    );
    expect(single.some((item) => item.id === 'axis-x')).toBe(true);
    expect(single.some((item) => item.id === 'secondary')).toBe(false);
    const radar = chartItems(
      makeCtx({ selectedChart: chart({ type: 'radar' }), chartData: data(2), updateChart }),
    );
    expect(radar.some((item) => item.id === 'axis-x')).toBe(false);
    expect(radar.some((item) => item.id === 'gridlines')).toBe(true);
  });

  it('wires export and remove actions', () => {
    const exportChart = vi.fn();
    const removeChart = vi.fn();
    const items = chartItems(
      makeCtx({
        selectedChart: chart(),
        chartData: data(),
        exportChart,
        removeChart,
      }),
    );
    const exportPng = itemById(items, 'export-png');
    if (exportPng.kind !== 'button') throw new Error('export-png must be a button');
    exportPng.onSelect();
    expect(exportChart).toHaveBeenCalledTimes(1);

    const remove = itemById(items, 'remove');
    if (remove.kind !== 'button') throw new Error('remove must be a button');
    remove.onSelect();
    expect(removeChart).toHaveBeenCalledTimes(1);
  });
});

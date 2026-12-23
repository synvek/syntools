import { describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import type { RibbonItem, RibbonSelectItem, RibbonTab } from '@/core/components/ribbon/types';
import { DEFAULT_EDGE_STYLE } from './model/types';
import {
  buildFlowchartRibbonTabs,
  type FlowchartRibbonActions,
  type FlowchartRibbonInput,
  type FlowchartRibbonState,
} from './ribbonTabs';

/** Labels come back as key names without the `tools.flowchart.` prefix, which is easy to assert */
const t = ((key: string) => key.replace('tools.flowchart.', '')) as unknown as TFunction;

function makeActions(overrides: Partial<FlowchartRibbonActions> = {}): FlowchartRibbonActions {
  return {
    onTemplates: vi.fn(),
    onAutoLayout: vi.fn(),
    onCut: vi.fn(),
    onPaste: vi.fn(),
    onDuplicate: vi.fn(),
    onDelete: vi.fn(),
    toggleTheme: vi.fn(),
    setGridEnabled: vi.fn(),
    setGridSize: vi.fn(),
    setAlignTolerance: vi.fn(),
    setGridStyle: vi.fn(),
    setLayoutDirection: vi.fn(),
    setLayoutDensity: vi.fn(),
    setPaperPreset: vi.fn(),
    setCanvasBackground: vi.fn(),
    setWheelMode: vi.fn(),
    setRulersVisible: vi.fn(),
    align: vi.fn(),
    distribute: vi.fn(),
    uniformSize: vi.fn(),
    snapSelectionToGrid: vi.fn(),
    layerOp: vi.fn(),
    group: vi.fn(),
    ungroup: vi.fn(),
    rotate: vi.fn(),
    flip: vi.fn(),
    toggleLock: vi.fn(),
    toggleVisible: vi.fn(),
    applyEdge: vi.fn(),
    applyRelationPreset: vi.fn(),
    toggleTextFlag: vi.fn(),
    setTextSize: vi.fn(),
    setTextColor: vi.fn(),
    ...overrides,
  };
}

function makeState(overrides: Partial<FlowchartRibbonState> = {}): FlowchartRibbonState {
  return {
    layoutDirection: 'TB',
    layoutDensity: 'normal',
    gridEnabled: true,
    gridSize: 20,
    alignTolerance: 6,
    gridStyle: 'dots',
    pageSizeKey: 'none',
    wheelMode: 'pan',
    canvasBackground: '#ffffff',
    rulersVisible: false,
    edge: DEFAULT_EDGE_STYLE,
    selectedNodeCount: 0,
    allLocked: false,
    allHidden: false,
    themeOpen: false,
    text: {
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      size: 13,
      color: '#2563EB',
      editing: false,
    },
    ...overrides,
  };
}

function makeInput(overrides: Partial<FlowchartRibbonInput> = {}): FlowchartRibbonInput {
  return {
    t,
    state: makeState(),
    actions: makeActions(),
    ...overrides,
  };
}

function allItems(tabs: RibbonTab[]): RibbonItem[] {
  return tabs.flatMap((tab) =>
    tab.groups.flatMap((group) => (group.rows ? group.rows.flat() : group.items)),
  );
}

function findItem(tabs: RibbonTab[], groupId: string, itemId: string): RibbonItem {
  const group = tabs.flatMap((tab) => tab.groups).find((candidate) => candidate.id === groupId);
  if (!group) throw new Error(`missing group ${groupId}`);
  const item = (group.rows ? group.rows.flat() : group.items).find(
    (candidate) => candidate.id === itemId,
  );
  if (!item) throw new Error(`missing item ${groupId}/${itemId}`);
  return item;
}

function findSelect(tabs: RibbonTab[], groupId: string, itemId: string): RibbonSelectItem {
  const item = findItem(tabs, groupId, itemId);
  if (item.kind !== 'select') throw new Error(`${groupId}/${itemId} is not a select`);
  return item;
}

function fire(tabs: RibbonTab[], groupId: string, itemId: string): void {
  const item = findItem(tabs, groupId, itemId);
  if (item.kind === 'button' || item.kind === 'toggle') {
    item.onSelect();
    return;
  }
  throw new Error(`${groupId}/${itemId} is not a click command`);
}

describe('buildFlowchartRibbonTabs — 结构', () => {
  const tabs = buildFlowchartRibbonTabs(makeInput());

  it('只暴露 开始 / 排列 / 视图 三个标签，连线命令并入开始', () => {
    expect(tabs.map((tab) => tab.id)).toEqual(['home', 'arrange', 'view']);
    expect(tabs.map((tab) => tab.label)).toEqual([
      'ribbon.tab.home',
      'ribbon.tab.arrange',
      'ribbon.tab.view',
    ]);
    expect(tabs[0]!.groups.map((group) => group.id)).toEqual([
      'edit',
      'font',
      'templates',
      'layout',
      'edge-line',
      'edge-arrow',
      'edge-relation',
    ]);
  });

  it('开始选项卡的编辑分组包含剪切与粘贴按钮，四个按钮都只显示图标', () => {
    const edit = tabs[0]!.groups.find((group) => group.id === 'edit');
    expect(edit?.items.map((entry) => entry.id)).toEqual(['cut', 'paste', 'duplicate', 'delete']);
    expect(findItem(tabs, 'edit', 'cut').label).toBe('cut');
    expect(findItem(tabs, 'edit', 'paste').label).toBe('paste');
    for (const id of ['cut', 'paste', 'duplicate', 'delete']) {
      expect(findItem(tabs, 'edit', id).size).toBe('small');
    }
  });

  it('下拉框选项保留图形+文字，选择后按控件用途只显示图形或只显示文字', () => {
    const selects = allItems(tabs).filter(
      (entry): entry is RibbonSelectItem => entry.kind === 'select',
    );
    expect(selects.length).toBeGreaterThan(0);
    for (const entry of selects) {
      expect(entry.options.length).toBeGreaterThan(0);
      for (const option of entry.options) {
        expect(option.visual).toBeTruthy();
      }
    }
    const visualOnly = [
      ['layout', 'layout-direction'],
      ['layout', 'layout-density'],
      ['edge-line', 'edge-type'],
      ['edge-line', 'edge-dash'],
      ['edge-line', 'edge-jump'],
      ['edge-arrow', 'start-arrow'],
      ['edge-arrow', 'end-arrow'],
      ['grid', 'grid-style'],
      ['canvas', 'canvas-background'],
      ['canvas', 'wheel-mode'],
    ] as const;
    for (const [groupId, itemId] of visualOnly) {
      expect(findSelect(tabs, groupId, itemId).trigger).toBe('visual');
    }
    const labelOnly = [
      ['edge-line', 'stroke-width'],
      ['edge-relation', 'relation-preset'],
      ['grid', 'grid-size'],
      ['grid', 'align-tolerance'],
      ['canvas', 'paper-size'],
    ] as const;
    for (const [groupId, itemId] of labelOnly) {
      expect(findSelect(tabs, groupId, itemId).trigger).toBe('label');
    }
    // The one-shot preset picker shows its action label, not a leading pictogram
    expect(findSelect(tabs, 'edge-relation', 'relation-preset').leading).toBeUndefined();
  });

  it('标签、分组、命令的 id 都唯一', () => {
    expect(new Set(tabs.map((tab) => tab.id)).size).toBe(tabs.length);

    const groupIds = tabs.flatMap((tab) => tab.groups.map((group) => group.id));
    expect(new Set(groupIds).size).toBe(groupIds.length);

    const itemIds = allItems(tabs).map((item) => item.id);
    expect(new Set(itemIds).size).toBe(itemIds.length);
  });

  it('每个分组和命令都有非空文案', () => {
    for (const tab of tabs) {
      expect(tab.label.length).toBeGreaterThan(0);
      for (const group of tab.groups) {
        expect(group.label.length).toBeGreaterThan(0);
        const items = group.rows ? group.rows.flat() : group.items;
        expect(items.length).toBeGreaterThan(0);
        for (const item of items) expect(item.label.length).toBeGreaterThan(0);
      }
    }
  });

  it('保留旧工具栏的 data-testid，便于已有 e2e 继续定位', () => {
    const testIds = allItems(tabs)
      .map((item) => item.testId)
      .filter((id): id is string => Boolean(id));
    expect(testIds).toEqual(
      expect.arrayContaining([
        'flowchart-layout-direction',
        'flowchart-layout-density',
        'flowchart-grid-toggle',
        'flowchart-grid-size',
        'flowchart-align-tolerance',
        'flowchart-paper-size',
        'flowchart-wheel-mode',
        'flowchart-grid-style',
        'flowchart-canvas-bg',
        'flowchart-rulers-toggle',
        'flowchart-uniform-size',
        'flowchart-snap-selection-grid',
        'flowchart-tb-rotate-ccw',
        'flowchart-tb-rotate-cw',
        'flowchart-tb-flip-h',
        'flowchart-tb-flip-v',
        'flowchart-edge-jump',
        'flowchart-relation-preset',
        'flowchart-theme-toggle',
      ]),
    );
  });
});

describe('buildFlowchartRibbonTabs — 命令接线', () => {
  it('下拉框与开关把值回写到 store 动作', () => {
    const actions = makeActions();
    const tabs = buildFlowchartRibbonTabs(makeInput({ actions }));

    findSelect(tabs, 'layout', 'layout-direction').onChange('LR');
    expect(actions.setLayoutDirection).toHaveBeenCalledWith('LR');
    findSelect(tabs, 'layout', 'layout-density').onChange('loose');
    expect(actions.setLayoutDensity).toHaveBeenCalledWith('loose');
    findSelect(tabs, 'grid', 'grid-size').onChange('25');
    expect(actions.setGridSize).toHaveBeenCalledWith(25);
    findSelect(tabs, 'grid', 'grid-style').onChange('lines');
    expect(actions.setGridStyle).toHaveBeenCalledWith('lines');
    findSelect(tabs, 'canvas', 'paper-size').onChange('a4l');
    expect(actions.setPaperPreset).toHaveBeenCalledWith('a4l');
    findSelect(tabs, 'canvas', 'wheel-mode').onChange('zoom');
    expect(actions.setWheelMode).toHaveBeenCalledWith('zoom');
    findSelect(tabs, 'canvas', 'canvas-background').onChange('transparent');
    expect(actions.setCanvasBackground).toHaveBeenCalledWith('transparent');

    fire(tabs, 'edit', 'cut');
    expect(actions.onCut).toHaveBeenCalledTimes(1);
    fire(tabs, 'edit', 'paste');
    expect(actions.onPaste).toHaveBeenCalledTimes(1);
    fire(tabs, 'grid', 'grid-snap');
    expect(actions.setGridEnabled).toHaveBeenCalledWith(false);
    fire(tabs, 'canvas', 'rulers');
    expect(actions.setRulersVisible).toHaveBeenCalledWith(true);
  });

  it('选中态驱动开关按钮的 aria-pressed 与禁用条件', () => {
    const tabs = buildFlowchartRibbonTabs(
      makeInput({ state: makeState({ gridEnabled: false, rulersVisible: true }) }),
    );
    const grid = findItem(tabs, 'grid', 'grid-snap');
    expect(grid.kind).toBe('toggle');
    if (grid.kind === 'toggle') expect(grid.active).toBe(false);
    const rulers = findItem(tabs, 'canvas', 'rulers');
    if (rulers.kind === 'toggle') expect(rulers.active).toBe(true);

    // Selection-dependent commands stay disabled without a selection
    for (const [group, id] of [
      ['transform', 'rotate-ccw'],
      ['transform', 'flip-h'],
      ['lock', 'toggle-lock'],
    ] as const) {
      const item = findItem(tabs, group, id);
      expect(item.disabled).toBe(true);
    }
    const snap = findItem(tabs, 'distribute', 'snap-selection-grid');
    expect(snap.disabled).toBe(true);

    const selectedTabs = buildFlowchartRibbonTabs(
      makeInput({ state: makeState({ selectedNodeCount: 2 }) }),
    );
    expect(findItem(selectedTabs, 'transform', 'rotate-ccw').disabled).toBe(false);
    expect(findItem(selectedTabs, 'transform', 'flip-h').disabled).toBe(false);
    expect(findItem(selectedTabs, 'lock', 'toggle-lock').disabled).toBe(false);
    expect(findItem(selectedTabs, 'distribute', 'uniform-size').disabled).toBe(false);
    expect(findItem(selectedTabs, 'distribute', 'snap-selection-grid').disabled).toBe(false);
  });

  it('连线样式读取选中边并应用到选中边', () => {
    const actions = makeActions();
    const state = makeState({
      selectedNodeCount: 0,
      edge: { ...DEFAULT_EDGE_STYLE, dash: 'dashed', startArrow: 'arrow' },
    });
    const tabs = buildFlowchartRibbonTabs(makeInput({ state, actions }));

    expect(findSelect(tabs, 'edge-line', 'edge-type').value).toBe(DEFAULT_EDGE_STYLE.type);
    expect(findSelect(tabs, 'edge-line', 'stroke-width').value).toBe(
      String(DEFAULT_EDGE_STYLE.strokeWidth),
    );
    expect(findSelect(tabs, 'edge-line', 'edge-dash').value).toBe('dashed');
    expect(findSelect(tabs, 'edge-arrow', 'start-arrow').value).toBe('arrow');
    expect(findSelect(tabs, 'edge-arrow', 'end-arrow').value).toBe(DEFAULT_EDGE_STYLE.endArrow);

    findSelect(tabs, 'edge-arrow', 'start-arrow').onChange('arrowclosed');
    expect(actions.applyEdge).toHaveBeenCalledWith({ startArrow: 'arrowclosed' });
    findSelect(tabs, 'edge-line', 'edge-dash').onChange('dotted');
    expect(actions.applyEdge).toHaveBeenCalledWith({ dash: 'dotted' });
    findSelect(tabs, 'edge-relation', 'relation-preset').onChange('generalization');
    expect(actions.applyRelationPreset).toHaveBeenCalledWith('generalization');
  });

  it('主题画廊作为模板分组的浮层挂在分组上', () => {
    const overlay = <div data-testid="theme-overlay" />;
    const tabs = buildFlowchartRibbonTabs(makeInput({ themeOverlay: overlay }));
    const group = tabs[0]!.groups.find((candidate) => candidate.id === 'templates');
    expect(group?.overlay).toBe(overlay);

    const openTabs = buildFlowchartRibbonTabs(makeInput({ state: makeState({ themeOpen: true }) }));
    const theme = findItem(openTabs, 'templates', 'theme');
    if (theme.kind === 'toggle') expect(theme.active).toBe(true);
  });

  it('字体分组提供字号、颜色与富文本开关并回写动作', () => {
    const actions = makeActions();
    const tabs = buildFlowchartRibbonTabs(makeInput({ actions }));
    const font = tabs[0]!.groups.find((group) => group.id === 'font');
    expect(font?.rows?.flat().map((entry) => entry.id)).toEqual([
      'font-size',
      'text-color',
      'bold',
      'italic',
      'underline',
      'strike',
    ]);
    findSelect(tabs, 'font', 'font-size').onChange('20');
    expect(actions.setTextSize).toHaveBeenCalledWith(20);
    const color = findItem(tabs, 'font', 'text-color');
    if (color.kind === 'color') {
      // Icon-only button with tooltip; the dynamic colour bar under the glyph is still rendered
      expect(color.size).toBe('small');
      color.onPick('#ff0000');
    }
    expect(actions.setTextColor).toHaveBeenCalledWith('#ff0000');
    fire(tabs, 'font', 'bold');
    expect(actions.toggleTextFlag).toHaveBeenCalledWith('bold');
    fire(tabs, 'font', 'underline');
    expect(actions.toggleTextFlag).toHaveBeenCalledWith('underline');
    fire(tabs, 'font', 'strike');
    expect(actions.toggleTextFlag).toHaveBeenCalledWith('strike');

    // Without a selected node or active editor the group is disabled
    expect(findItem(tabs, 'font', 'bold').disabled).toBe(true);
    const editingTabs = buildFlowchartRibbonTabs(
      makeInput({
        state: makeState({
          selectedNodeCount: 0,
          text: { ...makeState().text, editing: true, bold: true, size: 20, color: '#ff0000' },
        }),
      }),
    );
    expect(findItem(editingTabs, 'font', 'bold').disabled).toBe(false);
    const bold = findItem(editingTabs, 'font', 'bold');
    if (bold.kind === 'toggle') expect(bold.active).toBe(true);
    expect(findSelect(editingTabs, 'font', 'font-size').value).toBe('20');
  });
});

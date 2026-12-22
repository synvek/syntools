import { useCallback, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { RichTextFlag, RichTextStyle } from '@/core/richText/runs';
import { getInlineRichTextSession } from '@/core/richText/inlineSession';
import { useInlineRichTextSessionVersion } from '@/core/richText/useInlineSession';
import { Ribbon } from '@/core/components/ribbon/Ribbon';
import type { EditorMenu } from '@/core/components/editorChrome';
import { RIBBON_ICON_BUTTON } from '@/core/components/ribbon/ribbonTheme';
import { RibbonIcon } from '@/core/components/ribbon/ribbonIcons';
import {
  alignSelected,
  applyUniformSize,
  cutSelection,
  distributeSelected,
  flipSelected,
  groupSelected,
  layerOp,
  pasteClipboard,
  patchSelectedEdgeStyle,
  rotateSelected,
  snapSelectedToGrid,
  toggleHidden,
  toggleLocked,
  ungroupSelected,
} from '../flowOps';
import type { LayoutDensity, LayoutDirection } from '../layout';
import { normalizeEdgeStyle } from '../ops';
import { DEFAULT_STYLE } from '../core';
import { nodeStylePatchFromRich } from '../model/richText';
import {
  EDGE_RELATION_PRESETS,
  PAPER_PRESETS,
  type FlowEdgeStyle,
  type GridStyle,
  type WheelMode,
} from '../model/types';
import { useFlowStore } from '../store';
import {
  buildFlowchartRibbonTabs,
  type FlowchartRibbonActions,
  type FlowchartRibbonState,
  type FlowchartTextFormatState,
} from '../ribbonTabs';
import { ThemePanel } from './ThemePanel';

export interface FlowchartRibbonProps {
  onTemplates: () => void;
  onShortcutHelp: () => void;
  onAutoLayout: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** Document chrome (save state, clear, import/export, title, new, present) in the tab strip */
  headerRight?: ReactNode;
  /** File-level commands not shown on a tab (new / clear / shortcut help) */
  menu?: EditorMenu;
  onCollapsedChange?: (collapsed: boolean) => void;
}

/**
 * The flowchart ribbon: shared Office-style tabs on top of the diagram canvas.
 *
 * All commands are described as data in `ribbonTabs.ts`; this component only subscribes to the
 * store, forwards actions, and owns the theme gallery's open state (the one state only a
 * component can hold). Quick access carries undo / redo / shortcut help, matching the word
 * processor and spreadsheet.
 */
export function FlowchartRibbon({
  onTemplates,
  onShortcutHelp,
  onAutoLayout,
  onUndo,
  onRedo,
  onDuplicate,
  onDelete,
  canUndo,
  canRedo,
  headerRight,
  menu,
  onCollapsedChange,
}: FlowchartRibbonProps) {
  const { t } = useTranslation();
  // Re-render whenever the active inline rich-text session changes selection/style so the text buttons stay in sync
  useInlineRichTextSessionVersion();
  const inlineSession = getInlineRichTextSession();
  const [themeOpen, setThemeOpen] = useState(false);
  const toggleTheme = useCallback(() => setThemeOpen((value) => !value), []);
  const closeTheme = useCallback(() => setThemeOpen(false), []);

  const nodes = useFlowStore((s) => s.nodes);
  const edges = useFlowStore((s) => s.edges);
  const selectedEdges = useFlowStore((s) => s.selectedEdges);
  const selectedNodes = useFlowStore((s) => s.selectedNodes);
  const gridEnabled = useFlowStore((s) => s.gridEnabled);
  const gridSize = useFlowStore((s) => s.gridSize);
  const layoutDirection = useFlowStore((s) => s.layoutDirection);
  const layoutDensity = useFlowStore((s) => s.layoutDensity);
  const alignTolerance = useFlowStore((s) => s.alignTolerance);
  const pageSize = useFlowStore((s) => s.pageSize);
  const wheelMode = useFlowStore((s) => s.wheelMode);
  const gridStyle = useFlowStore((s) => s.gridStyle);
  const canvasBackground = useFlowStore((s) => s.canvasBackground);
  const rulersVisible = useFlowStore((s) => s.rulersVisible);
  const defaultEdge = useFlowStore((s) => s.defaultEdge);

  const pageSizeKey = !pageSize
    ? 'none'
    : (PAPER_PRESETS.find((p) => p.width === pageSize.width && p.height === pageSize.height)?.id ??
      'custom');

  // Lock/hide state of the selected nodes (for icon toggling)
  const selNodes = nodes.filter((n) => selectedNodes.includes(n.id));
  const allLocked = selNodes.length > 0 && selNodes.every((n) => n.draggable === false);
  const allHidden = selNodes.length > 0 && selNodes.every((n) => n.hidden === true);

  // Text formatting: live inline selection while editing, otherwise the selected node's base style
  const activeNodeStyle = selNodes[0]?.data.style;
  const sessionFlags = inlineSession?.queryFlags() ?? null;
  const sessionStyle = inlineSession?.queryStyle() ?? null;
  const textState: FlowchartTextFormatState = {
    bold: sessionFlags ? sessionFlags.bold : activeNodeStyle?.bold === true,
    italic: sessionFlags ? sessionFlags.italic : activeNodeStyle?.italic === true,
    underline: sessionFlags ? sessionFlags.underline : activeNodeStyle?.underline === true,
    strike: sessionFlags ? sessionFlags.strike : activeNodeStyle?.strike === true,
    size: sessionStyle?.size ?? activeNodeStyle?.fontSize ?? DEFAULT_STYLE.fontSize,
    color: sessionStyle?.color ?? activeNodeStyle?.textColor ?? activeNodeStyle?.stroke ?? null,
    editing: inlineSession !== null,
  };

  /** Format the live inline selection when editing, otherwise apply to every selected node label */
  const applyTextStyle = (patch: RichTextStyle) => {
    const session = getInlineRichTextSession();
    if (session) {
      session.applyStyle(patch);
      return;
    }
    const stylePatch = nodeStylePatchFromRich(patch);
    if (Object.keys(stylePatch).length === 0) return;
    useFlowStore.getState().patchSelected({ style: stylePatch }, true);
  };

  const toggleTextFlag = (flag: RichTextFlag) => {
    const session = getInlineRichTextSession();
    if (session) {
      session.toggleFlag(flag);
      return;
    }
    applyTextStyle({ [flag]: !textState[flag] });
  };

  const setTextSize = (size: number) => {
    const next = Math.min(400, Math.max(6, Math.round(size * 2) / 2));
    applyTextStyle({ size: next });
  };

  const setTextColor = (color: string) => {
    applyTextStyle({ color });
  };

  // Show the selected edge's style when an edge is selected, otherwise the default style
  const hasEdgeSel = selectedEdges.length > 0 && selectedNodes.length === 0;
  const selEdge = hasEdgeSel ? edges.find((e) => e.id === selectedEdges[0]) : undefined;
  const shown = selEdge
    ? normalizeEdgeStyle((selEdge.data as { style?: Partial<FlowEdgeStyle> } | undefined)?.style)
    : defaultEdge;

  /** Change edge style: update the default and apply it to the selected edges immediately */
  const applyEdge = (patch: Partial<FlowEdgeStyle>) => {
    const state = useFlowStore.getState();
    if (state.selectedEdges.length > 0 && state.selectedNodes.length === 0) {
      patchSelectedEdgeStyle(patch);
    }
    state.setDefaultEdge(patch);
  };

  const applyRelationPreset = (id: string) => {
    const preset = EDGE_RELATION_PRESETS.find((item) => item.id === id);
    if (preset) applyEdge(preset.patch);
  };

  const setPaperPreset = (id: string) => {
    const state = useFlowStore.getState();
    if (id === 'none') {
      state.setPageSize(undefined);
      return;
    }
    const preset = PAPER_PRESETS.find((item) => item.id === id);
    if (preset) state.setPageSize({ width: preset.width, height: preset.height });
  };

  const state: FlowchartRibbonState = {
    layoutDirection,
    layoutDensity,
    gridEnabled,
    gridSize,
    alignTolerance,
    gridStyle,
    pageSizeKey,
    wheelMode,
    canvasBackground,
    rulersVisible,
    edge: shown,
    selectedNodeCount: selectedNodes.length,
    allLocked,
    allHidden,
    themeOpen,
    text: textState,
  };

  const actions: FlowchartRibbonActions = {
    onTemplates,
    onAutoLayout,
    onCut: cutSelection,
    onPaste: pasteClipboard,
    onDuplicate,
    onDelete,
    toggleTheme,
    setGridEnabled: (enabled) => useFlowStore.getState().setGridEnabled(enabled),
    setGridSize: (size) => useFlowStore.getState().setGridSize(size),
    setAlignTolerance: (value) => useFlowStore.getState().setAlignTolerance(value),
    setGridStyle: (style: GridStyle) => useFlowStore.getState().setGridStyle(style),
    setLayoutDirection: (direction: LayoutDirection) =>
      useFlowStore.getState().setLayoutDirection(direction),
    setLayoutDensity: (density: LayoutDensity) => useFlowStore.getState().setLayoutDensity(density),
    setPaperPreset,
    setCanvasBackground: (value) => useFlowStore.getState().setCanvasBackground(value),
    setWheelMode: (mode: WheelMode) => useFlowStore.getState().setWheelMode(mode),
    setRulersVisible: (visible) => useFlowStore.getState().setRulersVisible(visible),
    align: alignSelected,
    distribute: distributeSelected,
    uniformSize: applyUniformSize,
    snapSelectionToGrid: snapSelectedToGrid,
    layerOp,
    group: groupSelected,
    ungroup: ungroupSelected,
    rotate: rotateSelected,
    flip: flipSelected,
    toggleLock: () => toggleLocked(useFlowStore.getState().selectedNodes),
    toggleVisible: () => toggleHidden(useFlowStore.getState().selectedNodes),
    applyEdge,
    applyRelationPreset,
    toggleTextFlag,
    setTextSize,
    setTextColor,
  };

  const tabs = buildFlowchartRibbonTabs({
    t,
    state,
    actions,
    themeOverlay: themeOpen ? <ThemePanel open onClose={closeTheme} /> : undefined,
  });

  const quickAccess = (
    <>
      <button
        type="button"
        aria-label={t('tools.flowchart.undo')}
        title={t('tools.flowchart.undo')}
        data-testid="ribbon-qat-undo"
        disabled={!canUndo}
        onClick={onUndo}
        className={`${RIBBON_ICON_BUTTON} disabled:cursor-not-allowed disabled:opacity-40`}
      >
        <RibbonIcon name="undo" className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        aria-label={t('tools.flowchart.redo')}
        title={t('tools.flowchart.redo')}
        data-testid="ribbon-qat-redo"
        disabled={!canRedo}
        onClick={onRedo}
        className={`${RIBBON_ICON_BUTTON} disabled:cursor-not-allowed disabled:opacity-40`}
      >
        <RibbonIcon name="redo" className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        aria-label={t('tools.flowchart.shortcutHelp')}
        title={t('tools.flowchart.shortcutHelp')}
        data-testid="flowchart-shortcut-help"
        onClick={onShortcutHelp}
        className={RIBBON_ICON_BUTTON}
      >
        <RibbonIcon name="help" className="h-3.5 w-3.5" />
      </button>
    </>
  );

  return (
    <Ribbon
      ariaLabel={t('tools.flowchart.ribbon.label')}
      tabs={tabs}
      accent="blue"
      menu={menu}
      quickAccess={quickAccess}
      headerRight={headerRight}
      collapseLabel={t('tools.flowchart.ribbon.collapse')}
      expandLabel={t('tools.flowchart.ribbon.expand')}
      moreLabel={t('common.more')}
      onActiveTabChange={closeTheme}
      onCollapsedChange={onCollapsedChange}
      testId="flowchart-ribbon"
    />
  );
}

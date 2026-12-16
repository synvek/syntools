import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Ribbon } from '@/core/components/ribbon/Ribbon';
import { RIBBON_ICON_BUTTON } from '@/core/components/ribbon/ribbonTheme';
import { RibbonIcon } from '@/core/components/ribbon/ribbonIcons';
import { useInlineRichTextSessionVersion } from '@/core/richText/useInlineSession';
import type { EditorMenu } from '@/core/components/editorChrome';
import {
  DEFAULT_BORDER,
  type BorderStyleId,
  type SheetFormatPatch,
  type SheetFormatState,
} from './sheetFormat';
import {
  buildSheetRibbonTabs,
  type SheetCommandContext,
  type SheetRibbonContext,
  type SheetRibbonHost,
} from './commands';
import type { SheetShapeConfig } from './shapes';
import type { ChartConfig, ChartData } from './charts';

const NOOP = () => undefined;
const CONTEXTUAL_TAB_IDS = new Set(['shape-format', 'chart-format']);

/** Everything the ribbon needs except the two pieces of live state it owns (`host` / `format`) */
export type RibbonBaseContext = Omit<SheetCommandContext, 'host' | 'format'>;

export interface SpreadsheetRibbonProps {
  ctx: RibbonBaseContext;
  host: SheetRibbonHost | null;

  /** 文件 / 编辑 / 插入 / 视图 menus, rendered as icon dropdowns on the strip */
  /** 工具库里没有的命令（新建 / 导入 / 导出 / 库 / 清空）收在一个 ⋯ 菜单里 */
  menu?: EditorMenu;
  /** Save state, protection badges, clear, title, new doc, present */
  headerRight?: ReactNode;
  /** Selected floating shape + its actions: drives the contextual 形状格式 tab */
  selectedShape?: SheetShapeConfig | null;
  onUpdateShape?: (patch: Partial<SheetShapeConfig>) => void;
  onRemoveShape?: () => void;
  onBringShapeFront?: () => void;
  onSendShapeBack?: () => void;
  /** Selected floating chart + its actions: drives the contextual 图表设置 tab */
  selectedChart?: ChartConfig | null;
  chartData?: ChartData | null;
  onUpdateChart?: (patch: Partial<ChartConfig>) => void;
  onPickChartRange?: () => void;
  onRemoveChart?: () => void;
  onExportChart?: () => void;
  /** Feeds the viewport height calculation: the ribbon changes the space above the canvas */
  onCollapsedChange?: (collapsed: boolean) => void;
}

/**
 * The spreadsheet ribbon: Office tabs on top, Univer's own toolbar gone.
 *
 * Responsibilities split cleanly — `commands.ts` knows *what* to do, `univer.ts` knows *how*, this file
 * glues them to React and owns the one piece of state that only a component can hold: the selection
 * format (subscribed, coalesced) plus the armed format painter.
 */
export function SpreadsheetRibbon({
  ctx,
  host,
  menu,
  headerRight,
  selectedShape = null,
  onUpdateShape,
  onRemoveShape,
  onBringShapeFront,
  onSendShapeBack,
  selectedChart = null,
  chartData = null,
  onUpdateChart,
  onPickChartRange,
  onRemoveChart,
  onExportChart,
  onCollapsedChange,
}: SpreadsheetRibbonProps) {
  const [format, setFormat] = useState<SheetFormatState | null>(null);
  const [painting, setPainting] = useState(false);
  const [painterSticky, setPainterSticky] = useState(false);
  /** Pending border weight / colour: chosen first, applied by the next border-preset click (P1-3) */
  const [borderStyle, setBorderStyle] = useState<BorderStyleId>(DEFAULT_BORDER.style);
  const [borderColor, setBorderColor] = useState(DEFAULT_BORDER.color);
  const painterRef = useRef<SheetFormatPatch | null>(null);
  /** Mirrors `painterSticky` for the selection callback, which closes over its first render */
  const painterStickyRef = useRef(false);
  /** Contextual 形状格式 tab activation mirrors Word: enter it on selection, leave to the last tab */
  const [activeTabId, setActiveTabId] = useState<string | undefined>(undefined);
  const lastBaseTabRef = useRef('home');
  const shapeSelected = Boolean(selectedShape);
  const chartSelected = Boolean(selectedChart);
  /** “更改形状” gallery of the contextual shape tab */
  const [shapeChangeOpen, setShapeChangeOpen] = useState(false);
  const toggleShapeChange = useCallback(() => setShapeChangeOpen((value) => !value), []);
  const selectedShapeId = selectedShape?.id ?? null;
  useEffect(() => {
    setShapeChangeOpen(false);
  }, [selectedShapeId]);
  const sessionVersion = useInlineRichTextSessionVersion();
  void sessionVersion;

  const readFormat = useCallback(() => {
    setFormat(host ? host.getFormatState() : null);
  }, [host]);

  /** Selection + mutation subscription: keeps every toggle in sync with the cells */
  useEffect(() => {
    if (!host) {
      setFormat(null);
      return;
    }
    readFormat();
    return host.onSelectionChange(() => {
      const patch = painterRef.current;
      if (patch) {
        // Format painter: the armed format lands on the next selection. The locked painter keeps
        // its snapshot and paints again; the one-shot painter disarms (like Office)
        host.applyFormat(patch);
        if (!painterStickyRef.current) {
          painterRef.current = null;
          setPainting(false);
        }
      }
      setFormat(host.getFormatState());
    });
  }, [host, readFormat]);

  const stopPainter = useCallback(() => {
    painterRef.current = null;
    painterStickyRef.current = false;
    setPainterSticky(false);
    setPainting(false);
  }, []);

  /**
   * Snapshot of everything the painter reproduces (P1-4). Number format, alignment and border used
   * to be dropped, which is why "copy the formatting" produced a different cell than the source.
   * A mixed selection has no single alignment to copy, so those keys are left out instead of being
   * guessed.
   */
  const armPainter = useCallback(() => {
    if (!format) return false;
    const patch: SheetFormatPatch = {
      bold: format.bold === true,
      italic: format.italic === true,
      underline: format.underline === true,
      strike: format.strike === true,
      fontFamily: format.fontFamily,
      fontSize: format.fontSize,
      color: format.color,
      fill: format.fill,
      wrap: format.wrap === true,
      numberFormat: format.numberFormat,
      border: format.border,
    };
    if (format.hAlign !== 'mixed') patch.hAlign = format.hAlign;
    if (format.vAlign !== 'mixed') patch.vAlign = format.vAlign;
    painterRef.current = patch;
    setPainting(true);
    return true;
  }, [format]);

  /** Ribbon split button: one click paints once, a second click cancels */
  const togglePainter = useCallback(() => {
    if (painting) {
      stopPainter();
      return;
    }
    if (armPainter()) {
      painterStickyRef.current = false;
      setPainterSticky(false);
    }
  }, [armPainter, painting, stopPainter]);

  /** Locked painter (Excel's double-click behaviour): stays armed after every painted selection */
  const lockPainter = useCallback(() => {
    if (painting && painterStickyRef.current) {
      stopPainter();
      return;
    }
    if (armPainter()) {
      painterStickyRef.current = true;
      setPainterSticky(true);
    }
  }, [armPainter, painting, stopPainter]);

  const handleActiveTabChange = useCallback((tabId: string): void => {
    setActiveTabId(tabId);
    if (!CONTEXTUAL_TAB_IDS.has(tabId)) lastBaseTabRef.current = tabId;
  }, []);

  useEffect(() => {
    setActiveTabId((current) => {
      if (shapeSelected) return 'shape-format';
      if (chartSelected) return 'chart-format';
      return CONTEXTUAL_TAB_IDS.has(current ?? '') ? lastBaseTabRef.current : current;
    });
  }, [shapeSelected, chartSelected]);

  const fullCtx = useMemo<SheetRibbonContext>(
    () => ({
      ...ctx,
      host,
      format,
      painterActive: painting,
      painterSticky,
      togglePainter,
      lockPainter,
      borderStyle,
      borderColor,
      setBorderStyle,
      setBorderColor,
      selectedShape,
      updateShape: onUpdateShape ?? NOOP,
      shapeChangeOpen,
      toggleShapeChange,
      removeShape: onRemoveShape ?? NOOP,
      bringShapeFront: onBringShapeFront ?? NOOP,
      sendShapeBack: onSendShapeBack ?? NOOP,
      selectedChart,
      chartData,
      updateChart: onUpdateChart ?? NOOP,
      pickChartRange: onPickChartRange ?? NOOP,
      removeChart: onRemoveChart ?? NOOP,
      exportChart: onExportChart ?? NOOP,
    }),
    [
      ctx,
      host,
      format,
      painting,
      painterSticky,
      togglePainter,
      lockPainter,
      borderStyle,
      borderColor,
      selectedShape,
      onUpdateShape,
      shapeChangeOpen,
      toggleShapeChange,
      onRemoveShape,
      onBringShapeFront,
      onSendShapeBack,
      selectedChart,
      chartData,
      onUpdateChart,
      onPickChartRange,
      onRemoveChart,
      onExportChart,
    ],
  );
  const tabs = useMemo(() => {
    void sessionVersion;
    return buildSheetRibbonTabs(fullCtx);
  }, [fullCtx, sessionVersion]);

  const { t } = ctx;
  // Save state lives in the title cluster on the right (next to the document name), so the quick
  // access bar only carries commands.
  const quickAccess = (
    <>
      <button
        type="button"
        aria-label={t('tools.sheet.undo')}
        title={t('tools.sheet.undo')}
        data-testid="ribbon-qat-undo"
        onClick={ctx.actions.undo}
        className={RIBBON_ICON_BUTTON}
      >
        <RibbonIcon name="undo" className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        aria-label={t('tools.sheet.redo')}
        title={t('tools.sheet.redo')}
        data-testid="ribbon-qat-redo"
        onClick={ctx.actions.redo}
        className={RIBBON_ICON_BUTTON}
      >
        <RibbonIcon name="redo" className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        aria-label={t('tools.sheet.print')}
        title={t('tools.sheet.print')}
        data-testid="ribbon-qat-print"
        onClick={ctx.actions.print}
        disabled={ctx.busy || ctx.cellCount === 0}
        className={`${RIBBON_ICON_BUTTON} disabled:cursor-not-allowed disabled:opacity-40`}
      >
        <RibbonIcon name="file" className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        aria-label={t('tools.sheet.exportXlsx')}
        title={t('tools.sheet.exportXlsx')}
        data-testid="ribbon-qat-export"
        onClick={ctx.actions.exportXlsx}
        disabled={ctx.busy || ctx.cellCount === 0}
        className={`${RIBBON_ICON_BUTTON} disabled:cursor-not-allowed disabled:opacity-40`}
      >
        <RibbonIcon name="download" className="h-3.5 w-3.5" />
      </button>
    </>
  );

  return (
    <Ribbon
      ariaLabel={t('tools.sheet.r.ribbonLabel')}
      tabs={tabs}
      activeTabId={activeTabId}
      onActiveTabChange={handleActiveTabChange}
      accent="green"
      menu={menu}
      quickAccess={quickAccess}
      headerRight={headerRight}
      collapseLabel={t('tools.sheet.r.collapse')}
      expandLabel={t('tools.sheet.r.expand')}
      moreLabel={t('common.more')}
      onCollapsedChange={onCollapsedChange}
      testId="sheet-ribbon"
      className="z-30"
    />
  );
}

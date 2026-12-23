import { createElement } from 'react';
import { editorMenuItem, type EditorMenu } from '@/core/components/editorChrome';
import { fontPreviewOptions } from '@/core/components/ribbon/ribbonPreviewOptions';
import { ShapeMenu } from '@/core/components/shape/ShapeMenu';
import type {
  RibbonGroup,
  RibbonItem,
  RibbonMenuItem,
  RibbonTab,
} from '@/core/components/ribbon/types';
import {
  applyInlineRichTextStyle,
  getInlineRichTextSession,
  toggleInlineRichTextFlag,
} from '@/core/richText/inlineSession';
import {
  CHART_LEGEND_LABEL_KEY,
  CHART_LEGEND_POSITIONS,
  CHART_TYPES,
  CHART_TYPE_LABEL_KEY,
  buildRangeLabel,
  chartText,
  parseRangeLabel,
  supportsAxisTitles,
  supportsSecondaryAxis,
  type ChartConfig,
  type ChartData,
  type ChartLegendPosition,
  type ChartType,
} from './charts';
import {
  DEFAULT_SHAPE_TEXT_ALIGN,
  DEFAULT_SHAPE_TEXT_SIZE,
  shapeTextStylePatch,
  type SheetShapeConfig,
} from './shapes';
import {
  BORDER_PRESETS,
  BORDER_STYLES,
  FONT_FAMILY_PRESETS,
  FONT_SIZE_PRESETS,
  NUMBER_FORMAT_PRESETS,
  type BorderPresetId,
  type BorderSpec,
  type BorderStyleId,
  type SheetFormatPatch,
  type SheetFormatState,
} from './sheetFormat';
import { isMacPlatform, shortcutLabel } from './shortcuts';
import type { SortColumn, SortKey } from './sorting';

/**
 * Command layer of the spreadsheet: every user-facing action is described once here and projected onto
 * **both** the kept menu bar and the new ribbon. That is what keeps the two chromes from drifting.
 *
 * The module is free of `@univerjs/*` imports — actions only talk to `SheetRibbonHost`, so the whole
 * registry is unit-testable with a fake host (see commands.test.ts).
 */

/**
 * Excel's font size box clamps typed input to 1–409 and accepts halves (10.5); an empty or zero value
 * clears the override so the sheet falls back to the theme font.
 */
/** Excel's default body text size; shown greyed in the empty size box */
export const SHEET_DEFAULT_FONT_SIZE = 11;

export function clampedFontSize(value: number): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.min(409, Math.max(1, Math.round(value * 10) / 10));
}

export type MergeMode = 'merge' | 'center' | 'across' | 'unmerge';
export type FreezeMode = 'none' | 'row' | 'column' | 'both';
export type SheetPanelKind =
  'conditionalFormatting' | 'dataValidation' | 'filter' | 'hyperlink' | 'findReplace';

/** Everything the ribbon needs from the Univer adapter (implemented by `univer.ts`) */
export interface SheetRibbonHost {
  getFormatState(): SheetFormatState | null;
  applyFormat(patch: SheetFormatPatch): void;
  /** `spec` carries the line weight / colour the user picked in the border menu (P1-3) */
  applyBorder(preset: BorderPresetId, spec?: BorderSpec): void;
  applyNumberFormat(pattern: string | null): void;
  shiftDecimals(delta: number): void;
  toggleThousandSeparator(): void;
  mergeSelection(mode: MergeMode): void;
  insertCells(kind: 'row' | 'column', where: 'before' | 'after'): void;
  deleteCells(kind: 'row' | 'column'): void;
  autoFit(kind: 'row' | 'column'): void;
  setFreeze(mode: FreezeMode): void;
  getFreezeState(): FreezeMode;
  setGridlinesHidden(hidden: boolean): void;
  areGridlinesHidden(): boolean;
  setZoomPercent(percent: number): void;
  getZoomPercent(): number;
  sortSelection(direction: 'asc' | 'desc'): void;
  /** Multi-key sort, executed by the engine (P1-5) */
  sortRange(keys: SortKey[], hasHeader: boolean): void;
  /** Column labels + header guess for the sort dialog; `null` when the selection cannot be sorted */
  describeSortRange(): { columns: SortColumn[]; hasHeader: boolean } | null;
  /** Formula strings of the current selection (empty strings for non-formula cells) */
  readSelectionFormulas(): string[];
  toggleFilter(): void;
  hasFilter(): boolean;
  applyAutoSum(): void;
  clearFormatting(): void;
  /** Selection as TSV — used by copy / cut */
  readSelectionText(): string;
  /** Write a pasted TSV matrix at the selection anchor */
  writeMatrix(matrix: string[][]): void;
  clearSelection(): void;
  /** Apply (or, with an empty url, remove) the hyperlink of the anchor cell */
  setHyperlink(url: string): void;
  openPanel(panel: SheetPanelKind): void;
  /** Fires on selection change and on every mutation (so the ribbon state follows edits) */
  onSelectionChange(listener: () => void): () => void;
}

/** Document-level actions owned by `SpreadsheetTool` (dialogs, import / export, doc library…) */
export interface SheetActions {
  newDoc: () => void;
  importXlsx: () => void;
  importCsv: () => void;
  exportXlsx: () => void;
  exportCsv: () => void;
  print: () => void;
  library: () => void;
  versions: () => void;
  clear: () => void;
  undo: () => void;
  redo: () => void;
  insertChart: () => void;
  insertShape: () => void;
  insertIcon: () => void;
  insertFormula: () => void;
  insertImage: () => void;
  insertPivot: () => void;
  openNames: () => void;
  insertTable: () => void;
  deleteTable: () => void;
  addSheet: () => void;
  duplicateSheet: () => void;
  renameSheet: () => void;
  deleteSheet: () => void;
  openComments: () => void;
  openProtect: () => void;
  present: () => void;
  promptHyperlink: () => void;
  openNumberFormat: () => void;
  /** "设置单元格格式" dialog (P1-2) */
  openFormatCells: () => void;
  /** Keyboard cheat sheet (P1-1) */
  openShortcuts: () => void;
  /** "排序" dialog (P1-5) */
  openSort: () => void;
  /** Audit the selected formulas against the engine's function set (P1-10) */
  checkFormulas: () => void;
  copyToClipboard: (text: string) => void;
  pasteFromClipboard: () => void;
}

export interface SheetCommandContext {
  t: (key: string, options?: Record<string, unknown>) => string;
  host: SheetRibbonHost | null;
  format: SheetFormatState | null;
  actions: SheetActions;
  busy: boolean;
  /** Cell count of the current workbook — gates export / print */
  cellCount: number;
  /** Cells *or* floating objects: a sheet with only shapes/charts is still exportable */
  canExportXlsx: boolean;
  sheetCount: number;
  hasActiveSheet: boolean;
  activeSheetName: string | null;
  /** The active sheet is protected → editing commands are disabled */
  protectedSheet: boolean;
  hasTable: boolean;
  hasDocId: boolean;
  hasTitle: boolean;
}

/**
 * Ribbon-only additions: the format painter is armed by the component (it subscribes to the
 * selection), so its state travels alongside the command context instead of living in the store.
 */
export interface SheetRibbonContext extends SheetCommandContext {
  painterActive: boolean;
  /** Locked painter (Excel's double-click): stays armed after every painted selection */
  painterSticky: boolean;
  togglePainter: () => void;
  lockPainter: () => void;
  /**
   * Pending border weight / colour (P1-3). Excel lets the user choose these *before* drawing, so
   * they live in the ribbon and are handed to `applyBorder` with every preset click.
   */
  borderStyle: BorderStyleId;
  borderColor: string;
  setBorderStyle: (style: BorderStyleId) => void;
  setBorderColor: (color: string) => void;
  /** Selected floating shape: drives the contextual 形状格式 tab (absent when nothing is selected) */
  selectedShape: SheetShapeConfig | null;
  updateShape: (patch: Partial<SheetShapeConfig>) => void;
  /** “更改形状” visual gallery of the contextual tab */
  shapeChangeOpen: boolean;
  toggleShapeChange: () => void;
  removeShape: () => void;
  bringShapeFront: () => void;
  sendShapeBack: () => void;
  /** Selected floating chart: drives the contextual 图表设置 tab (absent when nothing is selected) */
  selectedChart: ChartConfig | null;
  chartData: ChartData | null;
  updateChart: (patch: Partial<ChartConfig>) => void;
  pickChartRange: () => void;
  removeChart: () => void;
  exportChart: () => void;
}

/** One command, described once and reused by the menu bar and the ribbon */
export interface SheetCommand {
  id: string;
  /** i18n key (already registered by `strings.ts` / `ribbonStrings.ts`) */
  labelKey: string;
  icon: string;
  run: (ctx: SheetCommandContext) => void;
  disabled?: (ctx: SheetCommandContext) => boolean;
  active?: (ctx: SheetCommandContext) => boolean;
}

const noHost = (ctx: SheetCommandContext): boolean => ctx.host === null;
/** Document-level commands: only the document state matters */
const actionBlocked = (ctx: SheetCommandContext): boolean => ctx.busy || ctx.protectedSheet;
/** Grid-level commands: a protected sheet or a not-yet-ready render unit both make them unavailable */
const editBlocked = (ctx: SheetCommandContext): boolean =>
  ctx.busy || ctx.protectedSheet || ctx.host === null;
const noHostOrBusy = (ctx: SheetCommandContext): boolean => ctx.busy || noHost(ctx);

/**
 * Next font size of the preset ladder (grow / shrink buttons).
 * A size that is not on the ladder (imported 13pt) steps to the neighbouring preset, not two steps away.
 */
export function nextFontSize(current: number, step: 1 | -1): number {
  const exact = FONT_SIZE_PRESETS.indexOf(current);
  if (exact !== -1) {
    const next = Math.min(FONT_SIZE_PRESETS.length - 1, Math.max(0, exact + step));
    return FONT_SIZE_PRESETS[next] ?? current;
  }
  const candidate =
    step > 0
      ? FONT_SIZE_PRESETS.find((size) => size > current)
      : [...FONT_SIZE_PRESETS].reverse().find((size) => size < current);
  return candidate ?? current;
}

function setZoom(ctx: SheetCommandContext, delta: number): void {
  if (!ctx.host) return;
  const next = Math.min(400, Math.max(25, ctx.host.getZoomPercent() + delta));
  ctx.host.setZoomPercent(next);
}

const formatCommand = (
  id: string,
  labelKey: string,
  icon: string,
  patch: (next: boolean) => SheetFormatPatch,
  key: 'bold' | 'italic' | 'underline' | 'strike' | 'wrap',
): SheetCommand => ({
  id,
  labelKey,
  icon,
  run: (ctx) => {
    // Mixed selections behave like "off" so a click always turns the attribute on
    const current = ctx.format?.[key];
    ctx.host?.applyFormat(patch(current !== true));
  },
  disabled: editBlocked,
  active: (ctx) => ctx.format?.[key] === true,
});

const alignCommand = (
  id: string,
  labelKey: string,
  icon: string,
  patch: SheetFormatPatch,
  match: (format: SheetFormatState) => boolean,
): SheetCommand => ({
  id,
  labelKey,
  icon,
  run: (ctx) => ctx.host?.applyFormat(patch),
  disabled: editBlocked,
  active: (ctx) => (ctx.format ? match(ctx.format) : false),
});

/**
 * The command table. Ribbon groups and menus both reference entries by id, so a command can never
 * exist in one chrome and be missing from the other.
 */
const SHEET_COMMAND_DEFS = {
  /* ---------------------------------- file ---------------------------------- */
  newDoc: {
    id: 'newDoc',
    labelKey: 'common.newDoc',
    icon: 'newDoc',
    run: (ctx: SheetCommandContext) => ctx.actions.newDoc(),
  },
  importXlsx: {
    id: 'importXlsx',
    labelKey: 'tools.sheet.importXlsx',
    icon: 'upload',
    run: (ctx: SheetCommandContext) => ctx.actions.importXlsx(),
    disabled: (ctx: SheetCommandContext) => ctx.busy,
  },
  importCsv: {
    id: 'importCsv',
    labelKey: 'tools.sheet.importCsv',
    icon: 'upload',
    run: (ctx: SheetCommandContext) => ctx.actions.importCsv(),
    disabled: (ctx: SheetCommandContext) => ctx.busy,
  },
  exportXlsx: {
    id: 'exportXlsx',
    labelKey: 'tools.sheet.exportXlsx',
    icon: 'download',
    run: (ctx: SheetCommandContext) => ctx.actions.exportXlsx(),
    disabled: (ctx: SheetCommandContext) => ctx.busy || !ctx.canExportXlsx,
  },
  exportCsv: {
    id: 'exportCsv',
    labelKey: 'tools.sheet.exportCsv',
    icon: 'download',
    run: (ctx: SheetCommandContext) => ctx.actions.exportCsv(),
    disabled: (ctx: SheetCommandContext) => ctx.busy || ctx.cellCount === 0,
  },
  print: {
    id: 'print',
    labelKey: 'tools.sheet.print',
    icon: 'file',
    run: (ctx: SheetCommandContext) => ctx.actions.print(),
    disabled: (ctx: SheetCommandContext) => ctx.busy || ctx.cellCount === 0,
  },
  library: {
    id: 'library',
    labelKey: 'tools.sheet.library',
    icon: 'database',
    run: (ctx: SheetCommandContext) => ctx.actions.library(),
  },
  versions: {
    id: 'versions',
    labelKey: 'tools.sheet.versions',
    icon: 'clock',
    run: (ctx: SheetCommandContext) => ctx.actions.versions(),
    disabled: (ctx: SheetCommandContext) => !ctx.hasDocId,
  },
  clearDoc: {
    id: 'clearDoc',
    labelKey: 'common.clear',
    icon: 'trash',
    run: (ctx: SheetCommandContext) => ctx.actions.clear(),
    disabled: (ctx: SheetCommandContext) => ctx.cellCount === 0 && !ctx.hasTitle,
  },

  /* ---------------------------------- edit ---------------------------------- */
  undo: {
    id: 'undo',
    labelKey: 'tools.sheet.undo',
    icon: 'undo',
    run: (ctx: SheetCommandContext) => ctx.actions.undo(),
  },
  redo: {
    id: 'redo',
    labelKey: 'tools.sheet.redo',
    icon: 'redo',
    run: (ctx: SheetCommandContext) => ctx.actions.redo(),
  },
  find: {
    id: 'find',
    labelKey: 'tools.sheet.r.find',
    icon: 'search',
    run: (ctx: SheetCommandContext) => ctx.host?.openPanel('findReplace'),
    disabled: noHostOrBusy,
  },

  /* -------------------------------- clipboard ------------------------------- */
  copy: {
    id: 'copy',
    labelKey: 'tools.sheet.r.copy',
    icon: 'copy',
    run: (ctx: SheetCommandContext) => {
      if (!ctx.host) return;
      const text = ctx.host.readSelectionText();
      if (text) ctx.actions.copyToClipboard(text);
    },
    disabled: noHostOrBusy,
  },
  cut: {
    id: 'cut',
    labelKey: 'tools.sheet.r.cut',
    icon: 'scissors',
    run: (ctx: SheetCommandContext) => {
      if (!ctx.host) return;
      const text = ctx.host.readSelectionText();
      if (text) ctx.actions.copyToClipboard(text);
      ctx.host.clearSelection();
    },
    disabled: noHostOrBusy,
  },
  paste: {
    id: 'paste',
    labelKey: 'tools.sheet.r.paste',
    icon: 'copy',
    run: (ctx: SheetCommandContext) => ctx.actions.pasteFromClipboard(),
    disabled: noHostOrBusy,
  },

  /* ---------------------------------- font ---------------------------------- */
  bold: formatCommand('bold', 'tools.sheet.r.bold', 'bold', (next) => ({ bold: next }), 'bold'),
  italic: formatCommand(
    'italic',
    'tools.sheet.r.italic',
    'italic',
    (next) => ({ italic: next }),
    'italic',
  ),
  underline: formatCommand(
    'underline',
    'tools.sheet.r.underline',
    'underline',
    (next) => ({ underline: next }),
    'underline',
  ),
  strike: formatCommand(
    'strike',
    'tools.sheet.r.strike',
    'strike',
    (next) => ({ strike: next }),
    'strike',
  ),
  growFont: {
    id: 'growFont',
    labelKey: 'tools.sheet.r.growFont',
    icon: 'fontGrow',
    run: (ctx: SheetCommandContext) => {
      const size = ctx.format?.fontSize ?? 11;
      ctx.host?.applyFormat({ fontSize: nextFontSize(size, 1) });
    },
    disabled: editBlocked,
  },
  shrinkFont: {
    id: 'shrinkFont',
    labelKey: 'tools.sheet.r.shrinkFont',
    icon: 'fontShrink',
    run: (ctx: SheetCommandContext) => {
      const size = ctx.format?.fontSize ?? 11;
      ctx.host?.applyFormat({ fontSize: nextFontSize(size, -1) });
    },
    disabled: editBlocked,
  },
  clearFormat: {
    id: 'clearFormat',
    labelKey: 'tools.sheet.r.clearFormat',
    icon: 'eraser',
    run: (ctx: SheetCommandContext) => ctx.host?.clearFormatting(),
    disabled: noHostOrBusy,
  },

  /* --------------------------------- borders -------------------------------- */
  borders: {
    id: 'borders',
    labelKey: 'tools.sheet.r.borders',
    icon: 'borders',
    run: (ctx: SheetCommandContext) => ctx.host?.applyBorder('bottom'),
    disabled: noHostOrBusy,
  },

  /* ---------------------------------- align --------------------------------- */
  alignTop: alignCommand(
    'alignTop',
    'tools.sheet.r.alignTop',
    'alignTopCell',
    { vAlign: 'top' },
    (f) => f.vAlign === 'top',
  ),
  alignMiddle: alignCommand(
    'alignMiddle',
    'tools.sheet.r.alignMiddle',
    'alignMiddleCell',
    { vAlign: 'middle' },
    (f) => f.vAlign === 'middle',
  ),
  alignBottom: alignCommand(
    'alignBottom',
    'tools.sheet.r.alignBottom',
    'alignBottomCell',
    { vAlign: 'bottom' },
    (f) => f.vAlign === 'bottom',
  ),
  alignLeft: alignCommand(
    'alignLeft',
    'tools.sheet.r.alignLeft',
    'alignLeftCell',
    { hAlign: 'left' },
    (f) => f.hAlign === 'left',
  ),
  alignCenter: alignCommand(
    'alignCenter',
    'tools.sheet.r.alignCenter',
    'alignCenterCell',
    { hAlign: 'center' },
    (f) => f.hAlign === 'center',
  ),
  alignRight: alignCommand(
    'alignRight',
    'tools.sheet.r.alignRight',
    'alignRightCell',
    { hAlign: 'right' },
    (f) => f.hAlign === 'right',
  ),
  wrapText: formatCommand(
    'wrapText',
    'tools.sheet.r.wrapText',
    'wrapText',
    (next) => ({ wrap: next }),
    'wrap',
  ),

  /* ---------------------------------- merge --------------------------------- */
  mergeCenter: {
    id: 'mergeCenter',
    labelKey: 'tools.sheet.r.mergeCenter',
    icon: 'mergeCenter',
    run: (ctx: SheetCommandContext) => ctx.host?.mergeSelection('center'),
    disabled: noHostOrBusy,
  },
  mergeAcross: {
    id: 'mergeAcross',
    labelKey: 'tools.sheet.r.mergeAcross',
    icon: 'mergeAcross',
    run: (ctx: SheetCommandContext) => ctx.host?.mergeSelection('across'),
    disabled: noHostOrBusy,
  },
  mergeCells: {
    id: 'mergeCells',
    labelKey: 'tools.sheet.r.mergeCells',
    icon: 'mergeCenter',
    run: (ctx: SheetCommandContext) => ctx.host?.mergeSelection('merge'),
    disabled: noHostOrBusy,
  },
  unmergeCells: {
    id: 'unmergeCells',
    labelKey: 'tools.sheet.r.unmerge',
    icon: 'unmerge',
    run: (ctx: SheetCommandContext) => ctx.host?.mergeSelection('unmerge'),
    disabled: noHostOrBusy,
  },

  /* --------------------------------- numbers -------------------------------- */
  currency: {
    id: 'currency',
    labelKey: 'tools.sheet.r.currency',
    icon: 'currency',
    run: (ctx: SheetCommandContext) => ctx.host?.applyNumberFormat('¥#,##0.00'),
    disabled: noHostOrBusy,
  },
  percent: {
    id: 'percent',
    labelKey: 'tools.sheet.r.percent',
    icon: 'percent',
    run: (ctx: SheetCommandContext) => ctx.host?.applyNumberFormat('0.00%'),
    disabled: noHostOrBusy,
  },
  thousand: {
    id: 'thousand',
    labelKey: 'tools.sheet.r.thousand',
    icon: 'thousandSeparator',
    run: (ctx: SheetCommandContext) => ctx.host?.toggleThousandSeparator(),
    disabled: noHostOrBusy,
  },
  increaseDecimal: {
    id: 'increaseDecimal',
    labelKey: 'tools.sheet.r.increaseDecimal',
    icon: 'decimalAdd',
    run: (ctx: SheetCommandContext) => ctx.host?.shiftDecimals(1),
    disabled: noHostOrBusy,
  },
  decreaseDecimal: {
    id: 'decreaseDecimal',
    labelKey: 'tools.sheet.r.decreaseDecimal',
    icon: 'decimalRemove',
    run: (ctx: SheetCommandContext) => ctx.host?.shiftDecimals(-1),
    disabled: noHostOrBusy,
  },
  numberFormatCustom: {
    id: 'numberFormatCustom',
    labelKey: 'tools.sheet.r.numberCustom',
    icon: 'numberFormat',
    run: (ctx: SheetCommandContext) => ctx.actions.openNumberFormat(),
    disabled: noHostOrBusy,
  },
  /** Keyboard cheat sheet (P1-1) — also the target of its own binding */
  shortcutHelp: {
    id: 'shortcutHelp',
    labelKey: 'tools.sheet.shortcutTitle',
    icon: 'info',
    run: (ctx: SheetCommandContext) => ctx.actions.openShortcuts(),
  },
  /** Excel's Ctrl+1 surface: number / font / alignment / border in one dialog (P1-2) */
  formatCells: {
    id: 'formatCells',
    labelKey: 'tools.sheet.r.formatCellsDialog',
    icon: 'numberFormat',
    run: (ctx: SheetCommandContext) => ctx.actions.openFormatCells(),
    disabled: noHostOrBusy,
  },

  /* ---------------------------------- cells --------------------------------- */
  insertRowsAbove: {
    id: 'insertRowsAbove',
    labelKey: 'tools.sheet.r.insertRowsAbove',
    icon: 'insertCell',
    run: (ctx: SheetCommandContext) => ctx.host?.insertCells('row', 'before'),
    disabled: editBlocked,
  },
  insertRowsBelow: {
    id: 'insertRowsBelow',
    labelKey: 'tools.sheet.r.insertRowsBelow',
    icon: 'insertCell',
    run: (ctx: SheetCommandContext) => ctx.host?.insertCells('row', 'after'),
    disabled: editBlocked,
  },
  insertColumnsLeft: {
    id: 'insertColumnsLeft',
    labelKey: 'tools.sheet.r.insertColumnsLeft',
    icon: 'insertCell',
    run: (ctx: SheetCommandContext) => ctx.host?.insertCells('column', 'before'),
    disabled: editBlocked,
  },
  insertColumnsRight: {
    id: 'insertColumnsRight',
    labelKey: 'tools.sheet.r.insertColumnsRight',
    icon: 'insertCell',
    run: (ctx: SheetCommandContext) => ctx.host?.insertCells('column', 'after'),
    disabled: editBlocked,
  },
  deleteRows: {
    id: 'deleteRows',
    labelKey: 'tools.sheet.r.deleteRows',
    icon: 'deleteCell',
    run: (ctx: SheetCommandContext) => ctx.host?.deleteCells('row'),
    disabled: editBlocked,
  },
  deleteColumns: {
    id: 'deleteColumns',
    labelKey: 'tools.sheet.r.deleteColumns',
    icon: 'deleteCell',
    run: (ctx: SheetCommandContext) => ctx.host?.deleteCells('column'),
    disabled: editBlocked,
  },
  autoFitRow: {
    id: 'autoFitRow',
    labelKey: 'tools.sheet.r.autoFitRow',
    icon: 'rowHeight',
    run: (ctx: SheetCommandContext) => ctx.host?.autoFit('row'),
    disabled: editBlocked,
  },
  autoFitColumn: {
    id: 'autoFitColumn',
    labelKey: 'tools.sheet.r.autoFitColumn',
    icon: 'columnWidth',
    run: (ctx: SheetCommandContext) => ctx.host?.autoFit('column'),
    disabled: editBlocked,
  },

  /* --------------------------------- editing -------------------------------- */
  /** P1-10: which of the selected formulas this editor cannot compute */
  formulaAudit: {
    id: 'formulaAudit',
    labelKey: 'tools.sheet.formulaAudit',
    icon: 'functionWizard',
    run: (ctx: SheetCommandContext) => ctx.actions.checkFormulas(),
    disabled: noHostOrBusy,
  },
  autoSum: {
    id: 'autoSum',
    labelKey: 'tools.sheet.r.autoSum',
    icon: 'autoSum',
    run: (ctx: SheetCommandContext) => ctx.host?.applyAutoSum(),
    disabled: editBlocked,
  },
  clearContent: {
    id: 'clearContent',
    labelKey: 'tools.sheet.r.clearContent',
    icon: 'trash',
    run: (ctx: SheetCommandContext) => ctx.host?.clearSelection(),
    disabled: editBlocked,
  },
  sortAsc: {
    id: 'sortAsc',
    labelKey: 'tools.sheet.r.sortAsc',
    icon: 'sortAsc',
    run: (ctx: SheetCommandContext) => ctx.host?.sortSelection('asc'),
    disabled: editBlocked,
  },
  /** P1-5: the dialog behind the sort menu; the quick asc/desc buttons stay unchanged */
  customSort: {
    id: 'customSort',
    labelKey: 'tools.sheet.sortTitle',
    icon: 'sortAsc',
    run: (ctx: SheetCommandContext) => ctx.actions.openSort(),
    disabled: editBlocked,
  },
  sortDesc: {
    id: 'sortDesc',
    labelKey: 'tools.sheet.r.sortDesc',
    icon: 'sortDesc',
    run: (ctx: SheetCommandContext) => ctx.host?.sortSelection('desc'),
    disabled: editBlocked,
  },
  toggleFilter: {
    id: 'toggleFilter',
    labelKey: 'tools.sheet.r.filter',
    icon: 'filter',
    run: (ctx: SheetCommandContext) => ctx.host?.toggleFilter(),
    disabled: editBlocked,
    active: (ctx: SheetCommandContext) => ctx.host?.hasFilter() ?? false,
  },

  /* --------------------------------- styles --------------------------------- */
  conditionalFormatting: {
    id: 'conditionalFormatting',
    labelKey: 'tools.sheet.r.conditionalFormat',
    icon: 'conditionalFormat',
    run: (ctx: SheetCommandContext) => ctx.host?.openPanel('conditionalFormatting'),
    disabled: noHostOrBusy,
  },

  /* --------------------------------- insert --------------------------------- */
  hyperlink: {
    id: 'hyperlink',
    labelKey: 'tools.sheet.r.hyperlink',
    icon: 'link',
    run: (ctx: SheetCommandContext) => ctx.actions.promptHyperlink(),
    disabled: actionBlocked,
  },
  insertChart: {
    id: 'insertChart',
    labelKey: 'tools.sheet.insertChartButton',
    icon: 'chart',
    run: (ctx: SheetCommandContext) => ctx.actions.insertChart(),
    disabled: (ctx: SheetCommandContext) => ctx.busy,
  },
  insertShape: {
    id: 'insertShape',
    labelKey: 'tools.sheet.insertShapeButton',
    icon: 'shapes',
    run: (ctx: SheetCommandContext) => ctx.actions.insertShape(),
    disabled: (ctx: SheetCommandContext) => ctx.busy,
  },
  insertIcon: {
    id: 'insertIcon',
    labelKey: 'tools.sheet.insertIconButton',
    icon: 'star',
    run: (ctx: SheetCommandContext) => ctx.actions.insertIcon(),
    disabled: (ctx: SheetCommandContext) => ctx.busy,
  },
  insertFormula: {
    id: 'insertFormula',
    labelKey: 'tools.sheet.insertFormulaButton',
    icon: 'math',
    run: (ctx: SheetCommandContext) => ctx.actions.insertFormula(),
    disabled: (ctx: SheetCommandContext) => ctx.busy,
  },
  insertImage: {
    id: 'insertImage',
    labelKey: 'tools.sheet.insertImage',
    icon: 'image',
    run: (ctx: SheetCommandContext) => ctx.actions.insertImage(),
    disabled: (ctx: SheetCommandContext) => ctx.busy || ctx.protectedSheet,
  },
  insertPivot: {
    id: 'insertPivot',
    labelKey: 'tools.sheet.insertPivot',
    icon: 'pivot',
    run: (ctx: SheetCommandContext) => ctx.actions.insertPivot(),
    disabled: (ctx: SheetCommandContext) => ctx.busy,
  },
  /** Short ribbon label for the same action ("插入透视表" does not fit a 52px large button) */
  pivotTable: {
    id: 'pivotTable',
    labelKey: 'tools.sheet.r.pivotTable',
    icon: 'pivot',
    run: (ctx: SheetCommandContext) => ctx.actions.insertPivot(),
    disabled: (ctx: SheetCommandContext) => ctx.busy,
  },
  insertTable: {
    id: 'insertTable',
    labelKey: 'tools.sheet.tableInsert',
    icon: 'table',
    run: (ctx: SheetCommandContext) => ctx.actions.insertTable(),
    disabled: (ctx: SheetCommandContext) => ctx.busy || ctx.cellCount === 0 || ctx.protectedSheet,
  },
  deleteTable: {
    id: 'deleteTable',
    labelKey: 'tools.sheet.tableDelete',
    icon: 'trash',
    run: (ctx: SheetCommandContext) => ctx.actions.deleteTable(),
    disabled: (ctx: SheetCommandContext) => ctx.busy || ctx.protectedSheet || !ctx.hasTable,
  },
  openNames: {
    id: 'openNames',
    labelKey: 'tools.sheet.namesTitle',
    icon: 'tag',
    run: (ctx: SheetCommandContext) => ctx.actions.openNames(),
    disabled: (ctx: SheetCommandContext) => ctx.busy,
  },
  comment: {
    id: 'comment',
    labelKey: 'tools.sheet.comments',
    icon: 'comment',
    run: (ctx: SheetCommandContext) => ctx.actions.openComments(),
  },

  /* --------------------------------- sheets --------------------------------- */
  addSheet: {
    id: 'addSheet',
    labelKey: 'tools.sheet.addSheet',
    icon: 'newDoc',
    run: (ctx: SheetCommandContext) => ctx.actions.addSheet(),
    disabled: (ctx: SheetCommandContext) => ctx.busy,
  },
  duplicateSheet: {
    id: 'duplicateSheet',
    labelKey: 'tools.sheet.duplicate',
    icon: 'copy',
    run: (ctx: SheetCommandContext) => ctx.actions.duplicateSheet(),
    disabled: (ctx: SheetCommandContext) => ctx.busy || !ctx.hasActiveSheet,
  },
  renameSheet: {
    id: 'renameSheet',
    labelKey: 'tools.sheet.rename',
    icon: 'text',
    run: (ctx: SheetCommandContext) => ctx.actions.renameSheet(),
    disabled: (ctx: SheetCommandContext) => ctx.busy || !ctx.hasActiveSheet,
  },
  deleteSheet: {
    id: 'deleteSheet',
    labelKey: 'tools.sheet.delete',
    icon: 'trash',
    run: (ctx: SheetCommandContext) => ctx.actions.deleteSheet(),
    disabled: (ctx: SheetCommandContext) => ctx.busy || !ctx.hasActiveSheet || ctx.sheetCount <= 1,
  },

  /* --------------------------------- review --------------------------------- */
  protect: {
    id: 'protect',
    labelKey: 'tools.sheet.protectMenuOn',
    icon: 'lock',
    run: (ctx: SheetCommandContext) => ctx.actions.openProtect(),
    disabled: (ctx: SheetCommandContext) => ctx.busy || !ctx.hasActiveSheet,
  },
  dataValidation: {
    id: 'dataValidation',
    labelKey: 'tools.sheet.r.dataValidation',
    icon: 'dataValidation',
    run: (ctx: SheetCommandContext) => ctx.host?.openPanel('dataValidation'),
    disabled: noHostOrBusy,
  },
  present: {
    id: 'present',
    labelKey: 'tools.sheet.present',
    icon: 'present',
    run: (ctx: SheetCommandContext) => ctx.actions.present(),
    disabled: (ctx: SheetCommandContext) => ctx.cellCount === 0,
  },

  /* ---------------------------------- view ---------------------------------- */
  freezeTopRow: {
    id: 'freezeTopRow',
    labelKey: 'tools.sheet.r.freezeTopRow',
    icon: 'freeze',
    run: (ctx: SheetCommandContext) => ctx.host?.setFreeze('row'),
    disabled: noHostOrBusy,
    active: (ctx: SheetCommandContext) => ctx.host?.getFreezeState() === 'row',
  },
  freezeFirstColumn: {
    id: 'freezeFirstColumn',
    labelKey: 'tools.sheet.r.freezeFirstColumn',
    icon: 'freeze',
    run: (ctx: SheetCommandContext) => ctx.host?.setFreeze('column'),
    disabled: noHostOrBusy,
    active: (ctx: SheetCommandContext) => ctx.host?.getFreezeState() === 'column',
  },
  freezePanes: {
    id: 'freezePanes',
    labelKey: 'tools.sheet.r.freezePanes',
    icon: 'freeze',
    run: (ctx: SheetCommandContext) => ctx.host?.setFreeze('both'),
    disabled: noHostOrBusy,
    active: (ctx: SheetCommandContext) => ctx.host?.getFreezeState() === 'both',
  },
  unfreeze: {
    id: 'unfreeze',
    labelKey: 'tools.sheet.r.unfreeze',
    icon: 'freeze',
    run: (ctx: SheetCommandContext) => ctx.host?.setFreeze('none'),
    disabled: noHostOrBusy,
  },
  toggleGridlines: {
    id: 'toggleGridlines',
    labelKey: 'tools.sheet.r.gridlines',
    icon: 'gridlines',
    run: (ctx: SheetCommandContext) => {
      if (!ctx.host) return;
      ctx.host.setGridlinesHidden(!ctx.host.areGridlinesHidden());
    },
    disabled: noHostOrBusy,
    active: (ctx: SheetCommandContext) => (ctx.host ? !ctx.host.areGridlinesHidden() : false),
  },
  zoomIn: {
    id: 'zoomIn',
    labelKey: 'tools.sheet.r.zoomIn',
    icon: 'zoomIn',
    run: (ctx: SheetCommandContext) => setZoom(ctx, 10),
    disabled: noHostOrBusy,
  },
  zoomOut: {
    id: 'zoomOut',
    labelKey: 'tools.sheet.r.zoomOut',
    icon: 'zoomOut',
    run: (ctx: SheetCommandContext) => setZoom(ctx, -10),
    disabled: noHostOrBusy,
  },
  zoomReset: {
    id: 'zoomReset',
    labelKey: 'tools.sheet.r.zoomReset',
    icon: 'actualSize',
    run: (ctx: SheetCommandContext) => ctx.host?.setZoomPercent(100),
    disabled: noHostOrBusy,
  },
} satisfies Record<string, SheetCommand>;

/** Widened value type keeps `disabled` / `active` optional on every entry while ids stay literal */
export const SHEET_COMMANDS: Record<keyof typeof SHEET_COMMAND_DEFS, SheetCommand> =
  SHEET_COMMAND_DEFS;

export type SheetCommandId = keyof typeof SHEET_COMMAND_DEFS;

/** Resolve a command against the current context (label, icon, disabled, active) */
export function resolveCommand(ctx: SheetCommandContext, id: SheetCommandId) {
  const command = SHEET_COMMANDS[id];
  return {
    id: command.id,
    label: ctx.t(command.labelKey),
    icon: command.icon,
    disabled: command.disabled?.(ctx) ?? false,
    active: command.active?.(ctx) ?? false,
    run: () => command.run(ctx),
  };
}

/* ---------------------------------- menus --------------------------------- */

/**
 * The editor's single ⋯ menu: only commands with **no ribbon counterpart** (import / export / the
 * document library / clear). Everything else lives on the seven tabs, and the quick access bar already
 * owns undo / redo — listing those again here would give every command two paths and two places to keep
 * in sync, which is exactly what merging the menu bar into the ribbon was meant to remove.
 */
export function buildSheetMenu(ctx: SheetCommandContext): EditorMenu {
  /**
   * The shortcut shown in the menu comes from the binding table (P1-1), never from a hand-written
   * string: a menu that advertises ⌘N while nothing listens for it is worse than no hint at all.
   */
  const entry = (id: SheetCommandId, options: { danger?: boolean } = {}) => {
    const command = resolveCommand(ctx, id);
    const shortcut = shortcutLabel(id, isMacPlatform());
    return editorMenuItem(command.id, command.label, command.run, {
      ...(options.danger ? { danger: true } : {}),
      ...(shortcut ? { shortcut } : {}),
      disabled: command.disabled,
    });
  };

  return {
    id: 'more',
    label: ctx.t('common.more'),
    entries: [
      entry('newDoc'),
      entry('importXlsx'),
      entry('importCsv'),
      { type: 'separator' },
      entry('exportXlsx'),
      entry('exportCsv'),
      { type: 'separator' },
      entry('library'),
      entry('shortcutHelp'),
      { type: 'separator' },
      entry('clearDoc', { danger: true }),
    ],
  };
}

/* --------------------------------- ribbon --------------------------------- */

function menuItems(ctx: SheetCommandContext, ids: SheetCommandId[]): RibbonMenuItem[] {
  return ids.map((id) => {
    const command = resolveCommand(ctx, id);
    return {
      id: command.id,
      label: command.label,
      icon: command.icon,
      disabled: command.disabled,
      checked: command.active,
      onSelect: command.run,
    };
  });
}

const SHAPE_STROKE_WIDTHS = [0, 0.5, 1, 1.5, 2, 3, 4, 6, 8] as const;
const SHAPE_ROTATION_PRESETS = [0, 45, 90, 135, 180, 225, 270, 315] as const;

const clampShapeStrokeWidth = (value: number): number =>
  Math.min(24, Math.max(0, Math.round(value * 10) / 10));
const normalizeShapeRotation = (value: number): number => ((Math.round(value) % 360) + 360) % 360;
const clampShapeTextSize = (value: number): number =>
  Math.min(400, Math.max(1, Math.round(value * 10) / 10));

/** Contextual 形状格式 tab: appears only while a floating shape is selected (Excel behaviour) */
function shapeFormatTab(ctx: SheetRibbonContext, shape: SheetShapeConfig): RibbonTab {
  const update = (patch: Partial<SheetShapeConfig>) => ctx.updateShape(patch);
  const strokeWidth = String(shape.strokeWidth);
  const rotation = String(Math.round(shape.rotation ?? 0));
  const textAlign = shape.textAlign ?? DEFAULT_SHAPE_TEXT_ALIGN;
  // While editing shape text in place, the contextual tab mirrors the current selection / typing style
  const session = getInlineRichTextSession();
  const sessionStyle = session?.queryStyle() ?? null;
  const sessionFlags = session?.queryFlags() ?? null;
  const textSize = String(sessionStyle?.size ?? shape.textSize ?? DEFAULT_SHAPE_TEXT_SIZE);
  const textColorValue = sessionStyle?.color ?? shape.textColor ?? null;
  const flagActive = (flag: 'bold' | 'italic' | 'underline' | 'strike', fallback: boolean) =>
    sessionFlags ? sessionFlags[flag] : fallback;

  return {
    id: 'shape-format',
    label: ctx.t('tools.sheet.shapeFormat'),
    groups: [
      {
        id: 'shape-change',
        label: ctx.t('tools.sheet.shapeChange'),
        priority: 9,
        items: [
          {
            kind: 'toggle',
            id: 'change-shape',
            label: ctx.t('tools.sheet.shapeChange'),
            icon: 'changeShape',
            active: ctx.shapeChangeOpen,
            onSelect: ctx.toggleShapeChange,
          },
        ],
        overlay: ctx.shapeChangeOpen
          ? createElement(ShapeMenu, {
              open: true,
              mode: 'change',
              tool: 'sheet',
              label: ctx.t('tools.sheet.shapeChange'),
              activePrst: shape.prst,
              onPick: (prst: string) => {
                update({ prst, adj: undefined });
                ctx.toggleShapeChange();
              },
              onClose: ctx.toggleShapeChange,
            })
          : null,
      },
      {
        id: 'shape-style',
        label: ctx.t('tools.sheet.shapeStyle'),
        priority: 8,
        items: [],
        rows: [
          [
            {
              kind: 'color',
              id: 'shape-fill',
              label: ctx.t('tools.sheet.shapeFill'),
              icon: 'fillColor',
              value: shape.fill,
              onPick: (color) => update({ fill: color }),
            },
            {
              kind: 'color',
              id: 'shape-stroke',
              label: ctx.t('tools.sheet.shapeStroke'),
              icon: 'borders',
              value: shape.stroke,
              onPick: (color) => update({ stroke: color }),
            },
            {
              kind: 'select',
              id: 'shape-stroke-width',
              label: ctx.t('tools.sheet.shapeStrokeWidth'),
              value: strokeWidth,
              width: 'xs',
              editable: true,
              display: '1',
              options: SHAPE_STROKE_WIDTHS.map((width) => ({
                value: String(width),
                label: String(width),
              })),
              fromDraft: (draft) => {
                const parsed = Number(draft);
                return Number.isFinite(parsed)
                  ? String(clampShapeStrokeWidth(parsed))
                  : strokeWidth;
              },
              onChange: (value) => {
                const parsed = Number(value);
                if (Number.isFinite(parsed)) update({ strokeWidth: clampShapeStrokeWidth(parsed) });
              },
            },
            {
              kind: 'select',
              id: 'shape-rotate',
              label: ctx.t('tools.sheet.shapeRotate'),
              value: rotation,
              width: 'xs',
              editable: true,
              display: '0',
              options: SHAPE_ROTATION_PRESETS.map((angle) => ({
                value: String(angle),
                label: `${angle}°`,
              })),
              fromDraft: (draft) => {
                const parsed = Number(draft);
                return Number.isFinite(parsed) ? String(normalizeShapeRotation(parsed)) : rotation;
              },
              onChange: (value) => {
                const parsed = Number(value);
                if (Number.isFinite(parsed)) update({ rotation: normalizeShapeRotation(parsed) });
              },
            },
          ],
        ],
      },
      {
        id: 'shape-text',
        label: ctx.t('tools.sheet.shapeTextStyle'),
        priority: 7,
        items: [],
        rows: [
          [
            {
              kind: 'select',
              id: 'font-size',
              label: ctx.t('tools.sheet.r.fontSize'),
              value: textSize,
              width: 'xs',
              editable: true,
              display: String(DEFAULT_SHAPE_TEXT_SIZE),
              options: FONT_SIZE_PRESETS.map((size) => ({
                value: String(size),
                label: String(size),
              })),
              fromDraft: (draft) => {
                const parsed = Number(draft);
                return Number.isFinite(parsed) && parsed > 0
                  ? String(clampShapeTextSize(parsed))
                  : textSize;
              },
              onChange: (value) => {
                const parsed = Number(value);
                if (!Number.isFinite(parsed) || parsed <= 0) return;
                const size = clampShapeTextSize(parsed);
                if (applyInlineRichTextStyle({ size })) return;
                ctx.updateShape(shapeTextStylePatch(shape, { size }));
              },
            },
            {
              kind: 'color',
              id: 'color',
              label: ctx.t('tools.sheet.r.fontColor'),
              icon: 'fontColor',
              size: 'small',
              value: textColorValue,
              onPick: (color) => {
                if (applyInlineRichTextStyle({ color })) return;
                ctx.updateShape(shapeTextStylePatch(shape, { color }));
              },
            },
            {
              kind: 'toggle',
              id: 'bold',
              label: ctx.t('tools.sheet.r.bold'),
              icon: 'bold',
              size: 'small',
              active: flagActive('bold', shape.textBold === true),
              onSelect: () => {
                if (toggleInlineRichTextFlag('bold')) return;
                ctx.updateShape(shapeTextStylePatch(shape, { bold: !(shape.textBold === true) }));
              },
            },
            {
              kind: 'toggle',
              id: 'italic',
              label: ctx.t('tools.sheet.r.italic'),
              icon: 'italic',
              size: 'small',
              active: flagActive('italic', shape.textItalic === true),
              onSelect: () => {
                if (toggleInlineRichTextFlag('italic')) return;
                ctx.updateShape(
                  shapeTextStylePatch(shape, { italic: !(shape.textItalic === true) }),
                );
              },
            },
            {
              kind: 'toggle',
              id: 'underline',
              label: ctx.t('tools.sheet.r.underline'),
              icon: 'underline',
              size: 'small',
              active: flagActive('underline', shape.textUnderline === true),
              onSelect: () => {
                if (toggleInlineRichTextFlag('underline')) return;
                ctx.updateShape(
                  shapeTextStylePatch(shape, { underline: !(shape.textUnderline === true) }),
                );
              },
            },
            {
              kind: 'toggle',
              id: 'strike',
              label: ctx.t('tools.sheet.r.strike'),
              icon: 'strike',
              size: 'small',
              active: flagActive('strike', shape.textStrike === true),
              onSelect: () => {
                if (toggleInlineRichTextFlag('strike')) return;
                ctx.updateShape(
                  shapeTextStylePatch(shape, { strike: !(shape.textStrike === true) }),
                );
              },
            },
          ],
          [
            {
              kind: 'toggle',
              id: 'align-left',
              label: ctx.t('tools.sheet.r.alignLeft'),
              icon: 'alignLeftCell',
              size: 'small',
              active: textAlign === 'left',
              onSelect: () => update({ textAlign: 'left' }),
            },
            {
              kind: 'toggle',
              id: 'align-center',
              label: ctx.t('tools.sheet.r.alignCenter'),
              icon: 'alignCenterCell',
              size: 'small',
              active: textAlign === 'center',
              onSelect: () => update({ textAlign: 'center' }),
            },
            {
              kind: 'toggle',
              id: 'align-right',
              label: ctx.t('tools.sheet.r.alignRight'),
              icon: 'alignRightCell',
              size: 'small',
              active: textAlign === 'right',
              onSelect: () => update({ textAlign: 'right' }),
            },
          ],
        ],
      },
      {
        id: 'shape-arrange',
        label: ctx.t('tools.sheet.shapeArrange'),
        priority: 6,
        items: [
          {
            kind: 'button',
            id: 'shape-bring-front',
            label: ctx.t('tools.sheet.shapeBringFront'),
            icon: 'layerFront',
            size: 'large',
            onSelect: () => ctx.bringShapeFront(),
          },
          {
            kind: 'button',
            id: 'shape-send-back',
            label: ctx.t('tools.sheet.shapeSendBack'),
            icon: 'layerBack',
            size: 'large',
            onSelect: () => ctx.sendShapeBack(),
          },
          {
            kind: 'button',
            id: 'shape-remove',
            label: ctx.t('tools.sheet.shapeRemove'),
            icon: 'trash',
            size: 'large',
            onSelect: () => ctx.removeShape(),
          },
        ],
      },
    ],
  };
}

/**
 * Contextual 图表设置 tab: the chart overlay only renders the picture, so type / data / formatting /
 * export / delete all live here — exactly like the 形状格式 tab for shapes.
 */
function chartFormatTab(ctx: SheetRibbonContext, chart: ChartConfig): RibbonTab {
  const update = (patch: Partial<ChartConfig>) => ctx.updateChart(patch);
  const rangeLabel = buildRangeLabel(chart.range);
  const showAxes = supportsAxisTitles(chart.type);
  const showSecondary =
    supportsSecondaryAxis(chart.type) && (ctx.chartData?.series.length ?? 0) > 1;
  /**
   * 轴标题的写入：两个输入框共用一个 `axisTitles`，清空后要把整个字段去掉，
   * 否则快照里会留下 `{ x: undefined }` 这种空壳（导出侧会当成"没有"，但比较起来很吵）。
   */
  const patchAxisTitles = (patch: { x?: string; y?: string }) => {
    const next = { ...chart.axisTitles, ...patch };
    const cleaned =
      next.x || next.y
        ? { ...(next.x ? { x: next.x } : {}), ...(next.y ? { y: next.y } : {}) }
        : undefined;
    update({ axisTitles: cleaned });
  };
  const axisSelect = (axis: 'x' | 'y', labelKey: string) => {
    const axisLabel = ctx.t(labelKey);
    return {
      kind: 'select' as const,
      id: `axis-${axis}`,
      label: axisLabel,
      value: chart.axisTitles?.[axis] ?? '',
      width: 'sm' as const,
      editable: true,
      display: axisLabel,
      options: [],
      onChange: (value: string) =>
        patchAxisTitles(axis === 'x' ? { x: chartText(value) } : { y: chartText(value) }),
    };
  };
  const secondaryItem = {
    kind: 'toggle' as const,
    id: 'secondary',
    label: ctx.t('tools.sheet.chartSecondary'),
    hint: ctx.t('tools.sheet.chartSecondaryHint'),
    icon: 'chart',
    size: 'small' as const,
    active: chart.secondary === true,
    onSelect: () => update({ secondary: chart.secondary !== true }),
  };

  const groups: RibbonGroup[] = [
    {
      id: 'chart-type',
      label: ctx.t('tools.sheet.chartType'),
      priority: 9,
      items: [],
      rows: [
        [
          {
            kind: 'select',
            id: 'type',
            label: ctx.t('tools.sheet.chartType'),
            value: chart.type,
            width: 'sm',
            options: CHART_TYPES.map((type) => ({
              value: type,
              label: ctx.t(`tools.sheet.${CHART_TYPE_LABEL_KEY[type]}`),
            })),
            onChange: (value) => update({ type: value as ChartType }),
          },
        ],
      ],
    },
    {
      id: 'chart-data',
      label: ctx.t('tools.sheet.chartDataGroup'),
      priority: 8,
      items: [],
      rows: [
        [
          {
            kind: 'select',
            id: 'range',
            label: ctx.t('tools.sheet.chartRange'),
            value: rangeLabel,
            width: 'md',
            editable: true,
            display: rangeLabel,
            options: [],
            fromDraft: (draft) => (parseRangeLabel(draft) ? draft : rangeLabel),
            onChange: (value) => {
              const parsed = parseRangeLabel(value);
              if (parsed) update({ range: parsed });
            },
          },
          {
            kind: 'button',
            id: 'use-selection',
            label: ctx.t('tools.sheet.chartUseSelection'),
            icon: 'grid',
            size: 'small',
            onSelect: () => ctx.pickChartRange(),
          },
        ],
      ],
    },
    {
      id: 'chart-text',
      label: ctx.t('tools.sheet.chartTextGroup'),
      priority: 7,
      items: [],
      rows: [
        [
          {
            kind: 'select',
            id: 'title',
            label: ctx.t('tools.sheet.chartTitleLabel'),
            value: chart.title ?? '',
            width: 'md',
            editable: true,
            display: ctx.t('tools.sheet.chartTitlePlaceholder'),
            options: [],
            onChange: (value) => update({ title: chartText(value) }),
          },
        ],
        [
          {
            kind: 'select',
            id: 'legend',
            label: ctx.t('tools.sheet.chartLegendLabel'),
            value: chart.legend ?? 'bottom',
            width: 'sm',
            options: CHART_LEGEND_POSITIONS.map((position) => ({
              value: position,
              label: ctx.t(`tools.sheet.${CHART_LEGEND_LABEL_KEY[position]}`),
            })),
            onChange: (value) => update({ legend: value as ChartLegendPosition }),
          },
        ],
      ],
    },
  ];

  if (showAxes || showSecondary) {
    const rows: RibbonItem[][] = [];
    if (showAxes) {
      rows.push([
        axisSelect('x', 'tools.sheet.chartAxisX'),
        axisSelect('y', 'tools.sheet.chartAxisY'),
      ]);
    }
    if (showSecondary) rows.push([secondaryItem]);
    groups.push({
      id: 'chart-axis',
      label: ctx.t('tools.sheet.chartAxisGroup'),
      priority: 6,
      items: [],
      rows,
    });
  }

  groups.push(
    {
      id: 'chart-labels',
      label: ctx.t('tools.sheet.chartLabelsGroup'),
      priority: 5,
      items: [
        {
          kind: 'toggle',
          id: 'data-labels',
          label: ctx.t('tools.sheet.chartDataLabels'),
          size: 'large',
          active: chart.dataLabels === true,
          onSelect: () => update({ dataLabels: chart.dataLabels !== true }),
        },
        ...(chart.type !== 'pie'
          ? [
              {
                kind: 'toggle' as const,
                id: 'gridlines',
                label: ctx.t('tools.sheet.chartGridlines'),
                size: 'large' as const,
                active: chart.showGridlines !== false,
                onSelect: () => update({ showGridlines: chart.showGridlines === false }),
              },
            ]
          : []),
      ],
    },
    {
      id: 'chart-actions',
      label: ctx.t('tools.sheet.chartActionsGroup'),
      priority: 4,
      items: [
        {
          kind: 'button',
          id: 'export-png',
          label: ctx.t('tools.sheet.chartExportPng'),
          icon: 'download',
          size: 'large',
          onSelect: () => ctx.exportChart(),
        },
        {
          kind: 'button',
          id: 'remove',
          label: ctx.t('tools.sheet.chartRemove'),
          icon: 'trash',
          size: 'large',
          onSelect: () => ctx.removeChart(),
        },
      ],
    },
  );

  return {
    id: 'chart-format',
    label: ctx.t('tools.sheet.chartSettings'),
    groups,
  };
}

/**
 * The seven Excel tabs. Group ids are stable so `data-testid="ribbon-<group>-<item>"` selectors and
 * the low-priority groups of the overflow logic stay predictable.
 */
export function buildSheetRibbonTabs(ctx: SheetRibbonContext): RibbonTab[] {
  const format = ctx.format;
  // Office shows the *result* of the format in the list, so the user picks by sight instead of by name
  const numfmtOptions = NUMBER_FORMAT_PRESETS.map((preset) => ({
    value: preset.pattern,
    label: ctx.t(`tools.sheet.r.${preset.labelKey}`),
    preview: { hint: preset.sample },
  }));
  const activeNumberFormat = format?.numberFormat ?? '';

  const asItem = (id: SheetCommandId, size: 'large' | 'small' = 'small') => {
    const command = resolveCommand(ctx, id);
    // Commands with an `active` predicate are toggles: they keep their aria-pressed state visible
    return SHEET_COMMANDS[id].active
      ? {
          kind: 'toggle' as const,
          id: command.id,
          label: command.label,
          icon: command.icon,
          size,
          disabled: command.disabled,
          active: command.active,
          onSelect: command.run,
        }
      : {
          kind: 'button' as const,
          id: command.id,
          label: command.label,
          icon: command.icon,
          size,
          disabled: command.disabled,
          onSelect: command.run,
        };
  };

  /**
   * Border menu = "where" then "how thick". Picking a weight only arms it (Excel behaves the same);
   * the next preset click draws with it. Colour comes from the Format Cells dialog, because a colour
   * swatch inside a list would need a control the ribbon menu does not have.
   */
  const pendingBorder: BorderSpec = { style: ctx.borderStyle, color: ctx.borderColor };
  const borderMenu: RibbonMenuItem[] = [
    ...BORDER_PRESETS.map((preset) => ({
      id: preset.id,
      label: ctx.t(`tools.sheet.r.${preset.labelKey}`),
      icon: preset.icon,
      disabled: noHostOrBusy(ctx),
      onSelect: () => ctx.host?.applyBorder(preset.id, pendingBorder),
    })),
    ...BORDER_STYLES.map((style) => ({
      id: `border-style-${style.id}`,
      label: ctx.t(`tools.sheet.r.${style.labelKey}`),
      icon: 'borders',
      checked: ctx.borderStyle === style.id,
      disabled: noHostOrBusy(ctx),
      onSelect: () => ctx.setBorderStyle(style.id),
    })),
  ];

  const conditionalMenu: RibbonMenuItem[] = [
    {
      id: 'cf-manage',
      label: ctx.t('tools.sheet.r.manageRules'),
      icon: 'conditionalFormat',
      disabled: noHostOrBusy(ctx),
      onSelect: () => ctx.host?.openPanel('conditionalFormatting'),
    },
  ];

  const tabs: RibbonTab[] = [
    {
      id: 'home',
      label: ctx.t('tools.sheet.tab.home'),
      groups: [
        {
          id: 'clipboard',
          label: ctx.t('tools.sheet.grp.clipboard'),
          priority: 9,
          items: [
            {
              kind: 'split',
              id: 'paste-group',
              label: ctx.t('tools.sheet.r.paste'),
              icon: 'copy',
              disabled: noHostOrBusy(ctx),
              onSelect: ctx.actions.pasteFromClipboard,
              menu: menuItems(ctx, ['paste', 'copy', 'cut']),
            },
            asItem('copy'),
            asItem('cut'),
            // Excel keeps the painter here: one click paints once, the arrow offers the locked mode
            {
              kind: 'split',
              id: 'format-painter',
              label: ctx.t('tools.sheet.r.formatPainter'),
              icon: 'formatPainter',
              active: ctx.painterActive,
              disabled: editBlocked(ctx),
              onSelect: ctx.togglePainter,
              menu: [
                {
                  id: 'painter-once',
                  label: ctx.t('tools.sheet.r.painterOnce'),
                  checked: ctx.painterActive && !ctx.painterSticky,
                  onSelect: ctx.togglePainter,
                },
                {
                  id: 'painter-lock',
                  label: ctx.t('tools.sheet.r.painterLock'),
                  checked: ctx.painterSticky,
                  onSelect: ctx.lockPainter,
                },
              ],
            },
          ],
        },
        {
          id: 'font',
          label: ctx.t('tools.sheet.grp.font'),
          priority: 8,
          items: [],
          // Excel's font block is two rows: family + size (+ the two size steppers) on top, the
          // character buttons and the two colour pickers underneath. Row layout keeps the narrow
          // size box from leaving a hole under the wide family box.
          rows: [
            [
              {
                kind: 'select',
                id: 'font-family',
                label: ctx.t('tools.sheet.r.fontFamily'),
                value: format?.fontFamily ?? '',
                // Wide enough for "Microsoft YaHei"; Office's font box never truncates a family name
                width: 'md',
                disabled: editBlocked(ctx),
                listWidth: 'wide',
                options: fontPreviewOptions([
                  { value: '', label: ctx.t('tools.sheet.r.fontDefault') },
                  ...FONT_FAMILY_PRESETS.map((font) => ({ value: font, label: font })),
                ]),
                onChange: (value) => ctx.host?.applyFormat({ fontFamily: value || null }),
              },
              {
                kind: 'select',
                id: 'font-size',
                label: ctx.t('tools.sheet.r.fontSize'),
                value: format?.fontSize ? String(format.fontSize) : '',
                width: 'xs',
                disabled: editBlocked(ctx),
                options: [
                  ...(format?.fontSize && !FONT_SIZE_PRESETS.includes(format.fontSize)
                    ? [{ value: String(format.fontSize), label: String(format.fontSize) }]
                    : []),
                  ...FONT_SIZE_PRESETS.map((size) => ({
                    value: String(size),
                    label: String(size),
                  })),
                ],
                // Excel's size box accepts anything between 1 and 409, not only the presets; when the
                // selection carries no explicit size the box shows the sheet default
                editable: true,
                display: String(SHEET_DEFAULT_FONT_SIZE),
                onChange: (value) =>
                  ctx.host?.applyFormat({ fontSize: clampedFontSize(Number(value)) }),
              },
              asItem('growFont'),
              asItem('shrinkFont'),
            ],
            [
              asItem('bold'),
              asItem('italic'),
              asItem('underline'),
              asItem('strike'),
              {
                kind: 'split',
                id: 'borders',
                label: ctx.t('tools.sheet.r.borders'),
                icon: 'borders',
                // Small so it shares the icon row instead of forcing a column of its own
                size: 'small',
                disabled: noHostOrBusy(ctx),
                onSelect: () => ctx.host?.applyBorder('bottom', pendingBorder),
                menu: borderMenu,
              },
              {
                kind: 'color',
                id: 'fill-color',
                label: ctx.t('tools.sheet.r.fillColor'),
                icon: 'fillColor',
                size: 'small',
                value: format?.fill ?? null,
                disabled: editBlocked(ctx),
                onPick: (color) => ctx.host?.applyFormat({ fill: color }),
                onReset: () => ctx.host?.applyFormat({ fill: null }),
                resetLabel: ctx.t('tools.sheet.r.noFill'),
              },
              {
                kind: 'color',
                id: 'font-color',
                label: ctx.t('tools.sheet.r.fontColor'),
                icon: 'fontColor',
                size: 'small',
                value: format?.color ?? null,
                disabled: editBlocked(ctx),
                onPick: (color) => ctx.host?.applyFormat({ color }),
                onReset: () => ctx.host?.applyFormat({ color: null }),
                resetLabel: ctx.t('tools.sheet.r.autoColor'),
              },
            ],
          ],
        },
        {
          id: 'align',
          label: ctx.t('tools.sheet.grp.align'),
          priority: 6,
          items: [],
          // Two rows of four: vertical alignment + wrap on top, horizontal + merge below
          rows: [
            [asItem('alignTop'), asItem('alignMiddle'), asItem('alignBottom'), asItem('wrapText')],
            [
              asItem('alignLeft'),
              asItem('alignCenter'),
              asItem('alignRight'),
              {
                kind: 'split',
                id: 'merge',
                label: ctx.t('tools.sheet.r.mergeCenter'),
                icon: 'mergeCenter',
                size: 'small',
                active: format?.merged ?? false,
                disabled: noHostOrBusy(ctx),
                onSelect: () => ctx.host?.mergeSelection('center'),
                menu: menuItems(ctx, ['mergeCenter', 'mergeCells', 'mergeAcross', 'unmergeCells']),
              },
            ],
          ],
        },
        {
          id: 'number',
          label: ctx.t('tools.sheet.grp.number'),
          priority: 5,
          items: [],
          // Excel puts the Format Cells launcher on the 数字 group; keep that muscle memory
          ...(noHostOrBusy(ctx) ? {} : { onLauncher: ctx.actions.openFormatCells }),
          // One row: the format box followed by its five quick buttons, no half-empty column
          rows: [
            [
              {
                kind: 'select',
                id: 'number-format',
                label: ctx.t('tools.sheet.r.numberFormat'),
                value: activeNumberFormat,
                width: 'sm',
                disabled: noHostOrBusy(ctx),
                options: numfmtOptions,
                onChange: (value) => ctx.host?.applyNumberFormat(value || null),
              },
              asItem('currency'),
              asItem('percent'),
              asItem('thousand'),
              asItem('increaseDecimal'),
              asItem('decreaseDecimal'),
            ],
          ],
        },
        {
          id: 'styles',
          label: ctx.t('tools.sheet.grp.styles'),
          priority: 3,
          items: [
            {
              kind: 'split',
              id: 'conditional-format',
              label: ctx.t('tools.sheet.r.conditionalFormat'),
              icon: 'conditionalFormat',
              disabled: noHostOrBusy(ctx),
              onSelect: () => ctx.host?.openPanel('conditionalFormatting'),
              menu: conditionalMenu,
            },
            asItem('insertTable'),
          ],
        },
        {
          id: 'cells',
          label: ctx.t('tools.sheet.grp.cells'),
          priority: 2,
          items: [
            {
              kind: 'menu',
              id: 'insert-cells',
              label: ctx.t('tools.sheet.r.insertCells'),
              icon: 'insertCell',
              size: 'large',
              disabled: editBlocked(ctx),
              menu: menuItems(ctx, [
                'insertRowsAbove',
                'insertRowsBelow',
                'insertColumnsLeft',
                'insertColumnsRight',
              ]),
            },
            {
              kind: 'menu',
              id: 'delete-cells',
              label: ctx.t('tools.sheet.r.deleteCells'),
              icon: 'deleteCell',
              size: 'large',
              disabled: editBlocked(ctx),
              menu: menuItems(ctx, ['deleteRows', 'deleteColumns']),
            },
            {
              kind: 'menu',
              id: 'format-cells',
              label: ctx.t('tools.sheet.r.formatCells'),
              icon: 'rowHeight',
              size: 'large',
              disabled: editBlocked(ctx),
              menu: menuItems(ctx, ['autoFitRow', 'autoFitColumn', 'numberFormatCustom']),
            },
          ],
        },
        {
          id: 'editing',
          label: ctx.t('tools.sheet.grp.editing'),
          priority: 1,
          items: [
            asItem('autoSum', 'large'),
            {
              kind: 'menu',
              id: 'sort-filter',
              label: ctx.t('tools.sheet.r.sortFilter'),
              icon: 'sortAsc',
              size: 'large',
              disabled: editBlocked(ctx),
              // P1-5: the quick buttons stay one click away, the dialog holds multi-key sorting
              menu: menuItems(ctx, ['sortAsc', 'sortDesc', 'customSort', 'toggleFilter']),
            },
            {
              kind: 'split',
              id: 'clear',
              label: ctx.t('common.clear'),
              icon: 'trash',
              disabled: editBlocked(ctx),
              onSelect: () => ctx.host?.clearSelection(),
              menu: menuItems(ctx, ['clearContent', 'clearFormat']),
            },
            // Large: a small button here was the only item in the last column
            asItem('find', 'large'),
          ],
        },
      ],
    },
    {
      id: 'insert',
      label: ctx.t('tools.sheet.tab.insert'),
      groups: [
        {
          id: 'tables',
          label: ctx.t('tools.sheet.grp.tables'),
          // 删除表格 used to be reachable only from the old insert menu; with the menu reduced to the
          // file-level leftovers it belongs next to 插入表格.
          items: [
            asItem('pivotTable', 'large'),
            asItem('insertTable', 'large'),
            asItem('deleteTable', 'large'),
          ],
        },
        {
          id: 'illustrations',
          label: ctx.t('tools.sheet.grp.illustrations'),
          items: [
            asItem('insertImage', 'large'),
            asItem('insertShape', 'large'),
            asItem('insertChart', 'large'),
            asItem('insertFormula', 'large'),
            asItem('insertIcon', 'large'),
          ],
        },
        {
          id: 'links',
          label: ctx.t('tools.sheet.grp.links'),
          items: [asItem('hyperlink', 'large')],
        },
        {
          id: 'comment-group',
          label: ctx.t('tools.sheet.grp.comments'),
          items: [asItem('comment', 'large')],
        },
      ],
    },
    {
      id: 'layout',
      label: ctx.t('tools.sheet.tab.layout'),
      groups: [
        {
          id: 'page-setup',
          label: ctx.t('tools.sheet.grp.pageSetup'),
          onLauncher: ctx.actions.print,
          items: [asItem('print', 'large')],
        },
        {
          id: 'sheet-options',
          label: ctx.t('tools.sheet.grp.sheetOptions'),
          items: [asItem('toggleGridlines', 'large')],
        },
      ],
    },
    {
      id: 'formulas',
      label: ctx.t('tools.sheet.tab.formulas'),
      groups: [
        {
          id: 'function-library',
          label: ctx.t('tools.sheet.grp.functions'),
          items: [
            asItem('autoSum', 'large'),
            asItem('numberFormatCustom', 'large'),
            asItem('formulaAudit', 'large'),
          ],
        },
        {
          id: 'defined-names',
          label: ctx.t('tools.sheet.grp.names'),
          items: [asItem('openNames', 'large')],
        },
      ],
    },
    {
      id: 'data',
      label: ctx.t('tools.sheet.tab.data'),
      groups: [
        {
          id: 'sort-filter',
          label: ctx.t('tools.sheet.grp.sortFilter'),
          items: [
            asItem('sortAsc', 'large'),
            asItem('sortDesc', 'large'),
            asItem('toggleFilter', 'large'),
          ],
        },
        {
          id: 'data-tools',
          label: ctx.t('tools.sheet.grp.dataTools'),
          items: [asItem('dataValidation', 'large')],
        },
        {
          id: 'pivot-group',
          label: ctx.t('tools.sheet.grp.pivot'),
          items: [asItem('pivotTable', 'large')],
        },
      ],
    },
    {
      id: 'review',
      label: ctx.t('tools.sheet.tab.review'),
      groups: [
        {
          id: 'comments-group',
          label: ctx.t('tools.sheet.grp.comments'),
          items: [asItem('comment', 'large')],
        },
        {
          id: 'protect-group',
          label: ctx.t('tools.sheet.grp.protect'),
          items: [asItem('protect', 'large')],
        },
        {
          id: 'changes',
          label: ctx.t('tools.sheet.grp.changes'),
          items: [asItem('versions', 'large')],
        },
      ],
    },
    {
      id: 'view',
      label: ctx.t('tools.sheet.tab.view'),
      groups: [
        {
          id: 'freeze-group',
          label: ctx.t('tools.sheet.grp.views'),
          priority: 3,
          items: [
            {
              kind: 'split',
              id: 'freeze',
              label: ctx.t('tools.sheet.r.freezePanes'),
              icon: 'freeze',
              active: ctx.host?.getFreezeState() !== 'none' && ctx.host !== null,
              disabled: noHostOrBusy(ctx),
              onSelect: () => ctx.host?.setFreeze('both'),
              menu: menuItems(ctx, [
                'freezeTopRow',
                'freezeFirstColumn',
                'freezePanes',
                'unfreeze',
              ]),
            },
            asItem('toggleGridlines'),
          ],
        },
        {
          id: 'window',
          label: ctx.t('tools.sheet.grp.window'),
          priority: 2,
          items: [asItem('zoomOut'), asItem('zoomIn'), asItem('zoomReset')],
        },
        {
          id: 'show',
          label: ctx.t('tools.sheet.grp.show'),
          priority: 1,
          items: [asItem('present', 'large')],
        },
      ],
    },
  ];
  if (ctx.selectedShape) tabs.push(shapeFormatTab(ctx, ctx.selectedShape));
  else if (ctx.selectedChart) tabs.push(chartFormatTab(ctx, ctx.selectedChart));
  return tabs;
}

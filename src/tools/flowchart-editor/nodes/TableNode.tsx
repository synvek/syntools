import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import {
  applyStyleToDomSelection,
  parseRunsFromElement,
  queryDomSelectionFlags,
  renderRunsToElement,
  setSelectionOffsets,
} from '@/core/richText/dom';
import {
  getInlineRichTextSession,
  isRibbonNode,
  openInlineRichTextSession,
} from '@/core/richText/inlineSession';
import {
  mergeRichTextStyle,
  normalizeRichTextRuns,
  plainTextOfRuns,
  runsFromText,
  styleOfRun,
} from '@/core/richText/runs';
import { useFlowStore } from '../store';
import { nodeDashArrayOf } from '../ops';
import {
  TABLE_CELL_FONT_SIZE,
  hasRichLabelStyle,
  richRunStyle,
  tableCellBaseStyle,
  tableCellRuns,
} from '../model/richText';
import { TABLE_NODE_SIZE, type Align, type FlowNodeData, type TableData } from '../model/types';
import {
  cellAt,
  columnWidths,
  computeTableLayout,
  insertCol,
  insertRow,
  mergeCells,
  normalizeTable,
  removeCol,
  removeRow,
  rowHeights,
  splitCell,
} from '../model/table';

/** Table node anchors: one midpoint per side, for easy edge snapping */
const HANDLES: Array<{ id: string; position: Position }> = [
  { id: 't', position: Position.Top },
  { id: 'b', position: Position.Bottom },
  { id: 'l', position: Position.Left },
  { id: 'r', position: Position.Right },
];

interface CellRef {
  row: number;
  col: number;
}

function sumBefore(sizes: number[], index: number): number {
  let total = 0;
  for (let i = 0; i < index && i < sizes.length; i += 1) total += sizes[i];
  return total;
}

function spanSum(sizes: number[], from: number, count: number): number {
  let total = 0;
  for (let i = from; i < from + count && i < sizes.length; i += 1) total += sizes[i];
  return total;
}

/** Merge one more column to the right (unchanged when already at the boundary) */
function mergeRight(table: TableData, cell: CellRef): TableData {
  const t = normalizeTable(table);
  const current = t.cells?.[cell.row]?.[cell.col];
  if (!current) return t;
  const colSpan = current.colspan ?? 1;
  if (colSpan >= t.cols - cell.col) return t;
  return mergeCells(t, cell.row, cell.col, current.rowspan ?? 1, colSpan + 1);
}

function TableTool({
  testId,
  title,
  onClick,
  children,
}: {
  testId: string;
  title: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      title={title}
      aria-label={title}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="flex h-5 min-w-5 items-center justify-center rounded px-1 text-[10px] font-semibold text-gray-600 transition-colors hover:bg-blue-50 hover:text-blue-600 dark:text-gray-200 dark:hover:bg-blue-500/20"
    >
      {children}
    </button>
  );
}

/**
 * Table node: cells drawn as SVG, double-click to edit text in place with rich-text formatting.
 * Structural operations (row/column add & remove, merge/split) run from the toolbar shown inside a selected node;
 * the pure logic lives in `model/table.ts` and is independently unit-tested.
 */
function TableNodeComponent({ id, data, selected, width, height }: NodeProps) {
  const { t } = useTranslation();
  const d = data as FlowNodeData;
  const w = width ?? TABLE_NODE_SIZE.width;
  const h = height ?? TABLE_NODE_SIZE.height;

  const table = useMemo(() => normalizeTable(d.table), [d.table]);
  const boxes = useMemo(() => computeTableLayout(table), [table]);
  const colW = useMemo(() => columnWidths(table, w), [table, w]);
  const rowH = useMemo(() => rowHeights(table, h), [table, h]);

  const [active, setActive] = useState<CellRef | null>(null);
  const [editing, setEditing] = useState<CellRef | null>(null);
  const editingRef = useRef<CellRef | null>(null);
  const editingHostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  /** Latest node data / table for the inline editing session callbacks (avoids stale closures) */
  const latestRef = useRef({ data: d, table });
  latestRef.current = { data: d, table };
  const finishEditingRef = useRef<() => void>(() => undefined);

  const beginEditing = (cell: CellRef) => {
    if (editingRef.current) return;
    editingRef.current = cell;
    setEditing(cell);
  };

  const cancelEditing = () => {
    if (!editingRef.current) return;
    editingRef.current = null;
    setEditing(null);
  };

  const finishEditing = () => {
    const current = editingRef.current;
    if (!current) return;
    editingRef.current = null;
    const editor = editorRef.current;
    const { data: currentData, table: currentTable } = latestRef.current;
    const cell = cellAt(currentTable, current.row, current.col);
    const base = tableCellBaseStyle(currentData.style, cell);
    const runs = editor
      ? normalizeRichTextRuns(parseRunsFromElement(editor, base))
      : tableCellRuns(cell, base);
    const nextText = plainTextOfRuns(runs);
    const currentText = cell.text ?? '';
    const currentRich = Boolean(cell.textRuns && cell.textRuns.length > 0);
    const baseline = currentRich
      ? normalizeRichTextRuns(
          (cell.textRuns ?? []).map((run) => ({
            ...mergeRichTextStyle(base, styleOfRun(run)),
            text: run.text,
          })),
        )
      : runsFromText(currentText, base);
    const richNow = hasRichLabelStyle(runs, base);
    const richChanged =
      richNow !== currentRich || JSON.stringify(runs) !== JSON.stringify(baseline);
    const changedText = nextText !== currentText;
    setEditing(null);
    if (!changedText && !richChanged) return;
    useFlowStore
      .getState()
      .setTableCellText(id, current.row, current.col, nextText, true, richNow ? runs : undefined);
  };
  finishEditingRef.current = finishEditing;

  /**
   * Mount the contentEditable rich-text surface when a cell starts editing: render the stored runs and
   * open the shared inline rich-text session so ribbon commands format the live selection.
   */
  const editRow = editing?.row ?? null;
  const editCol = editing?.col ?? null;
  useEffect(() => {
    if (editRow === null || editCol === null) return;
    const editor = editorRef.current;
    if (!editor) return;
    const current = latestRef.current;
    const cell = cellAt(current.table, editRow, editCol);
    const base = tableCellBaseStyle(current.data.style, cell);
    const runs = tableCellRuns(cell, base);
    renderRunsToElement(editor, runs, base);
    editor.focus();
    const end = plainTextOfRuns(runs).length;
    setSelectionOffsets(editor, 0, end);
    const session = openInlineRichTextSession({
      root: editor,
      getBase: () => {
        const latest = latestRef.current;
        const currentCell = cellAt(latest.table, editRow, editCol);
        return tableCellBaseStyle(latest.data.style, currentCell);
      },
      // Nodes live inside React Flow's scaled viewport, so model px already matches screen px
      getScale: () => 1,
    });
    return () => session.dispose();
  }, [editRow, editCol]);

  // Clicking outside the editor and the ribbon commits editing (controls that never take focus would otherwise leave it open)
  useEffect(() => {
    if (editRow === null || editCol === null) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (editingHostRef.current?.contains(target)) return;
      if (isRibbonNode(target)) return;
      finishEditingRef.current();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [editRow, editCol]);

  const applyTable = (next: TableData) => useFlowStore.getState().setNodeTable(id, next, true);
  const target: CellRef = active ?? { row: table.rows - 1, col: table.cols - 1 };

  const stroke = selected ? '#1D4ED8' : d.style.stroke;
  const strokeWidth = selected ? d.style.strokeWidth + 0.8 : d.style.strokeWidth;
  const textColor = d.style.textColor ?? stroke;
  const lineHeight = d.style.lineHeight ?? 1.25;
  const justifyOf = (align: Align | undefined) =>
    align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start';

  const geom = (b: { row: number; col: number; rowSpan: number; colSpan: number }) => ({
    x: sumBefore(colW, b.col),
    y: sumBefore(rowH, b.row),
    bw: spanSum(colW, b.col, b.colSpan),
    bh: spanSum(rowH, b.row, b.rowSpan),
  });

  return (
    <div
      className="group/node relative"
      data-kind="table"
      data-testid="flowchart-table"
      style={{ width: w, height: h, cursor: 'grab' }}
      onDoubleClick={() => !editingRef.current && beginEditing(active ?? { row: 0, col: 0 })}
    >
      <svg
        width={w}
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        className="absolute inset-0"
        style={{
          opacity: d.style.opacity ?? 1,
          filter: d.style.shadow ? 'drop-shadow(0 2px 5px rgba(15,23,42,0.25))' : undefined,
        }}
      >
        {boxes.map((b) => {
          const { x, y, bw, bh } = geom(b);
          return (
            <rect
              key={`${b.row}-${b.col}`}
              x={x}
              y={y}
              width={bw}
              height={bh}
              fill={b.cell.fill ?? d.style.fill}
              stroke={stroke}
              strokeWidth={strokeWidth}
              strokeDasharray={nodeDashArrayOf(d.style.lineDash, strokeWidth)}
            />
          );
        })}
      </svg>

      {boxes.map((b) => {
        const { x, y, bw, bh } = geom(b);
        const isActive = active?.row === b.row && active?.col === b.col;
        const align = b.cell.align ?? d.style.align;
        const cellBase = tableCellBaseStyle(d.style, b.cell);
        const cellRuns = tableCellRuns(b.cell, cellBase);
        const cellText = plainTextOfRuns(cellRuns);
        const decoration =
          [cellBase.underline ? 'underline' : '', cellBase.strike ? 'line-through' : '']
            .filter(Boolean)
            .join(' ') || undefined;
        const justify = justifyOf(align);
        return (
          <div
            key={`t-${b.row}-${b.col}`}
            data-testid={`table-cell-${b.row}-${b.col}`}
            className="absolute flex items-center overflow-hidden px-1.5 text-[12px]"
            style={{
              left: x,
              top: y,
              width: bw,
              height: bh,
              color: textColor,
              justifyContent: justify,
              fontWeight: cellBase.bold ? 700 : 400,
              fontStyle: cellBase.italic ? 'italic' : 'normal',
              fontFamily: cellBase.font,
              textDecoration: decoration,
              whiteSpace: 'pre-wrap',
              lineHeight,
              boxShadow: isActive ? 'inset 0 0 0 2px rgba(29,78,216,0.7)' : undefined,
            }}
            onPointerDown={(e) => {
              // Must stop propagation: otherwise React Flow starts dragging the node and the double-click edit is swallowed
              e.stopPropagation();
              const current = editingRef.current;
              if (current && current.row === b.row && current.col === b.col) return;
              setActive({ row: b.row, col: b.col });
            }}
          >
            {editing && isActive ? (
              <div
                ref={editingHostRef}
                data-testid="flowchart-table-cell-editor-host"
                className="nodrag absolute inset-0 z-10 flex items-center overflow-hidden rounded-sm bg-white/95 px-1.5 dark:bg-gray-900/95"
                style={{ justifyContent: justify }}
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onBlur={(e) => {
                  const next = e.relatedTarget as Node | null;
                  if (e.currentTarget.contains(next) || isRibbonNode(next)) return;
                  finishEditingRef.current();
                }}
              >
                <div
                  ref={editorRef}
                  data-testid="flowchart-table-cell-editor"
                  role="textbox"
                  aria-label={t('tools.flowchart.editText')}
                  contentEditable
                  suppressContentEditableWarning
                  onKeyDown={(e) => {
                    // Stop propagation: a committed edit unmounts the editor synchronously, and an event bubbling to window
                    // would make global shortcuts mistake it for a canvas action
                    e.stopPropagation();
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      cancelEditing();
                      return;
                    }
                    // Enter inserts a newline (cells support multiple lines), ⌘/Ctrl+Enter submits
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      finishEditingRef.current();
                      return;
                    }
                    if ((e.metaKey || e.ctrlKey) && !e.altKey) {
                      const key = e.key.toLowerCase();
                      const flag =
                        key === 'b'
                          ? 'bold'
                          : key === 'i'
                            ? 'italic'
                            : key === 'u'
                              ? 'underline'
                              : null;
                      if (flag) {
                        e.preventDefault();
                        const root = editorRef.current;
                        if (!root) return;
                        const session = getInlineRichTextSession();
                        if (session && session.root === root) {
                          session.toggleFlag(flag);
                        } else {
                          const flags = queryDomSelectionFlags(root, cellBase);
                          applyStyleToDomSelection(root, cellBase, { [flag]: !flags[flag] }, 1);
                        }
                      }
                    }
                  }}
                  className="w-full outline-none"
                  style={{
                    color: textColor,
                    fontSize: TABLE_CELL_FONT_SIZE,
                    fontWeight: cellBase.bold ? 700 : 400,
                    fontStyle: cellBase.italic ? 'italic' : 'normal',
                    textDecoration: decoration,
                    textAlign: align,
                    fontFamily: cellBase.font,
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    lineHeight,
                    minHeight: TABLE_CELL_FONT_SIZE * lineHeight,
                    cursor: 'text',
                  }}
                />
              </div>
            ) : (
              <span
                data-testid={`table-cell-rich-${b.row}-${b.col}`}
                style={{
                  width: '100%',
                  whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere',
                  textAlign: align,
                }}
              >
                {cellText
                  ? cellRuns.map((run, index) => (
                      <span
                        key={`${index}-${run.text.slice(0, 8)}`}
                        style={richRunStyle(cellBase, run)}
                      >
                        {run.text}
                      </span>
                    ))
                  : null}
              </span>
            )}
          </div>
        );
      })}

      {selected ? (
        <div
          className="nodrag nopan absolute z-30 flex items-center gap-0.5 rounded-md border border-gray-200 bg-white/95 px-1 py-0.5 shadow-sm dark:border-gray-600 dark:bg-gray-800/95"
          style={{ top: -30, left: 0 }}
        >
          <TableTool
            testId="table-insert-row"
            title={t('tools.flowchart.tableInsertRow')}
            onClick={() => applyTable(insertRow(table, target.row))}
          >
            ↓+
          </TableTool>
          <TableTool
            testId="table-insert-col"
            title={t('tools.flowchart.tableInsertCol')}
            onClick={() => applyTable(insertCol(table, target.col))}
          >
            →+
          </TableTool>
          <TableTool
            testId="table-remove-row"
            title={t('tools.flowchart.tableRemoveRow')}
            onClick={() => applyTable(removeRow(table, target.row))}
          >
            ↓−
          </TableTool>
          <TableTool
            testId="table-remove-col"
            title={t('tools.flowchart.tableRemoveCol')}
            onClick={() => applyTable(removeCol(table, target.col))}
          >
            →−
          </TableTool>
          <TableTool
            testId="table-merge"
            title={t('tools.flowchart.tableMerge')}
            onClick={() => applyTable(mergeRight(table, target))}
          >
            ⤢
          </TableTool>
          <TableTool
            testId="table-split"
            title={t('tools.flowchart.tableSplit')}
            onClick={() => applyTable(splitCell(table, target.row, target.col))}
          >
            ⤡
          </TableTool>
        </div>
      ) : null}

      {selected ? (
        <NodeResizer
          minWidth={80}
          minHeight={40}
          onResizeStart={() => useFlowStore.getState().commit()}
        />
      ) : null}

      {HANDLES.map((handle) => (
        <Handle
          key={handle.id}
          id={handle.id}
          type="source"
          position={handle.position}
          className="!h-px !w-px !min-h-0 !min-w-0 !border-0 !bg-transparent"
        >
          <span className="absolute left-1/2 top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 cursor-crosshair rounded-full border-2 border-white bg-blue-500 ring-2 ring-blue-300/70 opacity-0 transition-opacity group-hover/node:opacity-100" />
        </Handle>
      ))}
    </div>
  );
}

export const TableNode = memo(TableNodeComponent);

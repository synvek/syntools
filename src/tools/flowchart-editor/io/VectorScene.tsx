import type { ReactElement } from 'react';
import {
  mergeRichTextStyle,
  plainTextOfRuns,
  styleOfRun,
  type RichTextRun,
  type RichTextStyle,
} from '@/core/richText/runs';
import { absoluteRectOf, stubPoint } from '../core';
import { resolveEdgeRecEndpoints } from '../model/edgeEndpoints';
import { paramGetterFor, shapeDefOf } from '../model/shapes';
import {
  TABLE_CELL_FONT_SIZE,
  nodeLabelBaseStyle,
  nodeLabelRuns,
  tableCellBaseStyle,
  tableCellRuns,
} from '../model/richText';
import { iconDefOf } from '../model/icons';
import { drawDecor, drawShape } from '../nodes/shapeDraw';
import { columnWidths, computeTableLayout, normalizeTable, rowHeights } from '../model/table';
import { normalizeEdgeStyle, polylinePath, type Point } from '../ops';
import { isContainerKind } from '../model/types';
import type { FlowEdgeRec, FlowNodeRec, FlowNodeStyle, FlowPage, ShapeKind } from '../model/types';

/**
 * Scene for self-drawn vector export: renders one page's data as pure SVG (shapes as paths, text as <text>).
 * It shares `drawShape` / `drawDecor` and the shape catalog with the canvas, so the export matches the screen;
 * and because it does not rely on DOM capture, the result is scalable, has selectable text and needs no page switching.
 */

export interface VectorSceneProps {
  page: FlowPage;
  /** Padding around the content */
  padding: number;
  /** Transparent background (a white backdrop is painted when off) */
  transparent: boolean;
}

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Compute the content bounding box of a page (including container child offsets) */
function vectorBoundsOf(page: FlowPage, padding: number): Bounds {
  const byId = new Map(page.nodes.map((n) => [n.id, n] as const));
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const node of page.nodes) {
    if (node.hidden === true) continue;
    const rect = absoluteRectOf(node, byId);
    minX = Math.min(minX, rect.x);
    minY = Math.min(minY, rect.y);
    maxX = Math.max(maxX, rect.x + rect.width);
    maxY = Math.max(maxY, rect.y + rect.height);
  }
  // Detached edge endpoints (free ends / standalone connectors) must be included in the exported bounds
  for (const edge of page.edges) {
    const endpoints = resolveEdgeRecEndpoints(edge, byId);
    if (!endpoints) continue;
    for (const endpoint of [endpoints.source, endpoints.target]) {
      if (endpoint.node) continue;
      minX = Math.min(minX, endpoint.point.x);
      minY = Math.min(minY, endpoint.point.y);
      maxX = Math.max(maxX, endpoint.point.x);
      maxY = Math.max(maxY, endpoint.point.y);
    }
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 1, height: 1 };
  return {
    x: minX - padding,
    y: minY - padding,
    width: maxX - minX + padding * 2,
    height: maxY - minY + padding * 2,
  };
}

/** Split rich runs into visual lines, keeping each segment's effective style */
function runsToLines(
  runs: readonly RichTextRun[],
  base: RichTextStyle,
): { text: string; style: RichTextStyle }[][] {
  const lines: { text: string; style: RichTextStyle }[][] = [[]];
  for (const run of runs) {
    const style = mergeRichTextStyle(base, styleOfRun(run));
    run.text.split('\n').forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part) lines[lines.length - 1]!.push({ text: part, style });
    });
  }
  return lines;
}

/** Text wrapping (multiple lines laid out as <tspan>), optionally as styled rich runs */
function TextLines({
  text,
  runs,
  baseStyle,
  x,
  y,
  width,
  height,
  style,
  baseline,
}: {
  text: string;
  runs?: readonly RichTextRun[];
  baseStyle?: RichTextStyle;
  x: number;
  y: number;
  width: number;
  height: number;
  style: FlowNodeStyle;
  baseline?: boolean;
}): ReactElement | null {
  const plain = runs ? plainTextOfRuns(runs) : text;
  if (!plain) return null;
  const richLines = runs && baseStyle ? runsToLines(runs, baseStyle) : null;
  const lines = richLines ?? text.split('\n').map((line) => line);
  const lineHeight = style.fontSize * (style.lineHeight ?? 1.25);
  const total = lineHeight * lines.length;
  const firstY = baseline
    ? y + height / 2 - total / 2 + lineHeight / 2
    : y + style.fontSize + (height - total) / 2;
  const anchor = style.align === 'center' ? 'middle' : style.align === 'right' ? 'end' : 'start';
  const tx =
    style.align === 'center' ? x + width / 2 : style.align === 'right' ? x + width - 6 : x + 6;

  if (richLines && baseStyle) {
    const baseFill = baseStyle.color ?? style.textColor ?? style.stroke;
    return (
      <text
        x={tx}
        y={firstY}
        fill={baseFill}
        fontSize={baseStyle.size ?? style.fontSize}
        fontWeight={baseStyle.bold ? 700 : 400}
        fontStyle={baseStyle.italic ? 'italic' : 'normal'}
        fontFamily={baseStyle.font}
        textAnchor={anchor}
        dominantBaseline="middle"
      >
        {richLines.map((line, i) => (
          <tspan key={i} x={tx} dy={i === 0 ? 0 : lineHeight}>
            {line.length > 0
              ? line.map((segment, j) => (
                  <tspan
                    key={j}
                    fill={segment.style.color ?? baseFill}
                    fontSize={segment.style.size ?? style.fontSize}
                    fontWeight={segment.style.bold ? 700 : 400}
                    fontStyle={segment.style.italic ? 'italic' : 'normal'}
                    fontFamily={segment.style.font}
                    textDecoration={
                      [
                        segment.style.underline ? 'underline' : '',
                        segment.style.strike ? 'line-through' : '',
                      ]
                        .filter(Boolean)
                        .join(' ') || undefined
                    }
                  >
                    {segment.text}
                  </tspan>
                ))
              : ' '}
          </tspan>
        ))}
      </text>
    );
  }

  return (
    <text
      x={tx}
      y={firstY}
      fill={style.textColor ?? style.stroke}
      fontSize={style.fontSize}
      fontWeight={style.bold ? 700 : 400}
      fontStyle={style.italic ? 'italic' : 'normal'}
      fontFamily={style.fontFamily}
      textAnchor={anchor}
      dominantBaseline="middle"
    >
      {lines.map((line, i) => (
        <tspan key={i} x={tx} dy={i === 0 ? 0 : lineHeight}>
          {typeof line === 'string' ? line || ' ' : ' '}
        </tspan>
      ))}
    </text>
  );
}

function ShapeNode({
  node,
  style,
  x,
  y,
  width,
  height,
}: {
  node: FlowNodeRec;
  style: FlowNodeStyle;
  x: number;
  y: number;
  width: number;
  height: number;
}): ReactElement {
  const def = shapeDefOf(node.data.kind);
  const labelBox =
    def && !isContainerKind(node.data.kind)
      ? def.labelBox?.(width, height, paramGetterFor(def, style, width, height))
      : undefined;
  return (
    <g
      transform={`translate(${round(x)} ${round(y)})`}
      opacity={style.opacity ?? 1}
      fill={style.fill}
      stroke={style.stroke}
      strokeWidth={style.strokeWidth}
    >
      {def ? drawShape(def, width, height, style) : <rect width={width} height={height} rx={4} />}
      {def ? (
        <g
          stroke={style.stroke}
          fill={style.stroke}
          strokeWidth={Math.max(1.5, style.strokeWidth - 0.5)}
        >
          {drawDecor(def, width, height, style)}
        </g>
      ) : null}
      {isContainerKind(node.data.kind) ? (
        <TextLines
          text={node.data.label}
          x={0}
          y={0}
          width={width}
          height={height}
          style={style}
          baseline
        />
      ) : (
        <TextLines
          text={node.data.label}
          runs={nodeLabelRuns(node.data)}
          baseStyle={nodeLabelBaseStyle(style)}
          x={labelBox?.x ?? 0}
          y={labelBox?.y ?? 0}
          width={labelBox?.width ?? width}
          height={labelBox?.height ?? height}
          style={style}
        />
      )}
    </g>
  );
}

function TableNode({
  node,
  style,
  x,
  y,
  width,
  height,
}: {
  node: FlowNodeRec;
  style: FlowNodeStyle;
  x: number;
  y: number;
  width: number;
  height: number;
}): ReactElement {
  const table = normalizeTable(node.data.table);
  const boxes = computeTableLayout(table);
  const colW = columnWidths(table, width);
  const rowH = rowHeights(table, height);
  const sum = (sizes: number[], from: number, count: number): number => {
    let total = 0;
    for (let i = from; i < from + count && i < sizes.length; i += 1) total += sizes[i];
    return total;
  };
  const before = (sizes: number[], index: number): number => sum(sizes, 0, index);

  return (
    <g transform={`translate(${round(x)} ${round(y)})`}>
      {boxes.map((b) => (
        <rect
          key={`${b.row}-${b.col}`}
          x={before(colW, b.col)}
          y={before(rowH, b.row)}
          width={sum(colW, b.col, b.colSpan)}
          height={sum(rowH, b.row, b.rowSpan)}
          fill={b.cell.fill ?? style.fill}
          stroke={style.stroke}
          strokeWidth={style.strokeWidth}
        />
      ))}
      {boxes
        .filter((b) => b.cell.text)
        .map((b) => {
          const baseStyle = tableCellBaseStyle(style, b.cell);
          return (
            <TextLines
              key={`t-${b.row}-${b.col}`}
              text={b.cell.text ?? ''}
              runs={tableCellRuns(b.cell, baseStyle)}
              baseStyle={baseStyle}
              x={before(colW, b.col)}
              y={before(rowH, b.row)}
              width={sum(colW, b.col, b.colSpan)}
              height={sum(rowH, b.row, b.rowSpan)}
              style={{
                ...style,
                fontSize: TABLE_CELL_FONT_SIZE,
                bold: baseStyle.bold === true,
                italic: baseStyle.italic === true,
                textColor: baseStyle.color,
                align: b.cell.align ?? style.align,
              }}
            />
          );
        })}
    </g>
  );
}

const ARROW_MARKER: Record<string, string> = {
  arrowclosed: 'vecArrowClosed',
  arrow: 'vecArrow',
  circle: 'vecCircle',
  diamond: 'vecDiamond',
  diamondHollow: 'vecDiamondHollow',
  triangle: 'vecTriangle',
  square: 'vecSquare',
  bar: 'vecBar',
};

/** Endpoint anchor → unit outward direction (used for line endpoints and arrow orientation) */
function edgePointsOf(
  edge: FlowEdgeRec,
  byId: Map<string, FlowNodeRec>,
): { points: Point[]; kind: ShapeKind } | null {
  const endpoints = resolveEdgeRecEndpoints(edge, byId);
  if (!endpoints) return null;
  const from = endpoints.source;
  const to = endpoints.target;
  const fromStub = from.node ? stubPoint(from.point, from.side) : from.point;
  const toStub = to.node ? stubPoint(to.point, to.side) : to.point;
  const mid = edge.waypoints?.map((p) => ({ x: p.x, y: p.y })) ?? [];
  const points = [fromStub, ...mid, toStub];
  return { points, kind: from.node?.data.kind ?? to.node?.data.kind ?? 'rect' };
}

function EdgeScene({
  edge,
  byId,
}: {
  edge: FlowEdgeRec;
  byId: Map<string, FlowNodeRec>;
}): ReactElement | null {
  const geometry = edgePointsOf(edge, byId);
  if (!geometry) return null;
  const style = normalizeEdgeStyle(edge.style);
  const d = polylinePath(geometry.points, style.type === 'smoothstep' ? 10 : 0);
  const markerEnd = style.endArrow === 'none' ? undefined : `url(#${ARROW_MARKER[style.endArrow]})`;
  const markerStart =
    style.startArrow === 'none' ? undefined : `url(#${ARROW_MARKER[style.startArrow]})`;
  const dash =
    style.dash === 'dashed' || style.dash === 'sketchDashed'
      ? '6 4'
      : style.dash === 'dotted'
        ? '2 3'
        : style.dash === 'dashdot'
          ? '8 4 2 4'
          : undefined;

  return (
    <g>
      <path
        d={d}
        fill="none"
        stroke={style.stroke}
        strokeWidth={style.strokeWidth}
        strokeDasharray={dash}
        markerEnd={markerEnd}
        markerStart={markerStart}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {edge.label ? (
        <TextLines
          text={edge.label}
          x={polylineMid(geometry.points).x - 40}
          y={polylineMid(geometry.points).y - 18}
          width={80}
          height={18}
          style={{
            fill: 'transparent',
            stroke: style.stroke,
            strokeWidth: 0,
            fontSize: 12,
            bold: false,
            italic: false,
            align: 'center',
            textColor: style.stroke,
          }}
        />
      ) : null}
    </g>
  );
}

function polylineMid(points: Point[]): Point {
  if (points.length === 0) return { x: 0, y: 0 };
  const mid = Math.max(0, Math.floor((points.length - 1) / 2));
  const a = points[mid];
  const b = points[mid + 1] ?? a;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function round(v: number): number {
  return Math.round(v * 100) / 100;
}

/** Pure SVG scene (for serialization with renderToStaticMarkup) */
export function VectorScene({ page, padding, transparent }: VectorSceneProps): ReactElement {
  const bounds = vectorBoundsOf(page, padding);
  const byId = new Map(page.nodes.map((n) => [n.id, n] as const));
  const visible = page.nodes.filter((n) => n.hidden !== true);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={round(bounds.width)}
      height={round(bounds.height)}
      viewBox={`${round(bounds.x)} ${round(bounds.y)} ${round(bounds.width)} ${round(bounds.height)}`}
    >
      <defs>
        <marker
          id="vecArrowClosed"
          markerWidth="10"
          markerHeight="10"
          refX="9"
          refY="5"
          orient="auto"
        >
          <path d="M0,0 L10,5 L0,10 Z" fill="context-stroke" />
        </marker>
        <marker id="vecArrow" markerWidth="10" markerHeight="10" refX="9" refY="5" orient="auto">
          <path d="M0,0 L10,5 L0,10" fill="none" stroke="context-stroke" strokeWidth={1.6} />
        </marker>
        <marker id="vecCircle" markerWidth="10" markerHeight="10" refX="6" refY="5" orient="auto">
          <circle cx={5} cy={5} r={4} fill="context-stroke" />
        </marker>
        <marker id="vecDiamond" markerWidth="12" markerHeight="12" refX="11" refY="6" orient="auto">
          <path d="M0,6 L6,0 L12,6 L6,12 Z" fill="context-stroke" />
        </marker>
        <marker
          id="vecDiamondHollow"
          markerWidth="12"
          markerHeight="12"
          refX="11"
          refY="6"
          orient="auto"
        >
          <path d="M0,6 L6,0 L12,6 L6,12 Z" fill="none" stroke="context-stroke" strokeWidth={1.4} />
        </marker>
        <marker
          id="vecTriangle"
          markerWidth="12"
          markerHeight="12"
          refX="11"
          refY="6"
          orient="auto"
        >
          <path d="M0,0 L12,6 L0,12 Z" fill="#ffffff" stroke="#0f172a" strokeWidth={1.2} />
        </marker>
        <marker id="vecSquare" markerWidth="10" markerHeight="10" refX="5" refY="5" orient="auto">
          <rect x={1} y={1} width={8} height={8} fill="context-stroke" />
        </marker>
        <marker id="vecBar" markerWidth="8" markerHeight="10" refX="4" refY="5" orient="auto">
          <path d="M4,0 L4,10" stroke="context-stroke" strokeWidth={2} />
        </marker>
      </defs>

      {transparent ? null : (
        <rect
          x={bounds.x}
          y={bounds.y}
          width={bounds.width}
          height={bounds.height}
          fill="#ffffff"
        />
      )}

      {visible
        .filter((n) => n.type === 'shape')
        .map((n) => {
          const rect = absoluteRectOf(n, byId);
          return (
            <ShapeNode
              key={n.id}
              node={n}
              style={n.data.style}
              x={rect.x}
              y={rect.y}
              width={rect.width}
              height={rect.height}
            />
          );
        })}

      {visible
        .filter((n) => n.type === 'icon')
        .map((n) => {
          const rect = absoluteRectOf(n, byId);
          const def = iconDefOf(n.data.iconId);
          return (
            <g
              key={n.id}
              transform={`translate(${round(rect.x)} ${round(rect.y)}) scale(${rect.width / 24} ${rect.height / 24})`}
            >
              {def ? (
                <g
                  fill="none"
                  stroke={n.data.style.textColor ?? n.data.style.stroke}
                  strokeWidth={1.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  {def.paths.map((p, i) => (
                    <path key={i} d={p} />
                  ))}
                </g>
              ) : null}
            </g>
          );
        })}

      {visible
        .filter((n) => n.type === 'image' && n.data.src)
        .map((n) => {
          const rect = absoluteRectOf(n, byId);
          return (
            <image
              key={n.id}
              href={n.data.src}
              x={round(rect.x)}
              y={round(rect.y)}
              width={round(rect.width)}
              height={round(rect.height)}
              preserveAspectRatio="xMidYMid meet"
            />
          );
        })}

      {visible
        .filter((n) => n.type === 'table')
        .map((n) => {
          const rect = absoluteRectOf(n, byId);
          return (
            <TableNode
              key={n.id}
              node={n}
              style={n.data.style}
              x={rect.x}
              y={rect.y}
              width={rect.width}
              height={rect.height}
            />
          );
        })}

      {page.edges.map((e) => (
        <EdgeScene key={e.id} edge={e} byId={byId} />
      ))}
    </svg>
  );
}

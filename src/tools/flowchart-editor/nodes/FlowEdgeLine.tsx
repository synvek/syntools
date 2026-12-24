import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  getSmoothStepPath,
  getStraightPath,
  Position,
  useReactFlow,
  type EdgeProps,
} from '@xyflow/react';
import { edgeStyleOf, polylineMidpoint, polylinePath, type Point } from '../ops';
import { useFlowStore } from '../store';
import { isFreeEndpointNodeId, sideBetween } from '../model/edgeEndpoints';
import type { AnchorSide } from '../model/shapeAnchors';
import {
  DEFAULT_EDGE_STYLE,
  EDGE_LABEL_POSITION_RATIO,
  type EdgeArrow,
  type FlowEdgeData,
  type EdgeLabelPosition,
  type FlowEdgeStyle,
} from '../model/types';

const BOX = 10;

/** Edge label slots: main label + source / target labels */
type LabelSlot = 'main' | 'source' | 'target';

/** Path sampling cache (keyed by the path string): avoids rebuilding a DOM measurement for the same path */
const pathPointCache = new Map<string, { el: SVGPathElement; length: number }>();

/**
 * Point at the given ratio along a path (0 = start, 1 = end).
 *
 * Solved with an off-screen `<path>`'s `getPointAtLength`, which works for straight / polyline / waypoint
 * orthogonal / bezier paths alike, with no per-type parametric equation to derive. The path string is the cache key,
 * so results are reused across pan/zoom (the path is unchanged); the cache is cleared wholesale when it grows too large.
 */
function pointOnPath(d: string, fraction: number): { x: number; y: number } | null {
  if (!d || typeof document === 'undefined') return null;
  let entry = pathPointCache.get(d);
  if (!entry) {
    try {
      const el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      el.setAttribute('d', d);
      const length = el.getTotalLength();
      if (!Number.isFinite(length) || length <= 0) return null;
      if (pathPointCache.size > 400) pathPointCache.clear();
      entry = { el, length };
      pathPointCache.set(d, entry);
    } catch {
      return null;
    }
  }
  try {
    const t = Math.min(1, Math.max(0, fraction));
    const p = entry.el.getPointAtLength(entry.length * t);
    return { x: p.x, y: p.y };
  } catch {
    return null;
  }
}

/** Polyline corner chamfer radius (used by smoothstep only; step keeps right angles) */
const POLYLINE_RADIUS = 10;

/** Arrow shapes (drawn in a 0..10 viewBox, colored with the edge stroke) */
function arrowShape(kind: EdgeArrow, color: string): ReactElement | null {
  switch (kind) {
    case 'arrowclosed':
      return <path d="M0,0 L10,5 L0,10 Z" fill={color} />;
    case 'arrow':
      return (
        <path
          d="M0,0 L10,5 L0,10"
          fill="none"
          stroke={color}
          strokeWidth={1.6}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      );
    case 'circle':
      return <circle cx={5} cy={5} r={4.2} fill={color} />;
    case 'diamond':
      return <path d="M0,5 L5,0 L10,5 L5,10 Z" fill={color} />;
    case 'diamondHollow':
      // Aggregation: hollow diamond (UML aggregation)
      return (
        <path
          d="M0,5 L5,0 L10,5 L5,10 Z"
          fill="none"
          stroke={color}
          strokeWidth={1.4}
          strokeLinejoin="round"
        />
      );
    case 'triangle':
      // Generalization / realization: hollow triangle (tip pointing outward)
      return (
        <path
          d="M9.4,5 L0.6,0.6 L0.6,9.4 Z"
          fill="none"
          stroke={color}
          strokeWidth={1.4}
          strokeLinejoin="round"
        />
      );
    case 'square':
      return <rect x={0.6} y={0.6} width={8.8} height={8.8} rx={1.2} fill={color} />;
    case 'bar':
      return <path d="M5,0 L5,10" stroke={color} strokeWidth={2.4} strokeLinecap="round" />;
    default:
      return null;
  }
}

/** Align the arrow tip with the path endpoint: triangle-like shapes align by the tip, other geometries are centered */
function refXOf(kind: EdgeArrow): number {
  return kind === 'arrowclosed' || kind === 'arrow' || kind === 'triangle' ? BOX : BOX / 2;
}

function EdgeMarker({ id, kind, color }: { id: string; kind: EdgeArrow; color: string }) {
  return (
    <marker
      id={id}
      viewBox={`0 0 ${BOX} ${BOX}`}
      markerWidth={16}
      markerHeight={16}
      refX={refXOf(kind)}
      refY={BOX / 2}
      orient="auto-start-reverse"
      markerUnits="userSpaceOnUse"
    >
      {arrowShape(kind, color)}
    </marker>
  );
}

/** Select only one edge in the store, syncing React Flow's selected flags (used when a drag starts on a connector) */
function selectEdgeOnly(id: string): void {
  useFlowStore.setState((s) => ({
    selectedEdges: [id],
    selectedNodes: [],
    edges: s.edges.map((e) =>
      Boolean(e.selected) === (e.id === id) ? e : { ...e, selected: e.id === id },
    ),
    nodes: s.nodes.some((n) => n.selected)
      ? s.nodes.map((n) => (n.selected ? { ...n, selected: false } : n))
      : s.nodes,
  }));
}

/** Side string → React Flow handle position (for detached endpoints) */
function positionOfSide(side: AnchorSide): Position {
  switch (side) {
    case 'l':
      return Position.Left;
    case 'r':
      return Position.Right;
    case 't':
      return Position.Top;
    default:
      return Position.Bottom;
  }
}

/**
 * Custom edge: builds the path from style.type and draws arrows from startArrow / endArrow,
 * so arrow styles are free of React Flow's built-in marker limits (solid/hollow/circle/diamond/square/bar).
 *
 * With `data.waypoints` present it switches to a polyline path (the orthogonal routing result), and labels become
 * HTML elements that can be double-clicked for in-place editing (rendered through EdgeLabelRenderer).
 */
export function FlowEdgeLine(props: EdgeProps) {
  const { t } = useTranslation();
  const {
    id,
    sourceX: attachedSourceX,
    sourceY: attachedSourceY,
    targetX: attachedTargetX,
    targetY: attachedTargetY,
    sourcePosition: attachedSourcePosition,
    targetPosition: attachedTargetPosition,
    label,
  } = props;
  const data = props.data as FlowEdgeData | undefined;
  // Detached endpoints carry their own canvas coordinates; attached ends use React Flow's anchor position
  const sourceX = data?.sourcePoint ? data.sourcePoint.x : attachedSourceX;
  const sourceY = data?.sourcePoint ? data.sourcePoint.y : attachedSourceY;
  const targetX = data?.targetPoint ? data.targetPoint.x : attachedTargetX;
  const targetY = data?.targetPoint ? data.targetPoint.y : attachedTargetY;
  const sourcePosition = data?.sourcePoint
    ? positionOfSide(sideBetween({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }))
    : attachedSourcePosition;
  const targetPosition = data?.targetPoint
    ? positionOfSide(sideBetween({ x: targetX, y: targetY }, { x: sourceX, y: sourceY }))
    : attachedTargetPosition;
  const style: FlowEdgeStyle = { ...DEFAULT_EDGE_STYLE, ...data?.style };
  // Selected state: thicker and highlighted stroke (custom edges use inline styles, so selection feedback is explicit here)
  const selected = props.selected === true;
  const strokeColor = selected ? '#2563EB' : style.stroke;
  const strokeWidth = selected ? style.strokeWidth + 1.5 : style.strokeWidth;
  /** Label slot currently being edited in place (null means none) */
  const [editingSlot, setEditingSlot] = useState<LabelSlot | null>(null);
  const [draft, setDraft] = useState('');
  // Only fully detached connectors (both ends free) can be dragged as a whole; attached ends stay on their shapes
  const movable = Boolean(
    data?.sourcePoint &&
    data?.targetPoint &&
    isFreeEndpointNodeId(props.source) &&
    isFreeEndpointNodeId(props.target),
  );
  const { getZoom } = useReactFlow();
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    base: { sourcePoint: Point; targetPoint: Point; waypoints?: Point[] };
    moved: boolean;
  } | null>(null);
  const [moving, setMoving] = useState(false);

  /** Write the whole connector geometry translated by the pointer delta from the drag start */
  const applyDragDelta = (
    dx: number,
    dy: number,
    base: NonNullable<typeof dragRef.current>['base'],
  ) => {
    useFlowStore.getState().setDetachedEdgeGeometry(id, {
      sourcePoint: { x: base.sourcePoint.x + dx, y: base.sourcePoint.y + dy },
      targetPoint: { x: base.targetPoint.x + dx, y: base.targetPoint.y + dy },
      ...(base.waypoints
        ? { waypoints: base.waypoints.map((p) => ({ x: p.x + dx, y: p.y + dy })) }
        : {}),
    });
  };

  /** Remove the temporary window drag listeners (kept until pointerup even if React Flow remounts the edge component) */
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const writeSnappedGeometry = (
    drag: NonNullable<typeof dragRef.current>,
    dx: number,
    dy: number,
  ) => {
    const st = useFlowStore.getState();
    const snap = (v: number) =>
      st.gridEnabled && st.gridSize > 1 ? Math.round(v / st.gridSize) * st.gridSize : Math.round(v);
    // Snap the moved source point to the grid and apply the same translation to the target/waypoints,
    // keeping the connector's shape (length / bends) intact
    const snappedSource = {
      x: snap(drag.base.sourcePoint.x + dx),
      y: snap(drag.base.sourcePoint.y + dy),
    };
    const finalDx = snappedSource.x - drag.base.sourcePoint.x;
    const finalDy = snappedSource.y - drag.base.sourcePoint.y;
    const base = drag.base;
    useFlowStore.getState().setDetachedEdgeGeometry(id, {
      sourcePoint: { x: base.sourcePoint.x + finalDx, y: base.sourcePoint.y + finalDy },
      targetPoint: { x: base.targetPoint.x + finalDx, y: base.targetPoint.y + finalDy },
      ...(base.waypoints
        ? {
            waypoints: base.waypoints.map((p) => ({ x: p.x + finalDx, y: p.y + finalDy })),
          }
        : {}),
    });
  };

  const onEdgePointerDown = (e: ReactPointerEvent<Element>) => {
    if (!movable || e.button !== 0) return;
    const stored = useFlowStore.getState().edges.find((edge) => edge.id === id);
    const storedData = stored?.data as FlowEdgeData | undefined;
    if (!storedData?.sourcePoint || !storedData.targetPoint) return;
    e.stopPropagation();
    dragCleanupRef.current?.();
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      base: {
        sourcePoint: { ...storedData.sourcePoint },
        targetPoint: { ...storedData.targetPoint },
        ...(storedData.waypoints
          ? { waypoints: storedData.waypoints.map((p) => ({ x: p.x, y: p.y })) }
          : {}),
      },
      moved: false,
    };
    // Listen on window with capture: the edge moves with the pointer, so relying on hit-testing (or pointer
    // capture, which is lost when React Flow remounts the edge component) would drop subsequent moves
    const move = (ev: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== ev.pointerId) return;
      const dxScreen = ev.clientX - drag.startX;
      const dyScreen = ev.clientY - drag.startY;
      if (!drag.moved) {
        if (Math.hypot(dxScreen, dyScreen) < 3) return;
        drag.moved = true;
        setMoving(true);
        useFlowStore.getState().commit();
        selectEdgeOnly(id);
      }
      ev.stopPropagation();
      ev.preventDefault();
      const zoom = getZoom() || 1;
      applyDragDelta(dxScreen / zoom, dyScreen / zoom, drag.base);
    };
    const up = (ev: PointerEvent) => {
      cleanup();
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== ev.pointerId) return;
      dragRef.current = null;
      if (!drag.moved) return;
      ev.stopPropagation();
      setMoving(false);
      const zoom = getZoom() || 1;
      writeSnappedGeometry(
        drag,
        (ev.clientX - drag.startX) / zoom,
        (ev.clientY - drag.startY) / zoom,
      );
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
  };

  const waypoints = data?.waypoints ?? [];
  let path: string;
  let labelX: number;
  let labelY: number;

  if (waypoints.length > 0) {
    const points: Point[] = [
      { x: sourceX, y: sourceY },
      ...waypoints.map((p) => ({ x: p.x, y: p.y })),
      { x: targetX, y: targetY },
    ];
    path = polylinePath(points, style.type === 'smoothstep' ? POLYLINE_RADIUS : 0);
    const mid = polylineMidpoint(points);
    labelX = mid.x;
    labelY = mid.y;
  } else {
    const params = { sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition };
    if (style.type === 'straight') {
      [path, labelX, labelY] = getStraightPath({ sourceX, sourceY, targetX, targetY });
    } else if (style.type === 'step') {
      // Right-angle polyline = rounded polyline with a radius of 0
      [path, labelX, labelY] = getSmoothStepPath({ ...params, borderRadius: 0 });
    } else if (style.type === 'smoothstep') {
      [path, labelX, labelY] = getSmoothStepPath(params);
    } else {
      [path, labelX, labelY] = getBezierPath(params);
    }
  }

  const startId = `${id}__start`;
  const endId = `${id}__end`;
  const text = typeof label === 'string' ? label : '';
  const sourceText = data?.sourceLabel ?? '';
  const targetText = data?.targetLabel ?? '';
  const labelPosition: EdgeLabelPosition = data?.labelPosition ?? 'center';

  /** Text and anchor point of the three labels: slots without text skip path sampling (zero cost) */
  const slots: Array<{
    slot: LabelSlot;
    text: string;
    x: number;
    y: number;
    testId: string;
  }> = [
    {
      slot: 'main',
      text,
      ...(labelPosition === 'center'
        ? { x: labelX, y: labelY }
        : (pointOnPath(path, EDGE_LABEL_POSITION_RATIO[labelPosition]) ?? {
            x: labelX,
            y: labelY,
          })),
      testId: 'edge-label',
    },
  ];
  if (sourceText) {
    const p = pointOnPath(path, EDGE_LABEL_POSITION_RATIO.nearSource) ?? {
      x: sourceX,
      y: sourceY,
    };
    slots.push({ slot: 'source', text: sourceText, x: p.x, y: p.y, testId: 'edge-label-source' });
  }
  if (targetText) {
    const p = pointOnPath(path, EDGE_LABEL_POSITION_RATIO.nearTarget) ?? {
      x: targetX,
      y: targetY,
    };
    slots.push({ slot: 'target', text: targetText, x: p.x, y: p.y, testId: 'edge-label-target' });
  }

  const commitLabel = (slot: LabelSlot) => {
    setEditingSlot(null);
    if (slot === 'main') {
      if (draft !== text) useFlowStore.getState().patchEdgeLabel(id, draft);
      return;
    }
    const prev = slot === 'source' ? sourceText : targetText;
    if (draft !== prev)
      useFlowStore
        .getState()
        .setEdgeLabelField(id, `${slot}Label` as 'sourceLabel' | 'targetLabel', draft);
  };

  return (
    <>
      <defs>
        {style.startArrow !== 'none' ? (
          <EdgeMarker id={startId} kind={style.startArrow} color={strokeColor} />
        ) : null}
        {style.endArrow !== 'none' ? (
          <EdgeMarker id={endId} kind={style.endArrow} color={strokeColor} />
        ) : null}
      </defs>
      <BaseEdge
        id={id}
        path={path}
        markerStart={style.startArrow !== 'none' ? `url(#${startId})` : undefined}
        markerEnd={style.endArrow !== 'none' ? `url(#${endId})` : undefined}
        style={{
          ...edgeStyleOf({ ...style, stroke: strokeColor, strokeWidth }),
          cursor: movable ? (moving ? 'grabbing' : 'move') : undefined,
        }}
        interactionWidth={0}
      />

      {/* Wide invisible hit area: selects the edge on click, and drags a fully detached connector as a whole */}
      <path
        d={path}
        fill="none"
        strokeOpacity={0}
        strokeWidth={20}
        className="react-flow__edge-interaction"
        style={{
          pointerEvents: 'stroke',
          cursor: movable ? (moving ? 'grabbing' : 'move') : undefined,
        }}
        onPointerDown={onEdgePointerDown}
      />

      {/* Edge labels: main label + source / target labels, double-click to edit in place (bypassing BaseEdge's SVG text for richer interaction) */}
      <EdgeLabelRenderer>
        {slots.map((s) => (
          <div
            key={s.slot}
            className="nodrag nopan absolute"
            style={{ transform: `translate(-50%, -50%) translate(${s.x}px, ${s.y}px)` }}
          >
            {editingSlot === s.slot ? (
              <input
                autoFocus
                value={draft}
                placeholder={t('tools.flowchart.edgeLabel')}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => commitLabel(s.slot)}
                onKeyDown={(e) => {
                  // Stop propagation: the input unmounts after submit, so global shortcuts do not mistake it for a canvas action
                  e.stopPropagation();
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitLabel(s.slot);
                  }
                  if (e.key === 'Escape') setEditingSlot(null);
                }}
                className="pointer-events-auto w-24 rounded border border-blue-400 bg-white px-1 py-0.5 text-center text-[11px] outline-none dark:bg-gray-900 dark:text-gray-100"
              />
            ) : s.text || (s.slot === 'main' && selected) ? (
              <button
                type="button"
                data-testid={s.testId}
                title={t('tools.flowchart.edgeLabel')}
                onPointerDown={movable ? onEdgePointerDown : undefined}
                onDoubleClick={() => {
                  setDraft(s.text);
                  setEditingSlot(s.slot);
                }}
                style={{ cursor: movable ? (moving ? 'grabbing' : 'move') : undefined }}
                className={`pointer-events-auto rounded border px-1 py-0.5 text-[11px] leading-tight shadow-sm transition-colors ${
                  s.text
                    ? 'border-gray-200 bg-white/95 text-gray-700 dark:border-gray-700 dark:bg-gray-900/95 dark:text-gray-200'
                    : 'border-dashed border-blue-300 bg-white/70 text-blue-500 dark:bg-gray-900/70'
                }`}
              >
                {s.text || '＋'}
              </button>
            ) : null}
          </div>
        ))}
      </EdgeLabelRenderer>
    </>
  );
}

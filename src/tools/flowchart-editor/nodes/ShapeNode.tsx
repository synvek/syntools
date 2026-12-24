import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  Handle,
  NodeResizer,
  Position,
  useUpdateNodeInternals,
  type NodeProps,
} from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import { useFlowStore } from '../store';
import { nodeTransformCss, safeLinkHref } from '../core';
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
import {
  DEFAULT_LINE_HEIGHT,
  VERTICAL_ALIGN_FLEX,
  type FlowNodeData,
  isContainerKind,
} from '../model/types';
import { paramGetterFor, paramValue, shapeDefOf, shapeSize } from '../model/shapes';
import {
  isOutlineAnchorHandle,
  resolveOutlineAnchor,
  shapeAnchors,
  shapeOutlineFillsBox,
  shapeOutlinePath,
} from '../model/shapeAnchors';
import type { AnchorSide } from '../model/shapeAnchors';
import {
  hasRichLabelStyle,
  nodeLabelBaseStyle,
  nodeLabelRuns,
  richRunStyle,
} from '../model/richText';
import { renderInlineMarkdown } from '../model/markdown';
import { AnchorCross } from './AnchorCross';
import { drawDecor, drawShape } from './shapeDraw';
import { ShapeAdjustHandles } from './ShapeAdjustHandles';
import { ShapeRotateHandle } from './ShapeRotateHandle';
import { nodeDashArrayOf } from '../ops';
import { useQuickConnect } from '../quickConnect';

/**
 * Free-edge anchors: 3 on each of the top and bottom sides (including near both corners), 1 on each side, 8 in total.
 * With ConnectionMode.Loose, any anchor can start or end an edge, close to Draw.io's free-connection feel.
 * The actual anchor points are projected onto each shape's real outline (see `model/shapeAnchors.ts`), so edges close
 * on diamonds, ellipses, polygons, paths, etc. instead of floating at bounding-box corners.
 */
const HANDLES: Array<{ id: string; position: Position }> = [
  { id: 't-l', position: Position.Top },
  { id: 't', position: Position.Top },
  { id: 't-r', position: Position.Top },
  { id: 'b-l', position: Position.Bottom },
  { id: 'b', position: Position.Bottom },
  { id: 'b-r', position: Position.Bottom },
  { id: 'l', position: Position.Left },
  { id: 'r', position: Position.Right },
];

/**
 * Place the 1px anchor box so React Flow's computed endpoint (`getHandlePosition`) lands exactly on `point`:
 *   Top: x + width/2, y            → box top-left = (point.x, point.y)
 *   Bottom: x + width/2, y + height → box top-left = (point.x, point.y - 1)
 *   Left: x, y + height/2          → box top-left = (point.x, point.y)
 *   Right: x + width, y + height/2 → box top-left = (point.x - 1, point.y)
 * All with a 1px box and the base CSS offsets neutralized via inline styles.
 */
function positionOfSide(side: AnchorSide): Position {
  switch (side) {
    case 't':
      return Position.Top;
    case 'b':
      return Position.Bottom;
    case 'l':
      return Position.Left;
    default:
      return Position.Right;
  }
}

function handleAnchorStyle(position: Position, point: { x: number; y: number }): CSSProperties {
  switch (position) {
    case Position.Top:
      return { left: point.x, top: point.y, transform: 'translate(-50%, 0)' };
    case Position.Bottom:
      return {
        left: point.x,
        top: point.y - 1,
        bottom: 'auto',
        transform: 'translate(-50%, 0)',
      };
    case Position.Left:
      return { left: point.x, top: point.y, transform: 'translate(0, -50%)' };
    default:
      return {
        left: point.x - 1,
        right: 'auto',
        top: point.y,
        transform: 'translate(0, -50%)',
      };
  }
}

/**
 * Hover quick-connect arrows (draw.io / ProcessOn style): one click creates a same-kind connected shape in that direction
 * and links it automatically. Only shown for plain shapes, not containers (swimlane/group).
 */
const QUICK_DIRS: Array<{
  dir: 'up' | 'down' | 'left' | 'right';
  pos: React.CSSProperties;
  rotate: number;
}> = [
  { dir: 'up', pos: { left: '50%', top: -18, transform: 'translate(-50%, -50%)' }, rotate: 0 },
  {
    dir: 'down',
    pos: { left: '50%', bottom: -18, transform: 'translate(-50%, 50%)' },
    rotate: 180,
  },
  { dir: 'left', pos: { left: -18, top: '50%', transform: 'translate(-50%, -50%)' }, rotate: -90 },
  { dir: 'right', pos: { right: -18, top: '50%', transform: 'translate(50%, -50%)' }, rotate: 90 },
];

/**
 * Hold Shift to resize proportionally: NodeResizer only has a static `keepAspectRatio`,
 * so the global Shift state is tracked and passed in on demand. Listeners are mounted only while a node is selected.
 */
function useShiftHeld(enabled: boolean): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setHeld(false);
      return;
    }
    const isShift = (e: KeyboardEvent) => e.key === 'Shift';
    const onDown = (e: KeyboardEvent) => {
      if (isShift(e)) setHeld(true);
    };
    const onUp = (e: KeyboardEvent) => {
      if (isShift(e)) setHeld(false);
    };
    const onBlur = () => setHeld(false);
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [enabled]);
  return held;
}

function ShapeNodeComponent({ id, data, selected, width, height }: NodeProps) {
  const { t } = useTranslation();
  const d = data as FlowNodeData;
  const def = shapeDefOf(d.kind);
  // A definite size is required: relying on a percentage height from the parent container would collapse the node to 0 height and hide it
  const fallback = shapeSize(d.kind);
  const w = width ?? fallback.width;
  const h = height ?? fallback.height;
  /** Anchor points on the shape outline (shared with core.anchorOf so edges/jumps/export all agree) */
  const handlePoints = shapeAnchors(d.kind, w, h, d.style);
  /** Dynamic outline anchor handles used by edges attached to this node (edges declare them in source/targetHandle) */
  const dynamicHandleKey = useFlowStore((s) => {
    let key = '';
    for (const e of s.edges) {
      if (e.source === id && isOutlineAnchorHandle(e.sourceHandle)) key += `|${e.sourceHandle}`;
      if (e.target === id && isOutlineAnchorHandle(e.targetHandle)) key += `|${e.targetHandle}`;
    }
    return key;
  });
  const dynamicHandles = useMemo(
    () =>
      dynamicHandleKey
        ? Array.from(new Set(dynamicHandleKey.split('|').filter(Boolean))).sort()
        : [],
    [dynamicHandleKey],
  );
  const dynamicHandlePoints = dynamicHandles.map((handleId) => {
    const resolved = resolveOutlineAnchor(d.kind, w, h, handleId, d.style);
    return {
      handleId,
      resolved,
      position: resolved ? positionOfSide(resolved.side) : Position.Top,
    };
  });
  const handleLayoutKey = [
    ...HANDLES.map((handle) => {
      const point = handlePoints[handle.id];
      return point ? `${handle.id}:${point.x.toFixed(2)},${point.y.toFixed(2)}` : handle.id;
    }),
    ...dynamicHandlePoints.map(({ handleId, resolved, position }) =>
      resolved
        ? `${handleId}:${position}:${resolved.point.x.toFixed(2)},${resolved.point.y.toFixed(2)}`
        : handleId,
    ),
  ].join('|');
  const updateNodeInternals = useUpdateNodeInternals();
  /**
   * Anchor positions depend on shape kind, size and adjustable parameters; when they change, React Flow must
   * re-measure the handles, otherwise edges would keep ending at the stale locations.
   */
  useEffect(() => {
    if (!isContainerKind(d.kind)) updateNodeInternals(id);
  }, [id, d.kind, handleLayoutKey, updateNodeInternals]);
  /**
   * Whether this shape is an endpoint of a selected edge. If so the four quick-connect arrows are hidden:
   * they overlap the edge-reconnect endpoint circles (and the node layer is above), stealing their pointer events.
   * Only affects endpoint shapes; quick-connect arrows on other shapes and all edge anchors stay usable.
   */
  const endpointOfSelectedEdge = useFlowStore((s) => {
    if (s.selectedEdges.length === 0) return false;
    const sel = new Set(s.selectedEdges);
    return s.edges.some((e) => sel.has(e.id) && (e.source === id || e.target === id));
  });
  /** Render adjust handles only when this node is the single selection, avoiding stacked handles on multi-select */
  const soleSelected = useFlowStore(
    (s) => s.selectedNodes.length === 1 && s.selectedNodes.includes(id),
  );
  /** Hold Shift to resize proportionally (keyboard listeners only while selected) */
  const shiftHeld = useShiftHeld(selected === true);
  /** Number of direct children inside the container (shown in the title bar when collapsed; always 0 for non-containers) */
  const childCount = useFlowStore((s) =>
    isContainerKind(d.kind) ? s.nodes.filter((n) => n.parentId === id).length : 0,
  );
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(false);
  const editorRef = useRef<HTMLDivElement>(null);
  const editingHostRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  /** Latest node data for the inline editing session callbacks (avoids stale closures) */
  const latestRef = useRef({ data: d });
  latestRef.current = { data: d };
  /** Actual font size after auto-shrink (null means the original size fits without overflow) */
  const [fitFontSize, setFitFontSize] = useState<number | null>(null);
  const finishEditingRef = useRef<() => void>(() => undefined);

  const beginEditing = () => {
    if (editingRef.current) return;
    editingRef.current = true;
    setEditing(true);
  };

  const cancelEditing = () => {
    if (!editingRef.current) return;
    editingRef.current = false;
    setEditing(false);
  };

  const finishEditing = () => {
    if (!editingRef.current) return;
    editingRef.current = false;
    const editor = editorRef.current;
    const current = latestRef.current.data;
    const base = nodeLabelBaseStyle(current.style);
    const runs = editor
      ? normalizeRichTextRuns(parseRunsFromElement(editor, base))
      : nodeLabelRuns(current);
    const nextText = plainTextOfRuns(runs);
    const currentText = current.label ?? '';
    const currentRich = Boolean(current.textRuns && current.textRuns.length > 0);
    const baseline = currentRich
      ? normalizeRichTextRuns(
          (current.textRuns ?? []).map((run) => ({
            ...mergeRichTextStyle(base, styleOfRun(run)),
            text: run.text,
          })),
        )
      : runsFromText(currentText, base);
    const richNow = hasRichLabelStyle(runs, base);
    const richChanged =
      richNow !== currentRich || JSON.stringify(runs) !== JSON.stringify(baseline);
    const changedText = nextText !== currentText;
    setEditing(false);
    if (!changedText && !richChanged) return;
    useFlowStore.getState().setNodeLabelText(id, nextText, richNow ? runs : undefined, true);
  };
  finishEditingRef.current = finishEditing;

  /**
   * Mount the contentEditable rich-text surface when editing starts: render the stored runs and
   * open the shared inline rich-text session so ribbon commands format the live selection.
   */
  useEffect(() => {
    if (!editing) return;
    const editor = editorRef.current;
    if (!editor) return;
    const current = latestRef.current.data;
    const base = nodeLabelBaseStyle(current.style);
    const runs = nodeLabelRuns(current);
    renderRunsToElement(editor, runs, base);
    editor.focus();
    const end = plainTextOfRuns(runs).length;
    setSelectionOffsets(editor, 0, end);
    const session = openInlineRichTextSession({
      root: editor,
      getBase: () => nodeLabelBaseStyle(latestRef.current.data.style),
      // Nodes live inside React Flow's scaled viewport, so model px already matches screen px
      getScale: () => 1,
    });
    return () => session.dispose();
  }, [editing]);

  // Clicking outside the editor and the ribbon commits editing (controls that never take focus would otherwise leave it open)
  useEffect(() => {
    if (!editing) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (editingHostRef.current?.contains(target)) return;
      if (isRibbonNode(target)) return;
      finishEditingRef.current();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [editing]);

  const style = d.style;
  const strokeWidth = style.strokeWidth;
  const textColor = style.textColor ?? style.stroke;
  const isContainer = isContainerKind(d.kind);
  const isGroup = d.kind === 'group';
  // Vertical swimlanes and groups have the title bar on top; horizontal swimlanes on the left
  const headerOnTop = def?.draw === 'laneV' || isGroup;
  // Swimlane title bar thickness (adjustable parameter laneHeader)
  const laneHeader = def ? paramValue(def, style, 'laneHeader', w, h) : 40;
  /**
   * Node transform (rotation / mirror): a pure CSS transform applied only to the inner shape + text container.
   * Geometry and edge anchors keep the unrotated axis-aligned bounding box (matching draw.io's bbox behavior);
   * the resize frame / adjust handles / edge anchors stay on the outer layer, always axis-aligned and hit-testable.
   */
  const transform = nodeTransformCss(style);
  /**
   * Non-rectangular shapes have a selection outline that follows their real contour, leaving the axis-aligned
   * resize handle area unframed; add a thin opaque dashed bounding outline so the handles sit on a visible box.
   * Rectangular shapes already have their outline on the handle frame, so no second frame is drawn for them.
   */
  const showBoundsFrame =
    selected === true && Boolean(def) && !shapeOutlineFillsBox(d.kind, w, h, style);
  /** Container collapsed: keep only the title bar; child nodes are hidden by the canvas layer (see FlowCanvas's derived nodes) */
  const collapsed = isContainer && d.collapsed === true;
  /** Vertical text alignment (defaults to middle, matching legacy behavior) */
  const justify = VERTICAL_ALIGN_FLEX[style.verticalAlign ?? 'middle'];
  const textLineHeight = style.lineHeight ?? DEFAULT_LINE_HEIGHT;
  const href = safeLinkHref(style.link);
  /**
   * Shape-specific text area (e.g. a lifeline's header rectangle). Shapes without one keep using the
   * whole node box; both the editor textarea and the committed label share this area.
   */
  const labelBox = def?.labelBox ? def.labelBox(w, h, paramGetterFor(def, style, w, h)) : null;
  const labelAreaStyle: CSSProperties = labelBox
    ? { left: labelBox.x, top: labelBox.y, width: labelBox.width, height: labelBox.height }
    : { inset: 0 };
  /** Base rich-text style and materialized runs of the label */
  const baseLabelStyle = nodeLabelBaseStyle(style);
  const labelRuns = nodeLabelRuns(d);
  const labelText = plainTextOfRuns(labelRuns);
  /** Custom run sizes scale with the auto-shrink result; base-sized runs simply inherit the container size */
  const labelSizeScale = (fitFontSize ?? style.fontSize) / style.fontSize;
  const baseTextDecoration =
    [baseLabelStyle.underline ? 'underline' : '', baseLabelStyle.strike ? 'line-through' : '']
      .filter(Boolean)
      .join(' ') || 'none';

  /**
   * Text auto-shrink: when content overflows, binary-search the largest font size that fits (floor 8px).
   *
   * Font sizes are tried directly on the DOM to measure (avoiding a React re-render per candidate),
   * and the state is written once after convergence. Node size changes recompute via the width/height dependencies,
   * so no extra ResizeObserver is needed.
   */
  useLayoutEffect(() => {
    const el = labelRef.current;
    if (!el || editing || style.autoShrink !== true) {
      setFitFontSize(null);
      return;
    }
    const base = style.fontSize;
    const restore = () => {
      el.style.fontSize = `${base}px`;
    };
    const fits = (size: number) => {
      el.style.fontSize = `${size}px`;
      return el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1;
    };
    if (fits(base)) {
      restore();
      setFitFontSize(null);
      return;
    }
    let lo = 8;
    let hi = base;
    for (let i = 0; i < 8 && hi - lo > 0.5; i += 1) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) lo = mid;
      else hi = mid;
    }
    restore();
    setFitFontSize(Math.max(8, Math.round(lo * 2) / 2));
  }, [style.autoShrink, style.fontSize, style.lineHeight, d.label, d.textRuns, w, h, editing]);

  return (
    <div
      ref={rootRef}
      className={`group/node relative${collapsed ? ' flow-node-collapsed' : ''}`}
      // Convenient for style hooks and end-to-end assertions on "current shape kind / collapsed state"
      data-kind={d.kind}
      data-collapsed={collapsed ? 'true' : undefined}
      onDoubleClick={() => {
        if (!isContainer) beginEditing();
      }}
      style={{ width: w, height: h, cursor: 'grab' }}
    >
      <div
        className="absolute inset-0"
        data-testid="flowchart-node-transform"
        data-rotation={style.rotation ? String(style.rotation) : undefined}
        style={{ transform, transformOrigin: 'center' }}
      >
        <svg
          width={w}
          height={h}
          viewBox={`0 0 ${w} ${h}`}
          className="absolute inset-0 overflow-visible"
          style={
            style.shadow ? { filter: 'drop-shadow(0 2px 5px rgba(15,23,42,0.25))' } : undefined
          }
        >
          <g
            fill={style.fill}
            stroke={style.stroke}
            strokeWidth={strokeWidth}
            fillOpacity={style.opacity ?? 1}
            strokeDasharray={nodeDashArrayOf(style.lineDash, strokeWidth)}
          >
            {def ? drawShape(def, w, h, style) : <rect x={0} y={0} width={w} height={h} rx={4} />}
          </g>
          {def ? (
            // fill takes the stroke color so decorations such as the solid inner circle of "activity final" follow the theme;
            // existing decorations all set fill:'none' explicitly, so they are unaffected.
            <g
              stroke={style.stroke}
              fill={style.stroke}
              strokeWidth={Math.max(1.5, strokeWidth - 0.5)}
            >
              {drawDecor(def, w, h, style)}
            </g>
          ) : null}
          {selected && def ? (
            // Clear selection outline: slightly thinner dashed line instead of thickening/recoloring the shape stroke
            <path
              data-testid="flowchart-selection-outline"
              d={shapeOutlinePath(d.kind, w, h, style)}
              fill="none"
              stroke="#2563EB"
              strokeWidth={1.5}
              strokeDasharray="5 4"
              strokeLinecap="round"
              strokeLinejoin="round"
              pointerEvents="none"
            />
          ) : null}
        </svg>

        {isContainer ? (
          headerOnTop ? (
            <div
              className="absolute left-0 top-0 flex items-center gap-1 truncate px-3 text-[13px] font-semibold"
              style={{
                height: isGroup ? 26 : laneHeader,
                width: w,
                color: style.stroke,
              }}
            >
              <span className="truncate">{d.label}</span>
            </div>
          ) : (
            <div
              className="absolute left-0 top-0 flex items-center justify-center text-[13px] font-semibold"
              style={{
                width: laneHeader,
                height: h,
                color: style.stroke,
                writingMode: 'vertical-rl',
              }}
            >
              {d.label}
            </div>
          )
        ) : editing ? (
          // Rich-text contentEditable: Enter inserts a newline, ⌘/Ctrl+Enter commits, Esc cancels, blur/outside click commits
          <div
            ref={editingHostRef}
            data-testid="flowchart-label-editor-host"
            className="nodrag absolute z-10 flex flex-col overflow-hidden px-2"
            style={{
              ...labelAreaStyle,
              justifyContent: justify,
              background: style.labelBackground ?? 'rgba(255, 255, 255, 0.92)',
              borderRadius: style.labelBackground ? 3 : undefined,
            }}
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
              data-testid="flowchart-label-editor"
              role="textbox"
              aria-label={t('tools.flowchart.editText')}
              contentEditable
              suppressContentEditableWarning
              onKeyDown={(e) => {
                // Must stop propagation: a committed edit unmounts the editor synchronously, and an event bubbling to window
                // would make global shortcuts mistake it for a canvas action (Enter would create another connected node)
                e.stopPropagation();
                if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelEditing();
                  return;
                }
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
                      const flags = queryDomSelectionFlags(root, baseLabelStyle);
                      applyStyleToDomSelection(root, baseLabelStyle, { [flag]: !flags[flag] }, 1);
                    }
                  }
                }
              }}
              className="w-full outline-none"
              style={{
                color: baseLabelStyle.color ?? textColor,
                fontSize: style.fontSize,
                fontWeight: style.bold ? 700 : 400,
                fontStyle: style.italic ? 'italic' : 'normal',
                textDecoration: labelText ? undefined : baseTextDecoration,
                textAlign: style.align,
                fontFamily: style.fontFamily,
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                lineHeight: textLineHeight,
                minHeight: style.fontSize * textLineHeight,
                cursor: 'text',
              }}
            />
          </div>
        ) : (
          <div
            ref={labelRef}
            data-testid="flowchart-node-label"
            className="pointer-events-none absolute flex flex-col overflow-hidden px-2"
            style={{
              ...labelAreaStyle,
              color: textColor,
              fontSize: fitFontSize ?? style.fontSize,
              fontWeight: style.bold ? 700 : 400,
              fontStyle: style.italic ? 'italic' : 'normal',
              textAlign: style.align,
              fontFamily: style.fontFamily,
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              lineHeight: textLineHeight,
              justifyContent: justify,
              background: style.labelBackground,
              borderRadius: style.labelBackground ? 3 : undefined,
            }}
          >
            {href ? (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className={`pointer-events-auto inline-block underline decoration-dotted underline-offset-2${
                  style.align === 'center'
                    ? ' self-center'
                    : style.align === 'right'
                      ? ' self-end'
                      : ' self-start'
                }`}
                onClick={(e) => e.stopPropagation()}
              >
                {d.label || href}
              </a>
            ) : style.textFormat === 'markdown' && d.label ? (
              <span
                data-testid="flowchart-markdown-label"
                className="pointer-events-none [&_a]:pointer-events-auto [&_a]:underline [&_a]:decoration-dotted [&_a]:underline-offset-2 [&_code]:rounded [&_code]:bg-black/5 [&_code]:px-0.5"
                dangerouslySetInnerHTML={{ __html: renderInlineMarkdown(d.label) }}
              />
            ) : (
              <span
                data-testid="flowchart-rich-label"
                style={{ width: '100%', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
              >
                {labelText
                  ? labelRuns.map((run, index) => (
                      <span
                        key={`${index}-${run.text.slice(0, 8)}`}
                        style={richRunStyle(baseLabelStyle, run, labelSizeScale)}
                      >
                        {run.text}
                      </span>
                    ))
                  : ' '}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Bounding-box dashed frame for non-rectangular selected shapes (frames the resize handles) */}
      {showBoundsFrame ? (
        <svg
          width={w}
          height={h}
          viewBox={`0 0 ${w} ${h}`}
          className="pointer-events-none absolute inset-0 overflow-visible"
          aria-hidden="true"
        >
          <rect
            data-testid="flowchart-selection-bounds"
            x={0.5}
            y={0.5}
            width={Math.max(0, w - 1)}
            height={Math.max(0, h - 1)}
            fill="none"
            stroke="#3B82F6"
            strokeWidth={1}
            strokeDasharray="3 3"
            strokeLinecap="round"
            pointerEvents="none"
          />
        </svg>
      ) : null}

      {/* Collapsed badge: shows how many child nodes are hidden, so content does not look lost */}
      {collapsed && childCount > 0 ? (
        <span
          className="nodrag absolute z-30 rounded bg-slate-200 px-1 text-[10px] leading-4 text-slate-600 dark:bg-slate-700 dark:text-slate-200"
          style={{ right: 22, top: 3 }}
          data-testid="flowchart-collapsed-count"
        >
          {childCount}
        </span>
      ) : null}

      {/* Container collapse / expand toggle: always visible, independent of selection */}
      {isContainer ? (
        <button
          type="button"
          data-testid="flowchart-collapse-toggle"
          aria-label={t(
            collapsed ? 'tools.flowchart.expandContainer' : 'tools.flowchart.collapseContainer',
          )}
          title={t(
            collapsed ? 'tools.flowchart.expandContainer' : 'tools.flowchart.collapseContainer',
          )}
          className="nodrag nopan absolute z-30 flex h-4 w-4 items-center justify-center rounded border border-gray-300 bg-white text-[11px] font-bold leading-none text-gray-600 shadow-sm transition-colors hover:bg-gray-100 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"
          style={{ right: 3, top: 3 }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            useFlowStore.getState().toggleContainerCollapsed(id);
          }}
        >
          {collapsed ? '+' : '−'}
        </button>
      ) : null}

      {/* Resize: containers (swimlane / group) can be resized too, only with a larger minimum size */}
      {selected ? (
        <NodeResizer
          minWidth={isContainer ? 200 : 48}
          minHeight={isContainer ? 140 : 32}
          // Hold Shift to resize proportionally (see useShiftHeld)
          keepAspectRatio={shiftHeld}
          onResizeStart={() => useFlowStore.getState().commit()}
        />
      ) : null}

      {/* Shape adjustable-parameter handles (draw.io-style yellow vertices): appear on single selection and update on drag */}
      {soleSelected && def ? (
        <ShapeAdjustHandles
          nodeId={id}
          def={def}
          style={style}
          w={w}
          h={h}
          containerRef={rootRef}
        />
      ) : null}

      {/* Rotate handle: appears only for a single selected shape (containers are rotated from the toolbar, avoiding overlap with the title bar) */}
      {soleSelected && !isContainer ? (
        <ShapeRotateHandle nodeId={id} style={style} containerRef={rootRef} />
      ) : null}

      {/* Containers provide no edge anchors */}
      {!isContainer &&
        HANDLES.map((handle) => (
          <Handle
            key={handle.id}
            id={handle.id}
            type="source"
            position={handle.position}
            /**
             * The anchor box is squeezed to 1px and positioned on the shape outline: React Flow computes edge endpoints
             * from the anchor box's outer edge, so a larger box pushes the endpoint outward; with a 1px box whose outer
             * edge coincides with the outline point, the endpoint lands exactly on the shape outline.
             * A 0-size box is not an option: React Flow then lacks anchor measurements and cannot start an edge from it.
             */
            style={handleAnchorStyle(handle.position, handlePoints[handle.id] ?? { x: 0, y: 0 })}
            className="!h-px !w-px !min-h-0 !min-w-0 !border-0 !bg-transparent"
          >
            {/* Thin cross marker (16px hit area): centered on the shape edge and carries the actual click */}
            <AnchorCross />
          </Handle>
        ))}

      {/* Dynamic outline anchors: React Flow measures these 1px boxes so edges ending on arbitrary outline points render.
          The handle side matches the outline side, so edge routing (source/target position) agrees with the drag preview. */}
      {!isContainer &&
        dynamicHandlePoints.map(({ handleId, resolved, position }) =>
          resolved ? (
            <Handle
              key={handleId}
              id={handleId}
              type="source"
              position={position}
              style={handleAnchorStyle(position, resolved.point)}
              className="flow-outline-handle !pointer-events-none !h-px !w-px !min-h-0 !min-w-0 !border-0 !bg-transparent"
            />
          ) : null,
        )}

      {/* Hover quick-connect arrows: drag out an edge and releasing it opens the shape picker */}
      {!isContainer &&
        QUICK_DIRS.map((q) => (
          <button
            key={q.dir}
            type="button"
            aria-label={`${t('tools.flowchart.quickConnect')}-${q.dir}`}
            onPointerDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              // Starting an edge from a quick-connect arrow: yield the selection of existing edges
              useFlowStore.getState().deselectEdges();
              useQuickConnect
                .getState()
                .start({ sourceId: id, dir: q.dir, x: e.clientX, y: e.clientY });
            }}
            className={`quick-connect nodrag nopan absolute z-20 flex cursor-crosshair items-center justify-center rounded-full bg-blue-500/75 text-white shadow-sm ring-1 ring-white/70 transition ${
              endpointOfSelectedEdge
                ? 'pointer-events-none opacity-0'
                : selected
                  ? 'opacity-90'
                  : 'opacity-0 group-hover/node:opacity-100'
            }`}
            style={q.pos}
          >
            <svg
              viewBox="0 0 24 24"
              className="h-2.5 w-2.5"
              style={{ transform: `rotate(${q.rotate}deg)` }}
            >
              <path
                d="M12 4 L12 20 M6 10 L12 4 L18 10"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        ))}
    </div>
  );
}

export const ShapeNode = memo(ShapeNodeComponent);

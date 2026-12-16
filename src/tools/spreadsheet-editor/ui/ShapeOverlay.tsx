import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { RichTextToolbar } from '@/core/richText/RichTextToolbar';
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
  cleanStyle,
  mergeRichTextStyle,
  normalizeRichTextRuns,
  plainTextOfRuns,
  richTextStyleToCss,
  runsFromText,
  styleOfRun,
  type RichTextRun,
  type RichTextStyle,
} from '@/core/richText/runs';
import {
  anchorToPx,
  contentVisibleBox,
  DEFAULT_SHAPE_TEXT_ALIGN,
  DEFAULT_SHAPE_TEXT_SIZE,
  pxToAnchor,
  screenDeltaToContent,
  shapeLayerClip,
  shapePath,
  shapeScreenRect,
  shapeTextBaseStyle,
  shapeTextRuns,
  viewportZoom,
  type SheetLayout,
  type SheetShapeConfig,
  type SheetViewport,
} from '../shapes';

/**
 * Floating shapes on a sheet (P4-SH1).
 *
 * The model persists a **cell anchor**; everything here works in pixels derived from the sheet's real
 * column widths / row heights, so a shape stays glued to its cell when the user resizes a column and
 * the export (which writes the same anchor) never disagrees with what was on screen.
 *
 * Gestures follow the chart overlay: window listeners instead of pointer capture (capture drops
 * events in automation and some browsers), and every move is computed from "geometry at gesture
 * start + accumulated delta" so per-frame reads cannot compound.
 */

const MIN_SIZE = 24;
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
type Handle = (typeof HANDLES)[number];

interface DragOrigin {
  x: number;
  y: number;
  shape: SheetShapeConfig;
  left: number;
  top: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/** Base style for the shape text container (rich runs override fields per span) */
function shapeTextStyle(shape: SheetShapeConfig, zoom: number): CSSProperties {
  const base = shapeTextBaseStyle(shape);
  return {
    ...richTextStyleToCss({ ...base, size: (base.size ?? DEFAULT_SHAPE_TEXT_SIZE) * zoom }),
    lineHeight: 1.25,
    textAlign: shape.textAlign ?? DEFAULT_SHAPE_TEXT_ALIGN,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  };
}

/** Effective CSS of one rich run, with font size scaled by the viewport zoom */
function shapeRunStyle(shape: SheetShapeConfig, run: RichTextRun, zoom: number): CSSProperties {
  const base = shapeTextBaseStyle(shape);
  const effective: RichTextStyle = mergeRichTextStyle(base, styleOfRun(run));
  if (effective.size !== undefined) effective.size *= zoom;
  return richTextStyleToCss(effective);
}

function stylesMatch(a: RichTextStyle, b: RichTextStyle): boolean {
  return JSON.stringify(cleanStyle(a)) === JSON.stringify(cleanStyle(b));
}

function hasRichStyle(runs: readonly RichTextRun[], base: RichTextStyle): boolean {
  if (!runs.some((run) => run.text.length > 0)) return false;
  return runs.some((run) => !stylesMatch(styleOfRun(run), base));
}

const HANDLE_STYLE: Record<Handle, string> = {
  nw: 'left-0 top-0 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize',
  n: 'left-1/2 top-0 -translate-x-1/2 -translate-y-1/2 cursor-ns-resize',
  ne: 'right-0 top-0 translate-x-1/2 -translate-y-1/2 cursor-nesw-resize',
  e: 'right-0 top-1/2 translate-x-1/2 -translate-y-1/2 cursor-ew-resize',
  se: 'right-0 bottom-0 translate-x-1/2 translate-y-1/2 cursor-nwse-resize',
  s: 'left-1/2 bottom-0 -translate-x-1/2 translate-y-1/2 cursor-ns-resize',
  sw: 'left-0 bottom-0 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize',
  w: 'left-0 top-1/2 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize',
};

export interface ShapeLayerProps {
  shapes: SheetShapeConfig[];
  layout: SheetLayout;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onChange: (id: string, patch: Partial<SheetShapeConfig>) => void;
  /** Size of the container the overlay covers (CSS px); drags clamp inside it */
  bounds: { width: number; height: number };
  /** Grid → container projection: origin / scroll / zoom of the active sheet */
  viewport: SheetViewport;
}

/** All shapes of the active sheet, positioned in overlay coordinates */
export function ShapeLayer({
  shapes,
  layout,
  selectedId,
  onSelect,
  onChange,
  bounds,
  viewport,
}: ShapeLayerProps) {
  const { t } = useTranslation();

  if (shapes.length === 0) return null;

  return (
    // pointer-events-none: the layer must not swallow clicks meant for the grid
    <div
      data-testid="sheet-shape-layer"
      className="pointer-events-none absolute inset-0 z-40"
      // Scrolled shapes scroll *out* of the grid, not over the ribbon / formula bar
      style={{ clipPath: shapeLayerClip(viewport, bounds) ?? undefined }}
    >
      {shapes.map((shape) => {
        const box = shapeScreenRect(shape, layout, viewport);
        // Outside the visible area: skip rendering instead of drawing at a clipped coordinate
        if (box.left > bounds.width || box.top > bounds.height) return null;
        if (box.left + box.width < 0 || box.top + box.height < 0) return null;
        return (
          <ShapeNode
            key={shape.id}
            shape={shape}
            layout={layout}
            left={box.left}
            top={box.top}
            width={box.width}
            height={box.height}
            selected={shape.id === selectedId}
            bounds={bounds}
            viewport={viewport}
            onSelect={() => onSelect(shape.id)}
            onChange={(patch) => onChange(shape.id, patch)}
            label={t('tools.sheet.shapeDragHint')}
          />
        );
      })}
    </div>
  );
}

interface ShapeNodeProps {
  shape: SheetShapeConfig;
  layout: SheetLayout;
  left: number;
  top: number;
  width: number;
  height: number;
  selected: boolean;
  bounds: { width: number; height: number };
  viewport: SheetViewport;
  onSelect: () => void;
  onChange: (patch: Partial<SheetShapeConfig>) => void;
  label: string;
}

function ShapeNode({
  shape,
  layout,
  left,
  top,
  width,
  height,
  selected,
  bounds,
  viewport,
  onSelect,
  onChange,
  label,
}: ShapeNodeProps) {
  const { t } = useTranslation();
  const latest = useRef({ shape, layout, viewport, bounds, onChange });
  latest.current = { shape, layout, viewport, bounds, onChange };
  const zoom = viewportZoom(viewport);
  /** Inline text editing: double-click a shape and type, like Word's shape text */
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(false);
  const textEditorRef = useRef<HTMLDivElement | null>(null);
  const editingHostRef = useRef<HTMLDivElement | null>(null);
  const finishEditingRef = useRef<() => void>(() => undefined);
  const lastDownRef = useRef<{ at: number; x: number; y: number } | null>(null);

  useEffect(() => {
    if (!editing) return;
    const editor = textEditorRef.current;
    if (!editor) return;
    const base = shapeTextBaseStyle(latest.current.shape);
    const runs = shapeTextRuns(latest.current.shape);
    renderRunsToElement(editor, runs, base, viewportZoom(latest.current.viewport));
    editor.focus();
    const end = plainTextOfRuns(runs).length;
    setSelectionOffsets(editor, end, end);
    const session = openInlineRichTextSession({
      root: editor,
      getBase: () => shapeTextBaseStyle(latest.current.shape),
      getScale: () => viewportZoom(latest.current.viewport),
    });
    return () => session.dispose();
  }, [editing]);

  const beginEditing = (): void => {
    if (editingRef.current) return;
    editingRef.current = true;
    setEditing(true);
  };

  const finishEditing = (): void => {
    if (!editingRef.current) return;
    editingRef.current = false;
    const editor = textEditorRef.current;
    const current = latest.current.shape;
    const base = shapeTextBaseStyle(current);
    const runs = editor
      ? normalizeRichTextRuns(parseRunsFromElement(editor, base))
      : shapeTextRuns(current);
    const nextText = plainTextOfRuns(runs);
    const currentText = current.text ?? '';
    const currentRich = Boolean(current.textRuns && current.textRuns.length > 0);
    const baseline = currentRich
      ? normalizeRichTextRuns(
          (current.textRuns ?? []).map((run) => ({
            ...mergeRichTextStyle(base, styleOfRun(run)),
            text: run.text,
          })),
        )
      : runsFromText(currentText, base);
    const richChanged =
      hasRichStyle(runs, base) !== currentRich || JSON.stringify(runs) !== JSON.stringify(baseline);
    const changedText = nextText !== currentText;
    setEditing(false);
    if (!changedText && !richChanged) return;
    const richNow = hasRichStyle(runs, base);
    const patch: Partial<SheetShapeConfig> = { text: nextText };
    if (richNow) patch.textRuns = runs;
    else if (currentRich) patch.textRuns = undefined;
    latest.current.onChange(patch);
  };
  finishEditingRef.current = finishEditing;

  // Clicking outside the editor and the ribbon ends editing; a control that never took focus
  // (e.g. a ribbon input the user abandoned) would otherwise leave the session open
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

  /** Window-level drag loop: geometry is fixed at gesture start, the delta is accumulated */
  const beginGesture = (
    event: React.PointerEvent<HTMLElement>,
    compute: (
      total: { x: number; y: number },
      origin: DragOrigin,
    ) => Partial<SheetShapeConfig> | null,
  ): void => {
    event.preventDefault();
    event.stopPropagation();
    onSelect();
    const current = latest.current;
    const rect = anchorToPx(current.shape.from, current.layout);
    const origin: DragOrigin = {
      x: event.clientX,
      y: event.clientY,
      shape: current.shape,
      left: rect.x,
      top: rect.y,
    };
    const onMove = (move: PointerEvent) => {
      const total = { x: move.clientX - origin.x, y: move.clientY - origin.y };
      const patch = compute(total, origin);
      if (patch) latest.current.onChange(patch);
    };
    const onEnd = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  const moveTo = (
    targetLeft: number,
    targetTop: number,
    origin: DragOrigin,
  ): Partial<SheetShapeConfig> => {
    const current = latest.current;
    // Clamp inside the *visible* content area so the shape can never be dragged out of reach
    const visible = contentVisibleBox(current.viewport, current.bounds);
    const minX = Math.max(0, visible.minX);
    const minY = Math.max(0, visible.minY);
    const maxX = Math.max(minX, visible.maxX - origin.shape.width);
    const maxY = Math.max(minY, visible.maxY - origin.shape.height);
    const x = clamp(targetLeft, minX, maxX);
    const y = clamp(targetTop, minY, maxY);
    return { from: pxToAnchor(Math.round(x), Math.round(y), current.layout) };
  };

  const startDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if ((event.target as HTMLElement).closest('button, input, [contenteditable="true"]')) return;
    // Preventative pointerdown in beginGesture hides browser dblclick ordering on some platforms,
    // so the double-click is detected from two quick presses on the shape body instead.
    if (event.button === 0) {
      const now = Date.now();
      const last = lastDownRef.current;
      if (
        last &&
        now - last.at <= 350 &&
        Math.hypot(event.clientX - last.x, event.clientY - last.y) <= 6
      ) {
        lastDownRef.current = null;
        event.preventDefault();
        event.stopPropagation();
        onSelect();
        beginEditing();
        return;
      }
      lastDownRef.current = { at: now, x: event.clientX, y: event.clientY };
    }
    // Pointer deltas are screen px; the anchor lives in content px, so both are divided by zoom
    beginGesture(event, (total, origin) => {
      const delta = screenDeltaToContent(total.x, total.y, latest.current.viewport);
      return moveTo(origin.left + delta.x, origin.top + delta.y, origin);
    });
  };

  const startResize =
    (handle: Handle) =>
    (event: React.PointerEvent<HTMLDivElement>): void => {
      beginGesture(event, (total, origin) => {
        const start = origin.shape;
        const delta = screenDeltaToContent(total.x, total.y, latest.current.viewport);
        const west = handle.includes('w');
        const east = handle.includes('e');
        const north = handle.includes('n');
        const south = handle.includes('s');

        const width = east
          ? Math.max(MIN_SIZE, Math.round(start.width + delta.x))
          : west
            ? Math.max(MIN_SIZE, Math.round(start.width - delta.x))
            : start.width;
        const height = south
          ? Math.max(MIN_SIZE, Math.round(start.height + delta.y))
          : north
            ? Math.max(MIN_SIZE, Math.round(start.height - delta.y))
            : start.height;

        // Dragging a west/north handle moves the top-left corner: re-anchor from the new content origin
        const nextLeft = west ? origin.left + (start.width - width) : origin.left;
        const nextTop = north ? origin.top + (start.height - height) : origin.top;
        const from =
          west || north
            ? pxToAnchor(
                Math.max(0, Math.round(nextLeft)),
                Math.max(0, Math.round(nextTop)),
                latest.current.layout,
              )
            : start.from;
        return { width, height, from };
      });
    };

  const startRotate = (event: React.PointerEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    onSelect();
    const current = latest.current;
    // `event.currentTarget` is nulled once the handler returns, so it has to be captured now
    const host = (event.currentTarget as HTMLElement).closest(
      '[data-shape-id]',
    ) as HTMLElement | null;
    const rect = anchorToPx(current.shape.from, current.layout);
    const zoomNow = viewportZoom(current.viewport);
    const centerX =
      current.viewport.originX +
      (rect.x + current.shape.width / 2 - current.viewport.scrollX) * zoomNow;
    const centerY =
      current.viewport.originY +
      (rect.y + current.shape.height / 2 - current.viewport.scrollY) * zoomNow;
    const onMove = (move: PointerEvent): void => {
      const box = host?.getBoundingClientRect();
      const cx = box ? box.left + box.width / 2 : centerX;
      const cy = box ? box.top + box.height / 2 : centerY;
      let angle = (Math.atan2(move.clientY - cy, move.clientX - cx) * 180) / Math.PI + 90;
      if (move.shiftKey) angle = Math.round(angle / 15) * 15;
      const normalized = Math.round(((angle % 360) + 360) % 360);
      latest.current.onChange({ rotation: normalized });
    };
    const onEnd = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  const path = shapePath(shape);
  const rotation = shape.rotation ?? 0;
  const baseStyle = shapeTextBaseStyle(shape);
  const runs = shapeTextRuns(shape);

  return (
    <div
      data-shape-id={shape.id}
      data-testid="sheet-shape"
      role="button"
      tabIndex={0}
      aria-label={t('tools.sheet.insertShape')}
      onPointerDown={(event) => {
        event.stopPropagation();
        onSelect();
      }}
      onFocus={onSelect}
      className={`pointer-events-auto absolute ${selected ? 'outline outline-2 outline-blue-500' : ''}`}
      style={{
        left,
        top,
        width,
        height,
        transform: rotation ? `rotate(${rotation}deg)` : undefined,
      }}
    >
      <div
        onPointerDown={startDrag}
        title={label}
        className="h-full w-full cursor-move"
        style={{ padding: 1 }}
      >
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${shape.width} ${shape.height}`}
          className="block h-full w-full"
          aria-hidden="true"
        >
          <path
            d={path}
            fill={shape.fill || 'none'}
            stroke={shape.strokeWidth > 0 ? shape.stroke || 'none' : 'none'}
            strokeWidth={shape.strokeWidth}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </div>

      {editing ? (
        <div
          ref={editingHostRef}
          className="absolute inset-0 z-10 flex items-center justify-center px-2"
          onPointerDown={(event) => event.stopPropagation()}
          onBlur={(event) => {
            const next = event.relatedTarget as Node | null;
            if (event.currentTarget.contains(next) || isRibbonNode(next)) return;
            finishEditing();
          }}
        >
          <RichTextToolbar
            rootRef={textEditorRef}
            base={baseStyle}
            scale={zoom}
            labels={{
              bold: t('tools.sheet.r.bold'),
              italic: t('tools.sheet.r.italic'),
              underline: t('tools.sheet.r.underline'),
              strike: t('tools.sheet.r.strike'),
              fontSize: t('tools.sheet.r.fontSize'),
              color: t('tools.sheet.r.fontColor'),
            }}
            style={{ position: 'absolute', left: 0, top: -36, zIndex: 20 }}
          />
          <div
            ref={textEditorRef}
            data-testid="sheet-shape-text-editor"
            role="textbox"
            aria-label={t('tools.sheet.shapeText')}
            contentEditable
            suppressContentEditableWarning
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && !event.altKey) {
                const key = event.key.toLowerCase();
                const flag =
                  key === 'b' ? 'bold' : key === 'i' ? 'italic' : key === 'u' ? 'underline' : null;
                if (flag) {
                  event.preventDefault();
                  event.stopPropagation();
                  const root = textEditorRef.current;
                  if (!root) return;
                  const session = getInlineRichTextSession();
                  if (session && session.root === root) {
                    session.toggleFlag(flag);
                  } else {
                    const currentFlags = queryDomSelectionFlags(root, baseStyle);
                    applyStyleToDomSelection(
                      root,
                      baseStyle,
                      { [flag]: !currentFlags[flag] },
                      zoom,
                    );
                  }
                  return;
                }
              }
              if (event.key === 'Enter' || event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                finishEditing();
              }
            }}
            className="max-h-full w-full overflow-hidden outline-none"
            style={{
              ...shapeTextStyle(shape, zoom),
              cursor: 'text',
            }}
          />
        </div>
      ) : shape.text ? (
        <div
          data-testid="sheet-shape-text"
          className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden px-2"
          style={shapeTextStyle(shape, zoom)}
        >
          <span className="line-clamp-3 w-full">
            {runs.map((run, index) => (
              <span
                key={`${index}-${run.text.slice(0, 6)}`}
                style={shapeRunStyle(shape, run, zoom)}
              >
                {run.text}
              </span>
            ))}
          </span>
        </div>
      ) : null}

      {selected && !editing ? (
        <>
          {HANDLES.map((handle) => (
            <div
              key={handle}
              data-shape-handle={handle}
              onPointerDown={startResize(handle)}
              className={`absolute h-2.5 w-2.5 rounded-sm border border-blue-600 bg-white ${HANDLE_STYLE[handle]}`}
            />
          ))}
          <div
            data-shape-handle="rotate"
            onPointerDown={startRotate}
            title={t('tools.sheet.shapeRotate')}
            className="absolute -top-7 left-1/2 h-5 w-5 -translate-x-1/2 cursor-grab rounded-full border border-blue-600 bg-white text-center text-[10px] leading-5 text-blue-600"
          >
            ↻
          </div>
        </>
      ) : null}
    </div>
  );
}

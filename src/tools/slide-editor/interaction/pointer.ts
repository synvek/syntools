import Konva from 'konva';
import { computeGapHints, computeSnap, type Guide, type SnapCandidate } from '../core';
import { lineGeometryFromPoints, sitePointInBox } from '../model/connectors';
import type { LineElement, PathCommand } from '../model/types';
import type { StageHandle } from '../render/stage';
import { updateMarquee, type TransformChange } from '../render/overlays';

/**
 * Canvas interaction: selection / dragging (with snapping) / marquee / double-click to edit text.
 * This module only translates Konva events into callbacks; state changes belong to the store and the page component,
 * which keeps snapping, multi-select dragging and friends easy to extract into pure functions and test on their own.
 */

export type { TransformChange };

export interface SnapContext {
  page: { width: number; height: number };
  others: SnapCandidate[];
  /** Snap positions from manual guides */
  extraX: number[];
  extraY: number[];
  /** Grid snap step (0 = off) */
  grid: number;
}

export interface StageCallbacks {
  onSelect: (ids: string[], additive: boolean) => void;
  onDragStart: () => void;
  onDragMove: (id: string, x: number, y: number, guides: Guide[]) => void;
  onDragEnd: (id: string, x: number, y: number) => void;
  /**
   * ⌘/Ctrl-drag copy (M1-3): called right after `onDragEnd`, with the pre-drag positions, so the
   * caller can put a duplicate back where the element was dragged from.
   */
  onDragCopy?: (origin: { id: string; x: number; y: number }[]) => void;
  onTransformEnd: (changes: TransformChange[]) => void;
  onBackgroundClick: () => void;
  onTextEdit: (id: string) => void;
  /**
   * Right click: `x` / `y` are viewport coordinates (clientX / clientY), `elementId` is the hit element;
   * null when nothing was hit (blank area / page rect / locked element), so the caller can show a canvas-level menu.
   */
  onContextMenu: (payload: { x: number; y: number; elementId: string | null }) => void;
  /** Report cell coordinates when a table cell is clicked (null when the click wasn't on a cell) */
  onCellSelect: (cell: { row: number; col: number } | null) => void;
  /** Pan the canvas (middle-button drag) */
  onPan: (dx: number, dy: number) => void;
  /** Adjustment handle committed (one undo step per drag) */
  onShapeAdjust: (id: string, adj: Record<string, number>) => void;
  /** M2-3: table row / column boundary committed (one undo step per drag) */
  onTableResize: (id: string, size: { colWidths?: number[]; rowHeights?: number[] }) => void;
  /** Connector endpoint committed: `end` non-null binds to a site, null detaches with free geometry */
  onConnectorEnd: (
    id: string,
    which: 'start' | 'end',
    end: { shapeId?: string; site?: number } | null,
    geometry: Partial<LineElement>,
  ) => void;
  getSnapContext: () => SnapContext;
  getSelection: () => string[];
  /** Pen tool: clicks place path points instead of selecting / marquee-selecting */
  isPenMode?: () => boolean;
  /** Pen: a click placed one point (page coordinates) */
  onPenPoint?: (x: number, y: number) => void;
  /** Pen: double-click closed the path */
  onPenFinish?: () => void;

  /** 形状绘制模式：按下即拉框，松手创建一个该尺寸的形状（Word / PowerPoint 的顺序） */
  isShapeDrawMode?: () => boolean;
  /** 形状绘制完成：rect 为页面坐标（未做最小尺寸限制，调用方决定单击的默认尺寸） */
  onShapeDrawn?: (rect: { x: number; y: number; width: number; height: number }) => void;

  /** Node editing: final normalized commands after an anchor / control drag */
  onPathCommands: (id: string, commands: PathCommand[]) => void;
  /** Node editing: an anchor was clicked (null clears the focus) */
  onPathActive: (index: number | null) => void;
  /** Node editing: double-click toggled smooth ↔ corner */
  onPathToggleSmooth: (id: string, index: number) => void;

  /** Group editing: double-click on a group opened it for child selection */
  onEnterGroup: (id: string) => void;
  /** Ids that may be selected at the current editing level (marquee filter) */
  getEditableIds?: () => string[];

  /** Comment marker clicked on the canvas (P1-2) */
  onSelectComment: (threadId: string) => void;

  /** 媒体卡片上的播放按钮被点击：页面据此挂一个 DOM 播放器试听 */
  onMediaPreview?: (id: string) => void;

  /**
   * 鼠标下的媒体元素变了（null = 不在任何媒体对象上）。
   * 页面用它决定是否显示对象下方的播放控制条。
   */
  onMediaHover?: (id: string | null) => void;
}

const SNAP_TOLERANCE = 6;

function ancestorElement(node: Konva.Node): Konva.Node | undefined {
  return node.findAncestor('.element', true) ?? undefined;
}

export function attachInteraction(handle: StageHandle): void {
  const { stage, contentLayer, marquee, callbacks } = handle;
  let marqueeStart: { x: number; y: number } | null = null;
  /** 拉框绘制的起点：舞台坐标（画预览）与页面坐标（建形状）各记一份 */
  let drawStartStage: { x: number; y: number } | null = null;
  let drawStartPage: { x: number; y: number } | null = null;
  /** Middle-button drag panning: mutually exclusive with the marquee, and takes priority on press */
  let panStart: { x: number; y: number } | null = null;
  /** Whether this frame ended with a marquee; suppresses the stray background click that clears the selection */
  let marqueeJustEnded = false;
  let dragOrigin = new Map<string, { x: number; y: number }>();
  /** ⌘/Ctrl held at dragstart: the selection is copied back to where it started (M1-3) */
  let copyDrag = false;
  /** 上一次报告的媒体悬停目标，避免每次 mousemove 都往 React 里写状态 */
  let hoveredMediaId: string | null = null;

  const pointerPosition = (): { x: number; y: number } => {
    const point = stage.getPointerPosition();
    return point ?? { x: 0, y: 0 };
  };

  /** 指针落在哪个媒体对象上（卡片或它的播放三角都算），变了才回调 */
  const reportMediaHover = (target: Konva.Node | null | undefined): void => {
    const element = target ? ancestorElement(target) : undefined;
    const id = element?.getAttr('mediaId') ? element.id() : null;
    if (id === hoveredMediaId) return;
    hoveredMediaId = id;
    callbacks.onMediaHover?.(id);
  };

  stage.on('mousedown touchstart', (event) => {
    const target = event.target;
    // Middle button starts panning even over an element; the browser's default middle-click autoscroll is blocked here
    if (event.evt instanceof MouseEvent && event.evt.button === 1) {
      event.evt.preventDefault();
      panStart = pointerPosition();
      return;
    }
    // The right button is handled by contextmenu (menu), not by the marquee
    if (event.evt instanceof MouseEvent && event.evt.button === 2) return;
    // 形状绘制模式：按住拉框，松手建形状；不参与选择与框选
    if (callbacks.isShapeDrawMode?.()) {
      event.evt.preventDefault();
      const viewPoint = pointerPosition();
      const drawScale = contentLayer.scaleX() || 1;
      drawStartStage = viewPoint;
      drawStartPage = {
        x: (viewPoint.x - contentLayer.x()) / drawScale,
        y: (viewPoint.y - contentLayer.y()) / drawScale,
      };
      updateMarquee(marquee, { ...viewPoint, width: 0, height: 0 });
      return;
    }
    // Pen mode takes over the left button: every press appends a path point, never a selection
    if (callbacks.isPenMode?.()) {
      const view = pointerPosition();
      const scale = contentLayer.scaleX() || 1;
      callbacks.onPenPoint?.(
        (view.x - contentLayer.x()) / scale,
        (view.y - contentLayer.y()) / scale,
      );
      return;
    }
    const element = ancestorElement(target);
    // Any press invalidates the previous "marquee ended" flag so it can't swallow later normal clicks
    marqueeJustEnded = false;
    if (element) return;
    // Press on the page rect or blank space → start a marquee
    marqueeStart = pointerPosition();
    updateMarquee(marquee, { x: marqueeStart.x, y: marqueeStart.y, width: 0, height: 0 });
  });

  stage.on('mousemove touchmove', (event) => {
    // 悬停媒体对象 → 通知页面在对象下方摆播放控制条（同一目标只报一次）
    reportMediaHover(event.target);
    if (panStart) {
      const current = pointerPosition();
      callbacks.onPan(current.x - panStart.x, current.y - panStart.y);
      panStart = current;
      return;
    }
    if (drawStartStage) {
      const point = pointerPosition();
      updateMarquee(marquee, {
        x: Math.min(drawStartStage.x, point.x),
        y: Math.min(drawStartStage.y, point.y),
        width: Math.abs(point.x - drawStartStage.x),
        height: Math.abs(point.y - drawStartStage.y),
      });
      return;
    }
    if (!marqueeStart) return;
    const current = pointerPosition();
    updateMarquee(marquee, {
      x: Math.min(marqueeStart.x, current.x),
      y: Math.min(marqueeStart.y, current.y),
      width: Math.abs(current.x - marqueeStart.x),
      height: Math.abs(current.y - marqueeStart.y),
    });
  });

  // 指针离开画布（也会在移到控制条上时触发）→ 清掉悬停；页面会留一小段时间给控制条接住鼠标
  stage.on('mouseleave', () => {
    // 中键拖动把指针移出画布再松手时，stage 收不到 mouseup，panStart 会一直挂着：
    // 之后随便动一下鼠标页面还会继续平移。离开画布就结束平移。
    panStart = null;
    reportMediaHover(null);
  });

  stage.on('mouseup touchend', () => {
    if (panStart) {
      panStart = null;
      return;
    }
    if (drawStartStage && drawStartPage) {
      const point = pointerPosition();
      const upScale = contentLayer.scaleX() || 1;
      const pageEnd = {
        x: (point.x - contentLayer.x()) / upScale,
        y: (point.y - contentLayer.y()) / upScale,
      };
      const start = drawStartPage;
      drawStartStage = null;
      drawStartPage = null;
      updateMarquee(marquee, null);
      // 松手后浏览器还会补一个 click，必须吞掉它，否则新形状刚建好就被清空选择
      marqueeJustEnded = true;
      callbacks.onShapeDrawn?.({
        x: Math.min(start.x, pageEnd.x),
        y: Math.min(start.y, pageEnd.y),
        width: Math.abs(pageEnd.x - start.x),
        height: Math.abs(pageEnd.y - start.y),
      });
      return;
    }
    if (!marqueeStart) return;
    const box = marquee.getAttrs();
    marqueeStart = null;
    updateMarquee(marquee, null);
    if (!box.visible || Number(box.width) < 4 || Number(box.height) < 4) return;
    const rect = {
      x: Number(box.x),
      y: Number(box.y),
      width: Number(box.width),
      height: Number(box.height),
    };
    // Deep: inside an entered group the marquee must catch its children, not only top-level elements
    const editable = callbacks.getEditableIds?.();
    const ids = contentLayer
      .find('.element')
      // Locked elements don't take part in the marquee
      .filter(
        (child) =>
          !child.getAttr('elLocked') &&
          intersects(child, rect) &&
          (!editable || editable.includes(child.id())),
      )
      .map((child) => child.id());
    // Mark this as a marquee landing so the following background click doesn't clear what was just selected
    marqueeJustEnded = true;
    callbacks.onSelect(ids, false);
  });

  stage.on('click tap', (event) => {
    // Konva fires `click` for every pointerup pair, including the right button. A right click belongs to
    // the context menu (`contextmenu` below); letting it through here would clear the selection just
    // before the menu opens, which is exactly the "right-click → 全选 → Esc" flow's regression.
    if (event.evt instanceof MouseEvent && event.evt.button !== 0) return;
    // Konva still emits a background click after a marquee lands; swallow it to keep the selection
    if (marqueeJustEnded) {
      marqueeJustEnded = false;
      return;
    }
    // Only clicks inside contentLayer (elements / Transformer handles) matter; everything else is background
    if (event.target.getLayer() !== contentLayer) {
      callbacks.onBackgroundClick();
      return;
    }
    const element = ancestorElement(event.target);
    if (!element) return; // Transformer handles etc.: do nothing and don't clear the selection
    if (element.getAttr('elLocked')) return; // Locked elements can't be selected
    // 卡片上的播放三角是"试听"入口：照常选中元素，再额外通知页面挂 DOM 播放器
    if (event.target.hasName('mediaPlay')) callbacks.onMediaPreview?.(element.id());
    const additive = Boolean(
      event.evt instanceof MouseEvent && (event.evt.shiftKey || event.evt.metaKey),
    );
    callbacks.onSelect([element.id()], additive);
    // Record the coordinates when a table cell is clicked, so the property panel can edit that cell's text
    const row = event.target.getAttr('cellRow');
    const col = event.target.getAttr('cellCol');
    callbacks.onCellSelect(
      typeof row === 'number' && typeof col === 'number' ? { row, col } : null,
    );
  });

  stage.on('contextmenu', (event) => {
    const evt = event.evt;
    if (!(evt instanceof MouseEvent)) return;
    // Take over the browser menu: right clicks on the canvas always use our own menu
    evt.preventDefault();
    const element = ancestorElement(event.target);
    // Hits on contentLayer outside an element (Transformer handles, guides) keep the current selection;
    // otherwise right-clicking the object you just selected would show a "canvas menu", which is surprising
    const id =
      element?.id() ??
      (element === undefined && event.target.getLayer() === contentLayer
        ? callbacks.getSelection()[0]
        : undefined);
    // Same as the left button: locked elements can't be selected, so only the canvas-level menu applies
    if (!id || element?.getAttr('elLocked')) {
      callbacks.onContextMenu({ x: evt.clientX, y: evt.clientY, elementId: null });
      return;
    }
    // Right-clicking an unselected object selects it first (like PowerPoint) so menu actions target the right element
    if (!callbacks.getSelection().includes(id)) callbacks.onSelect([id], false);
    callbacks.onContextMenu({ x: evt.clientX, y: evt.clientY, elementId: id });
  });

  contentLayer.on('dblclick dbltap', (event) => {
    // In pen mode a double-click closes the path, it must not open the text editor
    if (callbacks.isPenMode?.()) return;
    const element = ancestorElement(event.target);
    if (!element) return;
    // Double-click on a group enters it (PowerPoint "edit group"); nested groups can be entered again
    if (element.getAttr('elType') === 'group') {
      callbacks.onEnterGroup(element.id());
      return;
    }
    callbacks.onTextEdit(element.id());
  });

  // The final double-click may land on blank space: the stage sees it even when the layer doesn't
  stage.on('dblclick dbltap', () => {
    if (callbacks.isPenMode?.()) callbacks.onPenFinish?.();
  });

  contentLayer.on('dragstart', (event) => {
    const node = event.target;
    if (!node.id()) return;
    dragOrigin = new Map();
    // Dragging an object that isn't selected: make it the sole selection first, then drag it alone,
    // instead of reusing the old selection and moving several objects together (the old selection stays selected, see below).
    let selection = callbacks.getSelection();
    if (!selection.includes(node.id())) {
      callbacks.onSelect([node.id()], false);
      selection = [node.id()];
    }
    const selected = new Set(selection);
    const parent = node.getParent();
    // Deep search: inside an entered group the members live under the group node, not the layer
    for (const child of contentLayer.find('.element')) {
      if (child.getParent() !== parent) continue;
      if (!selected.has(child.id())) continue;
      dragOrigin.set(child.id(), { x: child.x(), y: child.y() });
    }
    // Copy-drag only for a single top-level element: multi-select siblings are moved visually but not
    // written to the store, so duplicating them here would copy stale positions
    const pointerEvent = event.evt as MouseEvent | undefined;
    copyDrag =
      dragOrigin.size === 1 &&
      parent === contentLayer &&
      Boolean(pointerEvent && (pointerEvent.metaKey || pointerEvent.ctrlKey));
    callbacks.onDragStart();
  });

  contentLayer.on('dragmove', (event) => {
    const node = event.target;
    if (!node.id()) return;
    const context = callbacks.getSnapContext();
    // Group children live in group-local coordinates: page snapping would move them to the wrong place
    const nested = node.getParent() !== contentLayer;
    const moving = nested
      ? { x: node.x(), y: node.y(), guides: [] as Guide[] }
      : snapNode(node, context, handle);
    if (nested) {
      handle.hideGuides();
      handle.hideGapHints();
    }
    const origin = dragOrigin.get(node.id());
    const dx = origin ? moving.x - origin.x : 0;
    const dy = origin ? moving.y - origin.y : 0;
    for (const [id, start] of dragOrigin) {
      if (id === node.id()) continue;
      const sibling = contentLayer.findOne<Konva.Node>(`#${id}`);
      if (sibling) sibling.position({ x: start.x + dx, y: start.y + dy });
    }
    updateBoundConnectors(contentLayer, node.id());
    contentLayer.batchDraw();
    callbacks.onDragMove(node.id(), moving.x, moving.y, moving.guides);
    if (!nested) {
      // Group nodes report width 0, so measure the real bounds instead of trusting node.width()
      const bounds = node.getClientRect({ relativeTo: contentLayer, skipShadow: true });
      handle.showGapHints(
        computeGapHints(
          { x: moving.x, y: moving.y, width: bounds.width, height: bounds.height },
          context.others,
        ),
        stage.scaleX(),
      );
    }
  });

  contentLayer.on('dragend', (event) => {
    const node = event.target;
    const id = node.id();
    // Snapshot the start positions before `onDragEnd` clears/rebuilds anything
    const copying = copyDrag && Boolean(id) && dragOrigin.size === 1;
    const origin = copying
      ? [...dragOrigin.entries()].map(([key, start]) => ({
          id: key,
          x: Math.round(start.x),
          y: Math.round(start.y),
        }))
      : [];
    if (id) callbacks.onDragEnd(id, Math.round(node.x()), Math.round(node.y()));
    // The dragged element keeps the new position; a copy stays where the drag began
    if (copying && callbacks.onDragCopy) callbacks.onDragCopy(origin);
    copyDrag = false;
    handle.hideGuides();
    handle.hideGapHints();
    dragOrigin = new Map();
    contentLayer.batchDraw();
  });
}

/**
 * Bound connectors follow a dragged shape without waiting for dragend (the store sync is
 * suppressed while dragging so the dragged node isn't rebuilt). Only the line body moves;
 * arrow heads are rebuilt from the store on dragend.
 */
function updateBoundConnectors(layer: Konva.Layer, skipId: string): void {
  for (const node of layer.find('.element')) {
    if (node.id() === skipId) continue;
    // Nested connectors use group-local coordinates; the store rebuilds them on dragend anyway
    if (node.getParent() !== layer) continue;
    if (node.getAttr('elType') !== 'line') continue;
    const startId = node.getAttr('cxnStartId') as string | undefined;
    const endId = node.getAttr('cxnEndId') as string | undefined;
    if (!startId && !endId) continue;
    const lineNode = (node as Konva.Group).findOne<Konva.Line>('.lineBody');
    if (!lineNode) continue;
    const points = lineNode.points();
    const freeStart = { x: node.x() + (points[0] ?? 0), y: node.y() + (points[1] ?? 0) };
    const freeEnd = {
      x: node.x() + (points[points.length - 2] ?? node.width()),
      y: node.y() + (points[points.length - 1] ?? node.height()),
    };
    const startShape = startId ? layer.findOne<Konva.Node>(`#${startId}`) : undefined;
    const endShape = endId ? layer.findOne<Konva.Node>(`#${endId}`) : undefined;
    const start = startShape
      ? shapeSitePoint(
          startShape,
          Number(node.getAttr('cxnStartSite') ?? 0),
          Number(node.getAttr('cxnStartOffset') ?? 0.5),
        )
      : freeStart;
    const end = endShape
      ? shapeSitePoint(
          endShape,
          Number(node.getAttr('cxnEndSite') ?? 4),
          Number(node.getAttr('cxnEndOffset') ?? 0.5),
        )
      : freeEnd;
    const geometry = lineGeometryFromPoints(
      start,
      end,
      (node.getAttr('cxnRoute') as LineElement['route']) ?? 'straight',
    );
    node.position({ x: geometry.x, y: geometry.y });
    lineNode.points(geometry.points);
  }
}

function shapeSitePoint(
  shape: Konva.Node,
  site: number,
  offset?: number,
): { x: number; y: number } {
  return sitePointInBox(
    { x: shape.x(), y: shape.y(), width: shape.width() ?? 0, height: shape.height() ?? 0 },
    site,
    offset,
  );
}

/** Snapping during a drag: rewrite the node position directly so the screen locks on instantly */
function snapNode(
  node: Konva.Node,
  context: SnapContext,
  handle: StageHandle,
): { x: number; y: number; guides: Guide[] } {
  const box = node.getClientRect({ relativeTo: node.getLayer() ?? undefined });
  const scale = Math.max(0.1, handle.contentLayer.scaleX());
  const tolerance = SNAP_TOLERANCE / scale;
  const result = computeSnap(
    {
      x: node.x(),
      y: node.y(),
      width: node.width() || box.width,
      height: node.height() || box.height,
    },
    context.others,
    context.page,
    tolerance,
    { extraX: context.extraX, extraY: context.extraY, grid: context.grid },
  );
  node.position({ x: result.x, y: result.y });
  if (result.guides.length > 0) {
    handle.showGuides(result.guides, context.page);
  } else {
    handle.hideGuides();
  }
  return { x: result.x, y: result.y, guides: result.guides };
}

function intersects(
  node: Konva.Node,
  box: { x: number; y: number; width: number; height: number },
): boolean {
  const rect = node.getClientRect();
  return !(
    rect.x + rect.width < box.x ||
    rect.x > box.x + box.width ||
    rect.y + rect.height < box.y ||
    rect.y > box.y + box.height
  );
}

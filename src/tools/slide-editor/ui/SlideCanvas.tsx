import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type Konva from 'konva';
import { fitScale, GRID_SIZE, slideBackgroundOf } from '../core';
import type { StageCallbacks, TransformChange } from '../interaction/pointer';
import { wheelPixels, wheelStep } from '../interaction/wheel';
import { createStage, type StageHandle } from '../render/stage';
import { openTextEditor, type TextEditorHandle } from '../render/textEditor';
import { containerElements, useSlideStore } from '../store';
import { elementsAtPath } from '../model/tree';
import { createShapeElement, createTextBody } from '../model/factory';
import { getMediaUrl } from '../model/media';
import { threadsForSlide } from '../../../core/comments/model';
import type { SlideElement } from '../model/types';
import { Rulers } from './Rulers';
import { MediaPreview } from './MediaPreview';
import { SlideContextMenu, type SlideContextTarget } from './SlideContextMenu';

/** 超过这个间隔没有新的滚轮事件，就视为新手势，可以再翻一页 */
const WHEEL_GESTURE_GAP_MS = 220;
/** 翻页阈值：鼠标滚轮一格约 100px；触控板的细碎增量累积到这里才翻页，避免手一抖就换页 */
const WHEEL_SLIDE_THRESHOLD = 30;

/**
 * Canvas host: imperatively manages the Konva Stage.
 *
 * Three rules:
 * 1. The Stage is created one tick late to dodge React 18 StrictMode double mounting (same as the Univer host);
 * 2. No store writes during drag/resize → a full-page rebuild would destroy the node being dragged;
 * 3. Double-clicking a text element mounts a DOM textarea overlay for inline editing;
 *    the overlay must be transparent (or it would cover elements above), and the textarea renders the text alone.
 */
export function SlideCanvas({ onRuntimeFailure }: { onRuntimeFailure: () => void }) {
  const { t } = useTranslation();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<StageHandle | null>(null);
  const editorRef = useRef<TextEditorHandle | null>(null);
  /** Id of the element being edited inline: its static text is hidden while editing */
  const editingIdRef = useRef<string | null>(null);
  const draggingRef = useRef(false);
  const transformRef = useRef({ scale: 1, x: 0, y: 0 });
  /** Context menu: hitting an element gives the element menu, hitting blank space the canvas menu */
  const [menu, setMenu] = useState<SlideContextTarget | null>(null);
  /** 鼠标悬停的媒体元素：决定是否显示对象下方的播放控制条 */
  const [hoverMediaId, setHoverMediaId] = useState<string | null>(null);
  /** 正在播放的媒体：移开鼠标后控制条仍留着，直到暂停 / 结束 */
  const [pinnedMediaId, setPinnedMediaId] = useState<string | null>(null);
  /** 点了卡片上的播放三角：组件挂载后立即开播 */
  const [autoPlayMediaId, setAutoPlayMediaId] = useState<string | null>(null);
  /** 从卡片移到控制条上时画布会先报 leave，留一点时间让控制条接住鼠标 */
  const hoverTimerRef = useRef<number | null>(null);
  /** 滚轮手势状态：一次连续滚动只翻一页，触控板惯性不会一口气跳过好几页 */
  const wheelGestureRef = useRef({ at: 0, direction: 0, used: false, acc: 0 });

  // onRuntimeFailure is a new function on every parent render, so it's held in a ref to keep it out of
  // effect dependencies; otherwise every render would destroy and rebuild the whole Konva Stage (killing dragged elements).
  const onRuntimeFailureRef = useRef(onRuntimeFailure);
  onRuntimeFailureRef.current = onRuntimeFailure;

  const doc = useSlideStore((s) => s.doc);
  const slideIndex = useSlideStore((s) => s.slideIndex);
  const selection = useSlideStore((s) => s.selection);
  const scale = useSlideStore((s) => s.viewport.scale);
  const panX = useSlideStore((s) => s.viewport.panX);
  const panY = useSlideStore((s) => s.viewport.panY);
  const viewportWidth = useSlideStore((s) => s.viewport.width);
  const viewportHeight = useSlideStore((s) => s.viewport.height);
  const showPlaceholders = useSlideStore((s) => s.showPlaceholders);
  const viewMode = useSlideStore((s) => s.viewMode);
  const masterKind = useSlideStore((s) => s.masterKind);
  const masterIndex = useSlideStore((s) => s.masterIndex);
  // Guides/rulers are store state, so a subscription is needed to trigger a redraw
  const showRulers = useSlideStore((s) => s.showRulers);
  /** M2-8：拼写检查开关同样只影响渲染，必须订阅后进重绘依赖 */
  const spellcheck = useSlideStore((s) => s.spellcheck);
  const guides = useSlideStore((s) => s.guides);
  const penMode = useSlideStore((s) => s.penMode);
  const drawShapeGeom = useSlideStore((s) => s.drawShapeGeom);
  const penPoints = useSlideStore((s) => s.penPoints);
  const pathEditId = useSlideStore((s) => s.pathEditId);
  const activePathNode = useSlideStore((s) => s.activePathNode);
  const groupPath = useSlideStore((s) => s.groupPath);
  const activeThreadId = useSlideStore((s) => s.activeThreadId);

  const applyTransform = useCallback(() => {
    const canvas = canvasRef.current;
    const handle = handleRef.current;
    if (!canvas || !handle) return;
    const state = useSlideStore.getState();
    // scale === 0 means "not fitted yet": compute the fit once from the container size and write it back so the toolbar shows a real ratio
    const fitted = fitScale(
      state.doc,
      { width: canvas.clientWidth, height: canvas.clientHeight },
      24,
    );
    const nextScale = state.viewport.scale > 0 ? state.viewport.scale : fitted;
    if (state.viewport.scale <= 0) state.setScale(nextScale);
    // The page is centered by default, then the user's pan offset is added
    const x =
      Math.max(0, (canvas.clientWidth - state.doc.width * nextScale) / 2) +
      (state.viewport.panX ?? 0);
    const y =
      Math.max(0, (canvas.clientHeight - state.doc.height * nextScale) / 2) +
      (state.viewport.panY ?? 0);
    transformRef.current = { scale: nextScale, x, y };
    handle.setTransform({ scale: nextScale, x, y });
  }, []);

  /**
   * 媒体悬停：显示对象下方的播放控制条。
   * 离开时延迟清空，让鼠标可以从画布卡片移到控制条上而不闪断；真正清空前再确认一次
   * —— 画布的 `mouseleave` 有时比控制条的 `mouseenter` 还晚到，只看延迟会被它误清。
   */
  const hoverMedia = useCallback((id: string | null) => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    if (id) {
      setHoverMediaId(id);
      return;
    }
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      // 指针已经落在控制条上（:hover 命中）：保持展开
      const bar = document.querySelector('[data-testid="media-preview"]');
      if (bar?.matches(':hover')) return;
      setHoverMediaId(null);
    }, 160);
  }, []);

  const syncNow = useCallback(() => {
    const handle = handleRef.current;
    if (!handle) return;
    const state = useSlideStore.getState();
    if (state.viewMode === 'master') {
      // Master view: edit master/layout elements directly without the inherited layer (or it would double up)
      // Master view edits the master container itself, so its own background is what shows
      const masterBg = state.doc.masters[state.masterIndex]?.background;
      handle.renderBackground(state.doc, [], masterBg ?? state.doc.theme.colors.lt1 ?? '#FFFFFF');
      handle.sync(containerElements(state), state.doc, {
        enteredGroups: state.groupPath,
        spellcheck: state.spellcheck,
      });
      handle.renderCustomGuides(state.showRulers ? state.guides : [], {
        width: state.doc.width,
        height: state.doc.height,
      });
      handle.setSelection(state.selection, containerElements(state), {
        pathEditId: state.pathEditId,
        activePathNode: state.activePathNode,
      });
      // Comments belong to slides only, so master/layout views show no markers
      handle.renderComments([], null);
      return;
    }
    const slide = state.doc.slides[state.slideIndex];
    if (!slide) return;
    const layout = state.doc.layouts.find((item) => item.id === slide.layoutId);
    const master = layout
      ? state.doc.masters.find((item) => item.id === layout.masterId)
      : undefined;
    // Master/layout only serve as geometry reference: PowerPoint's normal view shows no placeholder captions, so drop the text too
    const inherited = state.showPlaceholders
      ? [...(master?.elements ?? []), ...(layout?.elements ?? [])].map(stripPlaceholderText)
      : [];
    handle.renderBackground(
      state.doc,
      inherited,
      slideBackgroundOf(state.doc, slide) ?? state.doc.theme.colors.lt1 ?? '#FFFFFF',
    );
    handle.sync(slide.elements, state.doc, {
      enteredGroups: state.groupPath,
      spellcheck: state.spellcheck,
    });
    // Manual guides are drawn above the content layer and always follow the document size
    handle.renderCustomGuides(state.showRulers ? state.guides : [], {
      width: state.doc.width,
      height: state.doc.height,
    });
    // The sync rebuilds text/shape/table nodes by id (these types bypass the fast property path), and the
    // Transformer still points at the destroyed old nodes, so it must be reattached to the current selection;
    // otherwise rotation handles end up misplaced and resize handles disappear after dragging.
    handle.setSelection(state.selection, slide.elements, {
      pathEditId: state.pathEditId,
      activePathNode: state.activePathNode,
    });
    handle.renderComments(
      threadsForSlide(state.doc.comments ?? [], slide.id),
      state.activeThreadId,
    );
  }, []);

  /**
   * Wheel（PowerPoint 式）：⌘/Ctrl + 滚轮 = 以指针为锚点缩放；
   * 普通滚轮 = 整页可见时直接翻页，放大超出视口后才在页内滚动、滚到页边再翻页。
   *
   * 之前普通滚轮是"平移画布"且平移无边界，整页本来就完整可见，滚动只会把页面推出视口。
   * 判定逻辑在 `interaction/wheel.ts`，这里只负责手势节流与落地。
   */
  const handleWheel = useCallback((event: WheelEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    event.preventDefault();
    const state = useSlideStore.getState();
    const rect = canvas.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    const current = transformRef.current.scale;
    // 按行 / 按页上报的滚轮单位先换算成像素，否则 Firefox 的一格滚轮几乎没有效果
    const pixels = wheelPixels(event.deltaY, event.deltaMode, canvas.clientHeight);

    if (event.ctrlKey || event.metaKey) {
      const next = Math.min(3, Math.max(0.1, Math.round((current - pixels * 0.002) * 100) / 100));
      if (next === current) return;
      const { x, y } = transformRef.current;
      const pageX = (px - x) / current;
      const pageY = (py - y) / current;
      const centerX = Math.max(0, (canvas.clientWidth - state.doc.width * next) / 2);
      const centerY = Math.max(0, (canvas.clientHeight - state.doc.height * next) / 2);
      state.setViewport({
        scale: next,
        panX: px - pageX * next - centerX,
        panY: py - pageY * next - centerY,
      });
      return;
    }

    // 横向滚轮 / 触控板横滑仍然平移（store 会把它夹在页面左右边缘之间）
    if (event.deltaX !== 0) {
      state.setViewport({ panX: (state.viewport.panX ?? 0) - event.deltaX });
    }
    if (pixels === 0) return;

    // 一次连续滚动只翻一页：方向变了或停顿超过阈值才算新手势
    const now = performance.now();
    const gesture = wheelGestureRef.current;
    const direction: 1 | -1 = pixels > 0 ? 1 : -1;
    if (now - gesture.at > WHEEL_GESTURE_GAP_MS || gesture.direction !== direction) {
      gesture.used = false;
      gesture.acc = 0;
    }
    gesture.at = now;
    gesture.direction = direction;

    const step = wheelStep(
      {
        contentHeight: state.doc.height * current,
        viewHeight: canvas.clientHeight,
        panY: state.viewport.panY ?? 0,
      },
      pixels,
    );
    if (step.kind === 'pan') {
      state.setViewport({ panY: step.panY });
      return;
    }
    if (gesture.used) return;
    gesture.acc += pixels;
    if (Math.abs(gesture.acc) < WHEEL_SLIDE_THRESHOLD) return;
    // Already at the first / last slide: keep the scroll position, don't pretend to flip
    const nextIndex = state.slideIndex + step.direction;
    if (nextIndex < 0 || nextIndex >= state.doc.slides.length) return;
    gesture.used = true;
    gesture.acc = 0;
    // Start the new page at its top (or bottom when going back): leaving the old scroll offset
    // would put the next slide right at the edge, so one more scroll would flip again immediately.
    const overflow = state.doc.height * current - canvas.clientHeight;
    state.setViewport({ panY: step.direction > 0 ? 0 : -Math.max(0, overflow) });
    state.selectSlide(nextIndex);
  }, []);

  /** Pen preview: placed points are page coordinates, the overlay draws in viewport coordinates */
  useEffect(() => {
    const handle = handleRef.current;
    if (!handle) return;
    const { scale: viewScale, x, y } = transformRef.current;
    handle.renderPenPreview(
      penPoints.map((point) => ({ x: point.x * viewScale + x, y: point.y * viewScale + y })),
    );
  }, [penPoints]);

  /**
   * Hide / restore an element's static text during inline editing.
   *
   * The editing overlay is transparent DOM and the textarea renders the text alone; if the canvas kept drawing it, it would double.
   * Mutating nodes imperatively (bypassing the store) is deliberate: opening the editor shouldn't count as a document change,
   * otherwise a full sync would misplace the textarea that was just mounted.
   */
  const setStaticTextVisible = useCallback((id: string, visible: boolean) => {
    const layer = handleRef.current?.contentLayer;
    const text = layer?.findOne<Konva.Group>(`#${id}`)?.findOne<Konva.Group>('.text');
    if (!layer || !text) return;
    text.visible(visible);
    layer.batchDraw();
  }, []);

  /**
   * Wrap up: restore the static text and destroy the overlay.
   * Idempotent and reentrant — the editor itself calls back in on destroy (Esc / blur),
   * so the ref is cleared before destroy and repeated calls short-circuit.
   */
  const closeEditor = useCallback(() => {
    const editingId = editingIdRef.current;
    editingIdRef.current = null;
    if (editingId) setStaticTextVisible(editingId, true);
    const editor = editorRef.current;
    editorRef.current = null;
    editor?.destroy();
  }, [setStaticTextVisible]);

  const startEditing = useCallback(
    (id: string) => {
      const wrapper = wrapperRef.current;
      if (!wrapper) return;
      const state = useSlideStore.getState();
      const element = containerElements(state).find((item) => item.id === id);
      // A shape without a body is still text-capable: editing one starts from an empty paragraph
      const body =
        element?.type === 'text'
          ? element.body
          : element?.type === 'shape'
            ? (element.body ?? createTextBody(''))
            : undefined;
      if (!element || !body) return;
      closeEditor();
      // Static text steps aside for the textarea (otherwise it doubles the same text on the canvas)
      editingIdRef.current = element.id;
      setStaticTextVisible(element.id, false);
      editorRef.current = openTextEditor(
        {
          id: element.id,
          x: element.x,
          y: element.y,
          width: element.width,
          height: element.height,
          body,
        },
        {
          host: wrapper,
          transform: transformRef.current,
          labels: {
            bold: t('tools.slide.bold'),
            italic: t('tools.slide.italic'),
            underline: t('tools.slide.underline'),
            strike: t('tools.slide.strike'),
            fontSize: t('tools.slide.fontSize'),
            color: t('tools.slide.color'),
          },
          onCommit: (elementId, nextBody) => {
            useSlideStore.getState().patchElement(elementId, { body: nextBody } as never);
            closeEditor();
            syncNow();
          },
          // Esc cancel / blur without changes never reach onCommit, but the static text still has to be restored
          onClose: closeEditor,
        },
      );
    },
    [closeEditor, setStaticTextVisible, syncNow, t],
  );

  /**
   * M1-1: Enter (or the "edit text" menu) flows through store state because the inline editor lives
   * here. The request is cleared before opening so a re-render cannot reopen a closed editor.
   */
  const pendingTextEditId = useSlideStore((s) => s.pendingTextEditId);
  useEffect(() => {
    if (!pendingTextEditId) return;
    useSlideStore.getState().setPendingTextEdit(null);
    startEditing(pendingTextEditId);
  }, [pendingTextEditId, startEditing]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let observer: ResizeObserver | null = null;

    const callbacks: StageCallbacks = {
      onSelect: (ids, additive) => useSlideStore.getState().select(ids, additive),
      onDragStart: () => {
        draggingRef.current = true;
        useSlideStore.getState().commit();
      },
      onDragMove: (id, x, y) => useSlideStore.getState().patchElement(id, { x, y }, false),
      onDragEnd: (id, x, y) => {
        useSlideStore.getState().patchElement(id, { x, y }, false);
        draggingRef.current = false;
        syncNow();
      },
      onDragCopy: (origin) => {
        useSlideStore.getState().duplicateAtPositions(origin);
        syncNow();
      },
      onTransformEnd: (changes: TransformChange[]) => {
        const state = useSlideStore.getState();
        draggingRef.current = false;
        if (changes.length === 0) return;
        // No store writes during the transform: push one history snapshot here instead, so a multi-select transform is one undo step
        state.commit();
        for (const change of changes) {
          const { id, ...patch } = change;
          state.patchElement(id, patch as never, false);
        }
        syncNow();
      },
      onShapeAdjust: (id, adj) => {
        useSlideStore.getState().setShapeAdjustment(id, adj);
        syncNow();
      },
      onTableResize: (id, size) => {
        // 拖拽期间不动 store，这里一次性提交 → 一次拖拽正好一步撤销
        useSlideStore.getState().patchElement(id, size as Partial<SlideElement>);
        syncNow();
      },
      onConnectorEnd: (id, which, end, geometry) => {
        const patch: Partial<SlideElement> =
          which === 'start'
            ? { ...geometry, startCxn: end ?? undefined }
            : { ...geometry, endCxn: end ?? undefined };
        useSlideStore.getState().patchElement(id, patch);
        syncNow();
      },
      onBackgroundClick: () => {
        closeEditor();
        useSlideStore.getState().select([]);
      },
      onTextEdit: (id) => startEditing(id),
      onContextMenu: ({ x, y, elementId }) =>
        setMenu({ kind: elementId ? 'element' : 'canvas', x, y, elementId }),
      onCellSelect: (cell) => useSlideStore.getState().setActiveCell(cell),
      onPan: (dx, dy) => {
        const state = useSlideStore.getState();
        state.setViewport({
          panX: (state.viewport.panX ?? 0) + dx,
          panY: (state.viewport.panY ?? 0) + dy,
        });
      },
      getSnapContext: () => {
        const state = useSlideStore.getState();
        // Snap targets come from the "current editing container": in master view, snap to master elements rather than slide elements;
        // inside an entered group, snap to that group's siblings
        const others = elementsAtPath(containerElements(state), state.groupPath)
          .filter((element) => !state.selection.includes(element.id))
          .map((element) => ({
            x: element.x,
            y: element.y,
            width: element.width,
            height: element.height,
          }));
        return {
          page: { width: state.doc.width, height: state.doc.height },
          others,
          extraX: state.guides.filter((g) => g.axis === 'x').map((g) => g.position),
          extraY: state.guides.filter((g) => g.axis === 'y').map((g) => g.position),
          grid: state.gridSnap ? GRID_SIZE : 0,
        };
      },
      getSelection: () => useSlideStore.getState().selection,
      getEditableIds: () => {
        const state = useSlideStore.getState();
        return elementsAtPath(containerElements(state), state.groupPath).map((item) => item.id);
      },
      onEnterGroup: (id) => useSlideStore.getState().enterGroup(id),
      onSelectComment: (id) => useSlideStore.getState().setActiveThread(id),
      // 媒体卡片的播放三角：控制条照常出现，并立即开播
      onMediaPreview: (id) => {
        setAutoPlayMediaId(id);
        setHoverMediaId(id);
      },
      onMediaHover: (id) => hoverMedia(id),
      isPenMode: () => useSlideStore.getState().penMode,
      onPenPoint: (x, y) => useSlideStore.getState().addPenPoint({ x, y }),
      onPenFinish: () => useSlideStore.getState().finishPen(),
      // 形状绘制：按下时 store 里存着待建几何，松手按拉出来的框建形状（单击则用默认尺寸）
      isShapeDrawMode: () => useSlideStore.getState().drawShapeGeom !== null,
      onShapeDrawn: (rect) => {
        const state = useSlideStore.getState();
        const geom = state.drawShapeGeom;
        if (!geom) return;
        const hasSize = rect.width >= 8 && rect.height >= 8;
        state.addElement(
          createShapeElement(
            state.doc,
            geom,
            hasSize ? rect : { ...rect, width: 240, height: 160 },
          ),
        );
        state.setDrawShapeGeom(null);
      },
      onPathCommands: (id, commands) => {
        useSlideStore.getState().setPathCommands(id, commands);
        syncNow();
      },
      onPathActive: (index) => useSlideStore.getState().setActivePathNode(index),
      onPathToggleSmooth: (id, index) => {
        useSlideStore.getState().togglePathNode(id, index);
        syncNow();
      },
    };

    // Instantiate one tick later: under StrictMode the effect mounts → unmounts → remounts
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      try {
        const handle = createStage(canvas, callbacks);
        handleRef.current = handle;
        handle.setSize(canvas.clientWidth || 800, canvas.clientHeight || 450);
        applyTransform();
        syncNow();
      } catch {
        onRuntimeFailureRef.current();
      }
    }, 0);

    // passive:false is required, otherwise preventDefault has no effect and the page scrolls along
    canvas.addEventListener('wheel', handleWheel, { passive: false });

    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        const currentCanvas = canvasRef.current;
        if (!currentCanvas) return;
        const width = currentCanvas.clientWidth;
        const height = currentCanvas.clientHeight;
        // Record the size before the stage guard: the observer's first callback runs before the
        // (one tick late) stage exists, and that was the only write of width/height — so the store
        // kept 0×0 forever, leaving pan clamping and ruler/preview geometry without a real viewport.
        useSlideStore.getState().setViewport({ width, height });
        const handle = handleRef.current;
        if (!handle) return;
        handle.setSize(width, height);
        applyTransform();
      });
      observer.observe(canvas);
    }

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      canvas.removeEventListener('wheel', handleWheel);
      observer?.disconnect();
      closeEditor();
      handleRef.current?.destroy();
      handleRef.current = null;
    };
  }, [applyTransform, closeEditor, handleWheel, hoverMedia, startEditing, syncNow]);

  useEffect(() => {
    applyTransform();
  }, [applyTransform, doc.width, doc.height, scale, panX, panY]);

  useEffect(() => {
    if (draggingRef.current) return;
    syncNow();
  }, [
    doc,
    guides,
    showPlaceholders,
    showRulers,
    spellcheck,
    slideIndex,
    viewMode,
    masterKind,
    masterIndex,
    // Entering / leaving a group changes which children are hit-testable, so the nodes are rebuilt
    groupPath,
    syncNow,
  ]);

  // Focus moves between threads more often than the document changes: only recolour the markers
  useEffect(() => {
    const handle = handleRef.current;
    if (!handle) return;
    const state = useSlideStore.getState();
    const slide = state.doc.slides[state.slideIndex];
    if (!slide) return;
    handle.renderComments(
      threadsForSlide(state.doc.comments ?? [], state.viewMode === 'normal' ? slide.id : ''),
      state.activeThreadId,
    );
  }, [activeThreadId]);

  // Selection, node-edit target and the focused anchor all change which handles are drawn
  useEffect(() => {
    const state = useSlideStore.getState();
    handleRef.current?.setSelection(state.selection, containerElements(state), {
      pathEditId: state.pathEditId,
      activePathNode: state.activePathNode,
    });
  }, [selection, pathEditId, activePathNode]);

  // 绘制模式：Esc 退出（与画笔工具一致；点画布不取消，避免误触丢失已选形状）
  useEffect(() => {
    if (!drawShapeGeom) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      useSlideStore.getState().setDrawShapeGeom(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawShapeGeom]);

  // Close the menu after the document changes via keyboard edits / undo / menu actions, so it doesn't linger on a stale target.
  // slideIndex is deliberately not watched: right-clicking a thumbnail switches slides before the menu opens, which would close it at once.
  useEffect(() => {
    setMenu(null);
  }, [doc, viewMode, masterKind, masterIndex]);

  // 换页 / 切到母版视图：悬停与播放目标都不再属于当前页
  useEffect(() => {
    setHoverMediaId(null);
    setPinnedMediaId(null);
    setAutoPlayMediaId(null);
  }, [slideIndex, viewMode, masterKind, masterIndex]);

  // 悬停延迟清空的定时器要跟着卸载一起取消
  useEffect(
    () => () => {
      if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    },
    [],
  );

  /** 当前页的媒体元素（媒体只出现在幻灯片上，母版视图不给播放控件） */
  const mediaElementOf = (id: string | null) => {
    if (!id) return undefined;
    const found = doc.slides[slideIndex]?.elements.find((item) => item.id === id);
    return found?.type === 'audio' || found?.type === 'video' ? found : undefined;
  };
  /** 选中的单个媒体对象也算"获得焦点"，控制条随之出现 */
  const selectedMedia = selection.length === 1 ? mediaElementOf(selection[0]) : undefined;
  const previewElement =
    mediaElementOf(hoverMediaId) ?? selectedMedia ?? mediaElementOf(pinnedMediaId);
  const previewAsset = previewElement ? doc.media[previewElement.mediaId] : undefined;
  const previewUrl = previewAsset ? getMediaUrl(previewAsset) : undefined;

  // 页面坐标 → 容器坐标：与 applyTransform 同一套公式，缩放 / 平移后控制条跟着对象走
  const viewScale =
    scale > 0
      ? scale
      : fitScale(doc, { width: viewportWidth || 800, height: viewportHeight || 450 }, 24);
  const pageLeft = Math.max(0, (viewportWidth - doc.width * viewScale) / 2) + (panX ?? 0);
  const pageTop = Math.max(0, (viewportHeight - doc.height * viewScale) / 2) + (panY ?? 0);

  return (
    <div ref={wrapperRef} className="relative min-h-[360px] flex-1 overflow-hidden">
      <div
        ref={canvasRef}
        className="slide-stage"
        aria-label="slide canvas"
        style={penMode || drawShapeGeom ? { cursor: 'crosshair' } : undefined}
      />
      <Rulers containerRef={canvasRef} />
      {previewElement && previewAsset && previewUrl ? (
        <MediaPreview
          key={previewElement.id}
          element={previewElement}
          asset={previewAsset}
          url={previewUrl}
          rect={{
            left: pageLeft + previewElement.x * viewScale,
            top: pageTop + previewElement.y * viewScale,
            width: Math.max(1, previewElement.width * viewScale),
            height: Math.max(1, previewElement.height * viewScale),
          }}
          container={{ width: viewportWidth, height: viewportHeight }}
          autoPlay={autoPlayMediaId === previewElement.id}
          onHoverChange={(inside) => hoverMedia(inside ? previewElement.id : null)}
          onPlayingChange={(playing) => {
            if (playing) {
              setPinnedMediaId(previewElement.id);
              setAutoPlayMediaId((current) => (current === previewElement.id ? null : current));
            } else {
              setPinnedMediaId((current) => (current === previewElement.id ? null : current));
            }
          }}
        />
      ) : null}
      <SlideContextMenu target={menu} onClose={() => setMenu(null)} onEditText={startEditing} />
    </div>
  );
}

/** Strip the hint text from placeholder elements, keeping only geometry and fill (so master captions don't clutter the canvas) */
function stripPlaceholderText(element: SlideElement): SlideElement {
  if (element.type === 'text') {
    return { ...element, body: { ...element.body, paragraphs: [] } };
  }
  if (element.type === 'shape' && element.body) {
    const copy: SlideElement = { ...element };
    delete (copy as { body?: unknown }).body;
    return copy;
  }
  return element;
}

import { create } from 'zustand';
import type { ShapeGeometry } from '../../core/drawing/geometry';
import { resolvePresetGeometry } from '../../core/drawing/shapeDefs';
import {
  clampBounds,
  clampPan,
  computeAlign,
  computeDistribute,
  scaleDocForSize,
  slideBackgroundOf,
  unionBounds,
  type AlignMode,
  type AlignBox,
  type DistributeAxis,
} from './core';
import { withResolvedConnectors } from './model/connectors';
import {
  cloneDoc,
  cloneElement,
  createDoc,
  createId,
  createImageElement,
  createParagraph,
  createShapeElement,
  createSlide,
  createTextElement,
} from './model/factory';
import { createMediaFromFile } from './model/media';
import { buildDiagram, type DiagramTemplateId } from './model/diagram';
import { applyTableStyle } from './model/tableStyle';
import {
  commandsFromGeometry,
  commandsToSvg,
  geometryFromPoints,
  hasCustomGeometry,
  movePathAnchor,
  movePathControl,
  removePathAnchor,
  togglePathNodeSmooth,
} from '../../core/drawing/custGeom';
import { migrateDoc } from './model/migrate';
import {
  normalizeSections,
  removeSection as removeSectionAt,
  renameSection as renameSectionIn,
  splitSectionAt,
} from './model/sections';
import { buildSummarySlide, pruneSlideLinks } from './model/summary';
import { combineShapes, type CombineFailure } from './model/booleanCombine';
import type { BooleanOp } from '../../core/drawing/boolean';
import { replaceInDoc, type FindOptions, type TextHit } from './model/search';
import { applyStyleSnapshot, extractStyleSnapshot, type StyleSnapshot } from './model/style';
import { findTemplate, instantiateTemplate } from './model/templates';
import {
  addReply,
  createThread,
  setThreadResolved,
  type CommentAnchor,
  type CommentThread,
} from '../../core/comments/model';
import {
  elementsAtPath,
  findElementDeep,
  flattenElements,
  offsetElementsDeep,
  patchElementsDeep,
  removeElementsDeep,
} from './model/tree';
import { pruneAnimations } from './model/animation';
import { readClipboardContent, writeClipboardContent } from './io/clipboard';
import { parseClipboardHtml } from './io/clipboardHtml';
import type {
  ConnectorEnd,
  Fill,
  MediaAsset,
  PathCommand,
  ShapeElement,
  Slide,
  SlideDoc,
  SlideElement,
  TableCell,
  TableCellBorders,
  TableStyleId,
} from './model/types';

/** 表格单元格的四条边（M2-3） */
export type TableCellSide = keyof TableCellBorders;

/**
 * Slide editor state: `doc` is the single source of truth; the rest (selection / viewport / history) is session state.
 * Every action that mutates doc calls commit() first to push the old snapshot into history, so undo can replay it.
 */

const HISTORY_LIMIT = 50;

export interface Viewport {
  /** Canvas scale; 0 = not computed yet, the host fits it to the container */
  scale: number;
  width: number;
  height: number;
  /** Pan offset relative to the "page centered" position (produced by wheel panning / hand drag) */
  panX: number;
  panY: number;
}

export interface ImportReport {
  /** Number of elements downgraded to placeholder boxes */
  placeholders: number;
  skipped: string[];
  /** 未能还原的切换/动画标识（P2-5.5），如 `anim:preset22`；空数组表示全部还原 */
  unsupportedMotion?: string[];
}

interface SlideState {
  doc: SlideDoc;
  slideIndex: number;
  selection: string[];
  viewport: Viewport;
  showPlaceholders: boolean;
  past: SlideDoc[];
  future: SlideDoc[];
  report: ImportReport | null;
  /** Session clipboard: not part of doc, not in undo, lost when the page closes */
  clipboard: SlideElement[];
  /**
   * Enter-key / "edit text" request for the canvas (M1-1). The canvas owns the inline editor, so the
   * keyboard layer can only ask through state; the canvas clears it once consumed.
   */
  pendingTextEditId: string | null;
  /** Active table cell (set by clicking a cell on the canvas, used by the property panel to edit text) */
  activeCell: { row: number; col: number } | null;
  /** Grid snap toggle (dragging also snaps to multiples of GRID_SIZE when on) */
  gridSnap: boolean;
  /** Show rulers and guides */
  showRulers: boolean;
  /** M2-8：拼写检查（默认关闭；只画波浪线，不改文本、不拦输入） */
  spellcheck: boolean;
  /** Insert flyout tab (session UI state, shared by the toolbar and the menu bar) */
  insertPanel: 'shape' | 'chart' | 'icon' | 'formula' | null;
  /** Manual guides (session state, not part of doc / undo) */
  guides: { id: string; axis: 'x' | 'y'; position: number }[];
  /** Pen tool active (canvas clicks add path points instead of selecting) */
  penMode: boolean;
  /** 拖拽绘制的待建形状几何（null = 未进入绘制模式） */
  drawShapeGeom: ShapeGeometry | null;
  /** Points placed so far by the pen tool, in page coordinates */
  penPoints: { x: number; y: number }[];
  /** Node editing (P1-1.4): id of the custom-geometry shape whose anchors are editable */
  pathEditId: string | null;
  /** Command index of the anchor focused during node editing */
  activePathNode: number | null;
  /** Entered group ids, top-down (P1-1.5). Empty = editing the slide level */
  groupPath: string[];

  /** Author name used for new comments (P1-2); empty falls back to the anonymous label */
  commentAuthor: string;
  /** Thread highlighted in the comment panel */
  activeThreadId: string | null;

  /** View mode: normal editing / master editing */
  viewMode: ViewMode;
  /** In master view, whether a master or one of its layouts is being edited */
  masterKind: 'master' | 'layout';
  /** Target index in master view */
  masterIndex: number;
  /** Format painter: copied style snapshot (session state, not part of doc) */
  formatPainter: StyleSnapshot | null;

  setViewMode: (mode: ViewMode) => void;
  selectMasterTarget: (kind: 'master' | 'layout', index: number) => void;
  /** Set the current container background (normal view = slide background; master view = master/layout background) */
  setContainerBackground: (background: string | Fill | undefined) => void;
  /** Capture a style snapshot of the selection (format painter, step 1) */
  copyFormat: () => void;
  /** Apply the style snapshot to the selection (format painter, step 2) */
  applyFormat: () => void;
  clearFormatPainter: () => void;

  /** Replace all across slides (with an undo snapshot) */
  replaceAll: (query: string, replacement: string, options?: FindOptions) => void;
  /** Jump to a hit: switch slide and select the matching element */
  goToHit: (hit: TextHit) => void;

  loadDoc: (doc: SlideDoc, report?: ImportReport | null) => void;
  setDocName: (name: string) => void;
  /** Ask the canvas to open the inline text editor for an element (consumed and cleared by the canvas) */
  setPendingTextEdit: (id: string | null) => void;
  /**
   * Page size / orientation change (PowerPoint's "ensure fit").
   * Content is scaled proportionally and re-centered; the whole change is one undo step.
   */
  setPageSize: (width: number, height: number) => void;
  setViewport: (viewport: Partial<Viewport>) => void;
  setScale: (scale: number) => void;
  togglePlaceholders: () => void;

  selectSlide: (index: number) => void;
  addSlide: () => void;
  duplicateSlide: (index: number) => void;
  removeSlide: (index: number) => void;
  moveSlide: (from: number, to: number) => void;
  /**
   * Hide / unhide a slide (M2-4). A hidden slide stays in the deck and stays editable; it is skipped
   * when presenting and printing, and exported as `p:sld@show="0"`.
   */
  setSlideHidden: (index: number, hidden: boolean) => void;
  updateSlide: (
    patch: Partial<Pick<Slide, 'background' | 'layoutId' | 'notes' | 'transition' | 'animations'>>,
  ) => void;
  /** Sections (P2-S6): start a new section at this slide (no-op for the first slide or an existing boundary) */
  splitSection: (index: number, name: string) => void;
  renameSection: (id: string, name: string) => void;
  /** Delete a section: its slides join the previous one; the last pair collapses back to a flat deck */
  removeSection: (id: string) => void;
  /** Summary page (S6.3): insert an agenda slide after the current one, one linked tile per section */
  insertSummarySlide: (title: string) => void;

  select: (ids: string[], additive?: boolean) => void;
  addElement: (element: SlideElement) => void;
  /** Enter / leave the pen tool (leaving clears the in-progress path) */
  setPenMode: (on: boolean) => void;
  setDrawShapeGeom: (geom: ShapeGeometry | null) => void;
  /** Pen: add one point (page coordinates) */
  addPenPoint: (point: { x: number; y: number }) => void;
  /** Pen: close the path and insert it as a custom-geometry shape (needs ≥ 2 points) */
  finishPen: () => void;
  /** Pen: discard the in-progress path and leave the tool */
  cancelPen: () => void;
  /** Enter / leave node editing for a custom-geometry shape (null = off) */
  setPathEdit: (id: string | null) => void;
  /** Focus one anchor (or clear) while editing nodes */
  setActivePathNode: (index: number | null) => void;
  /** Replace the custom geometry of a shape (one undo step) */
  setPathCommands: (id: string, commands: PathCommand[]) => void;
  /** Move one anchor of the edited path (normalized coordinates) */
  movePathNode: (id: string, index: number, x: number, y: number) => void;
  /** Move one bezier control handle of the edited path */
  movePathHandle: (id: string, index: number, which: 'in' | 'out', x: number, y: number) => void;
  /** Delete one anchor (needs ≥ 2 remaining) */
  removePathNode: (id: string, index: number) => void;
  /** Toggle one anchor between smooth and corner */
  togglePathNode: (id: string, index: number) => void;
  /** Enter a group (double-click): its children become selectable */
  enterGroup: (id: string) => void;
  /** Leave the deepest entered group, selecting it as a whole */
  exitGroup: () => void;

  setCommentAuthor: (name: string) => void;
  setActiveThread: (id: string | null) => void;
  /** New thread anchored to the selected element, or to the page centre when nothing is selected */
  addComment: (body: string, author: string) => void;
  replyComment: (threadId: string, body: string, author: string) => void;
  setCommentResolved: (threadId: string, resolved: boolean) => void;
  deleteCommentThread: (threadId: string) => void;
  patchElement: (id: string, patch: Partial<SlideElement>, history?: boolean) => void;
  /** Update `adj1`/`adj2`… on a shape (canvas adjustment handle or property panel) */
  setShapeAdjustment: (id: string, adj: Record<string, number>) => void;
  /** Bind/unbind one end of a connector to a shape connection site */
  setConnectorEnd: (id: string, which: 'start' | 'end', end: ConnectorEnd | null) => void;
  patchSelected: (patch: Partial<SlideElement>, history?: boolean) => void;
  /**
   * Apply one patch to every top-level element of the current container in a single undo step.
   * The selection pane's "show all / lock all" needs this without first selecting everything.
   */
  patchAllElements: (patch: Partial<SlideElement>, history?: boolean) => void;
  /**
   * Computes a patch from each element's **own current value** and applies it in bulk (`updater` returning `null` skips it).
   *
   * `patchSelected` can only send one identical patch, which suits "set everything to the same value"; but
   * "toggle based on each current value" (bold switch) or "derive a new body from each body" (font/align) must
   * be computed per element, otherwise a multi-select overwrites every element's text with the first element's body.
   */
  patchSelectedWith: (
    updater: (element: SlideElement) => Partial<SlideElement> | null,
    history?: boolean,
  ) => void;
  moveSelected: (dx: number, dy: number) => void;
  removeSelected: () => void;
  duplicateSelected: () => void;
  /**
   * Copy the elements at the given start positions (⌘-drag copy). The dragged originals stay where the
   * user dropped them; the duplicates go back to where the drag began. One undo step.
   */
  duplicateAtPositions: (origin: { id: string; x: number; y: number }[]) => void;
  bringForward: () => void;
  sendBackward: () => void;
  bringToFront: () => void;
  sendToBack: () => void;
  alignSelected: (mode: AlignMode) => void;
  distributeSelected: (axis: DistributeAxis) => void;
  groupSelected: () => void;
  ungroupSelected: () => void;
  /**
   * M2-7：把导入降级出来的占位框换成一套可编辑图示（组合 + 形状 + 图标）。
   * 位置与尺寸沿用占位框，一步撤销；返回 false 表示目标不是占位框（菜单项据此不必出现）。
   */
  replacePlaceholderWithDiagram: (id: string, templateId: DiagramTemplateId) => boolean;
  /**
   * Boolean combine (P2-S5): merge the selected shapes into one custom-geometry shape.
   * Resolves with the outcome so the caller can tell "nothing selected" from "result was empty".
   */
  combineSelection: (op: BooleanOp) => Promise<'ok' | CombineFailure>;
  toggleLockSelected: () => void;
  toggleVisibleSelected: () => void;

  toggleGridSnap: () => void;
  toggleRulers: () => void;
  toggleSpellcheck: () => void;
  setInsertPanel: (panel: 'shape' | 'chart' | 'icon' | 'formula' | null) => void;
  addGuide: (axis: 'x' | 'y', position: number) => void;
  moveGuide: (id: string, position: number) => void;
  removeGuide: (id: string) => void;

  copySelected: () => void;
  cutSelected: () => void;
  pasteClipboard: () => void;
  /** Also publish the selection to the system clipboard so other apps and other tabs can read it */
  copySelectionToSystem: () => Promise<void>;
  /**
   * Paste with the system clipboard taking precedence; falls back to the in-memory clipboard when the
   * API is missing or the permission was denied, so ⌘V never becomes a no-op.
   */
  pasteSmart: () => Promise<void>;
  /** Insert elements that came from outside, merging their media into the document */
  pasteExternal: (elements: SlideElement[], media: Record<string, MediaAsset>) => void;
  /**
   * M2-2：替换图片的位图，保留位置 / 尺寸 / 裁剪 / 色调 / 边框。
   * 只换 `mediaId`——新图片尺寸不同也不重排框体，避免"换张图版式就散了"。
   */
  replaceImageMedia: (id: string, asset: MediaAsset) => void;
  /** 通用版：图片 / 视频 / 音频都只换 `mediaId`，框体与播放参数保持 */
  replaceElementMedia: (id: string, asset: MediaAsset) => void;
  /**
   * M2-2：就地重编码素材（图片压缩）。
   *
   * 保留 `mediaId`，所以同一素材被多张图片引用时会一起更新（与 PowerPoint 的压缩行为一致），
   * 也不用改元素的 `mediaId` 字段；撤销靠历史快照里的旧字节引用恢复。
   */
  updateImageMedia: (mediaId: string, asset: MediaAsset) => void;

  setActiveCell: (cell: { row: number; col: number } | null) => void;
  setTableSize: (rows: number, cols: number) => void;
  patchTableCell: (row: number, col: number, patch: Partial<TableCell>) => void;
  /** Merge the active cell horizontally with its right neighbor */
  mergeCellRight: () => void;
  /** Merge the active cell with the cell below it, covering every column the block already spans */
  mergeCellDown: () => void;
  /** Split the active cell (restores the covered right-hand cell) */
  splitCell: () => void;
  /** M2-3：整表套用配色方案（一步撤销，同时清掉单元格上的显式填充，否则样式看起来没生效） */
  setTableStyle: (styleId: TableStyleId) => void;
  /** M2-3：切换活动单元格的一条边框（默认 → 无 → 默认） */
  toggleCellBorder: (side: TableCellSide) => void;

  /** Promote the selection to master elements (they then appear on every slide). In master view this "moves into the layout" */
  promoteSelectedToMaster: () => void;
  /** Clear the master's shared elements */
  clearMasterElements: () => void;
  setMasterBackground: (color: string | undefined) => void;

  /** Replace all slides at once (used by Markdown outline generation) */
  replaceSlides: (slides: Slide[]) => void;
  applyTemplate: (templateId: string) => void;
  applyThemeColor: (key: string, color: string) => void;
  setThemeFont: (scope: 'major' | 'minor', font: string) => void;

  commit: () => void;
  undo: () => void;
  redo: () => void;
}

const emptyReport: ImportReport | null = null;

/**
 * View mode: normal editing vs master editing.
 *
 * In master view every element operation must target master/layout elements instead of the current slide's,
 * so the "current editing container" is abstracted into a reader/writer pair (`containerElements` /
 * `writeContainerElements`); each action only changes those two call sites,
 * avoiding a per-action rewrite of the slide lookup logic.
 */
export type ViewMode = 'normal' | 'master';
export type ContainerKind = 'slide' | 'master' | 'layout';

export interface ContainerRef {
  kind: ContainerKind;
  index: number;
}

/** Locate the current editing container: normal view = current slide; master view = selected master/layout */
export function containerRefOf(s: {
  viewMode: ViewMode;
  slideIndex: number;
  masterKind: 'master' | 'layout';
  masterIndex: number;
}): ContainerRef {
  return s.viewMode === 'master'
    ? { kind: s.masterKind, index: s.masterIndex }
    : { kind: 'slide', index: s.slideIndex };
}

/** Read container elements (returns an empty array when out of range, callers need no null check) */
function elementsOf(doc: SlideDoc, ref: ContainerRef): SlideElement[] {
  if (ref.kind === 'slide') return doc.slides[ref.index]?.elements ?? [];
  if (ref.kind === 'master') return doc.masters[ref.index]?.elements ?? [];
  return doc.layouts[ref.index]?.elements ?? [];
}

/** Container background (slide background in normal view, plus the owning layout/master fallback) */
export function containerBackgroundOf(doc: SlideDoc, ref: ContainerRef): string | Fill | undefined {
  if (ref.kind === 'slide') {
    const slide = doc.slides[ref.index];
    return slide ? slideBackgroundOf(doc, slide) : undefined;
  }
  if (ref.kind === 'master') return doc.masters[ref.index]?.background;
  return doc.layouts[ref.index]?.background;
}

type ContainerHost = Pick<
  SlideState,
  'doc' | 'viewMode' | 'slideIndex' | 'masterKind' | 'masterIndex'
>;

/** Read the element array of the current editing container */
export function containerElements(s: ContainerHost): SlideElement[] {
  return elementsOf(s.doc, containerRefOf(s));
}

/** Write the current container elements back and return a new doc (bumps version to invalidate thumbnail caches) */
function writeContainerElements(
  s: ContainerHost,
  next: SlideElement[] | ((current: SlideElement[]) => SlideElement[]),
): SlideDoc {
  const ref = containerRefOf(s);
  const current = elementsOf(s.doc, ref);
  const raw = typeof next === 'function' ? next(current) : next;
  // Bound connectors derive their box/points from the shapes they attach to, so every write
  // re-resolves them; free lines pass through untouched.
  const resolved = withResolvedConnectors(raw);
  if (ref.kind === 'slide') {
    const slides = s.doc.slides.map((slide, i) =>
      i === ref.index ? { ...slide, elements: resolved } : slide,
    );
    return { ...s.doc, slides, version: s.doc.version + 1 };
  }
  if (ref.kind === 'master') {
    const masters = s.doc.masters.map((master, i) =>
      i === ref.index ? { ...master, elements: resolved } : master,
    );
    return { ...s.doc, masters, version: s.doc.version + 1 };
  }
  const layouts = s.doc.layouts.map((layout, i) =>
    i === ref.index ? { ...layout, elements: resolved } : layout,
  );
  return { ...s.doc, layouts, version: s.doc.version + 1 };
}

/** Bulk patch by id (only matching elements change, the rest keep their references) */
function patchElements(
  elements: SlideElement[],
  patches: Map<string, Partial<SlideElement>>,
): SlideElement[] {
  return elements.map((el) => {
    const patch = patches.get(el.id);
    return patch ? ({ ...el, ...patch } as SlideElement) : el;
  });
}

function toBox(element: SlideElement): AlignBox {
  return { x: element.x, y: element.y, width: element.width, height: element.height };
}

/** Comments don't change the rendered page, so they never bump the thumbnail version counter */
function writeCommentThreads(doc: SlideDoc, threads: CommentThread[]): SlideDoc {
  return { ...doc, comments: threads };
}

/**
 * Keep the entered group only while the selection stays inside it.
 * A blank click or a top-level pick ends group editing, matching PowerPoint's click-outside exit.
 */
function groupPathAfterSelect(
  s: ContainerHost & { groupPath: string[] },
  selection: string[],
): string[] {
  if (s.groupPath.length === 0) return s.groupPath;
  if (selection.length === 0) return [];
  const level = elementsAtPath(containerElements(s), s.groupPath);
  return selection.every((id) => level.some((element) => element.id === id)) ? s.groupPath : [];
}

export const useSlideStore = create<SlideState>((set, get) => ({
  doc: createDoc(),
  slideIndex: 0,
  selection: [],
  viewport: { scale: 0, width: 0, height: 0, panX: 0, panY: 0 },
  showPlaceholders: true,
  past: [],
  future: [],
  report: emptyReport,
  clipboard: [],
  pendingTextEditId: null,
  activeCell: null,
  gridSnap: false,
  showRulers: true,
  spellcheck: false,
  penMode: false,
  drawShapeGeom: null,
  penPoints: [],
  pathEditId: null,
  activePathNode: null,
  groupPath: [],
  commentAuthor: '',
  activeThreadId: null,
  insertPanel: null,
  guides: [],
  viewMode: 'normal',
  masterKind: 'master',
  masterIndex: 0,
  formatPainter: null,

  setViewMode: (mode) => set({ viewMode: mode, selection: [], activeCell: null, groupPath: [] }),

  selectMasterTarget: (kind, index) =>
    set((s) => {
      const max = kind === 'master' ? s.doc.masters.length - 1 : s.doc.layouts.length - 1;
      return {
        masterKind: kind,
        masterIndex: Math.min(Math.max(index, 0), Math.max(0, max)),
        selection: [],
        groupPath: [],
      };
    }),

  setContainerBackground: (background) => {
    get().commit();
    set((s) => {
      const ref = containerRefOf(s);
      if (ref.kind === 'slide') {
        return {
          doc: {
            ...s.doc,
            slides: s.doc.slides.map((slide, i) =>
              i === ref.index ? { ...slide, background: background ?? undefined } : slide,
            ),
            version: s.doc.version + 1,
          },
        };
      }
      if (ref.kind === 'master') {
        return {
          doc: {
            ...s.doc,
            masters: s.doc.masters.map((master, i) =>
              i === ref.index ? { ...master, background: background ?? undefined } : master,
            ),
            version: s.doc.version + 1,
          },
        };
      }
      return {
        doc: {
          ...s.doc,
          layouts: s.doc.layouts.map((layout, i) =>
            i === ref.index ? { ...layout, background: background ?? undefined } : layout,
          ),
          version: s.doc.version + 1,
        },
      };
    });
  },

  copyFormat: () => {
    const state = get();
    const target = flattenElements(containerElements(state)).find((el) =>
      state.selection.includes(el.id),
    );
    if (!target) return;
    set({ formatPainter: extractStyleSnapshot(target) });
  },

  applyFormat: () => {
    const state = get();
    const snapshot = state.formatPainter;
    if (!snapshot || state.selection.length === 0) return;
    get().commit();
    set((s) => {
      const patches = new Map<string, Partial<SlideElement>>();
      for (const element of flattenElements(containerElements(s))) {
        if (!s.selection.includes(element.id)) continue;
        patches.set(element.id, applyStyleSnapshot(element, snapshot));
      }
      if (patches.size === 0) return s;
      return {
        doc: writeContainerElements(s, (current) => patchElementsDeep(current, patches)),
        // The format painter is single-use: it clears itself after applying (matching PowerPoint's click behavior)
        formatPainter: null,
      };
    });
  },

  clearFormatPainter: () => set({ formatPainter: null }),

  replaceAll: (query, replacement, options) => {
    if (!query.trim()) return;
    const state = get();
    const next = replaceInDoc(state.doc, query, replacement, options);
    // No hit: leave history alone so we don't create a "nothing changed" undo step
    if (next === state.doc) return;
    get().commit();
    set({ doc: next, activeCell: null });
  },

  goToHit: (hit) => {
    set((s) => ({
      slideIndex: Math.min(Math.max(hit.slideIndex, 0), s.doc.slides.length - 1),
      selection: hit.elementId ? [hit.elementId] : [],
      activeCell: hit.cell ?? null,
    }));
  },

  // Every source (pptx import / .sld open / draft restore / template apply) goes through migration here,
  // so the store always holds a document in the current schema
  loadDoc: (doc, report) =>
    set((s) => ({
      doc: migrateDoc(doc),
      slideIndex: 0,
      selection: [],
      past: [],
      future: [],
      report: report ?? null,
      // Re-fit the zoom after switching documents; a leftover pan would offset the new page
      viewport: { ...s.viewport, scale: 0, panX: 0, panY: 0 },
      pathEditId: null,
      activePathNode: null,
      groupPath: [],
      activeThreadId: null,
    })),

  setDocName: (name) => set((s) => ({ doc: { ...s.doc, name } })),

  setPendingTextEdit: (id) => set({ pendingTextEditId: id }),

  setPageSize: (width, height) => {
    const state = get();
    const targetWidth = Math.max(1, Math.round(width));
    const targetHeight = Math.max(1, Math.round(height));
    if (state.doc.width === targetWidth && state.doc.height === targetHeight) return;
    // One undo step for the whole resize: commit before replacing the document
    state.commit();
    const doc = scaleDocForSize(state.doc, targetWidth, targetHeight);
    // A smaller page may now fit the viewport, so re-clamp the existing pan against the new size
    set({ doc, viewport: { ...state.viewport, ...clampPan(doc, state.viewport) } });
  },

  setViewport: (viewport) =>
    set((s) => {
      // Every pan goes through the clamp: the page must never leave the viewport (see clampPan)
      const next = { ...s.viewport, ...viewport };
      return { viewport: { ...next, ...clampPan(s.doc, next) } };
    }),

  setScale: (scale) =>
    set((s) => {
      const next = {
        ...s.viewport,
        scale: Math.min(3, Math.max(0.1, Math.round(scale * 100) / 100)),
      };
      // Zooming out can make the page fit again: the old pan offset would leave it off-centre
      return { viewport: { ...next, ...clampPan(s.doc, next) } };
    }),

  togglePlaceholders: () => set((s) => ({ showPlaceholders: !s.showPlaceholders })),

  /** Push the current doc snapshot (history ring capped at HISTORY_LIMIT) */
  commit: () =>
    set((s) => {
      const past = [...s.past, cloneDoc(s.doc)].slice(-HISTORY_LIMIT);
      return { past, future: [] };
    }),

  undo: () =>
    set((s) => {
      const previous = s.past[s.past.length - 1];
      if (!previous) return s;
      return {
        past: s.past.slice(0, -1),
        future: [cloneDoc(s.doc), ...s.future].slice(0, HISTORY_LIMIT),
        doc: previous,
        slideIndex: Math.min(s.slideIndex, previous.slides.length - 1),
        selection: [],
        pathEditId: null,
        activePathNode: null,
        groupPath: [],
      };
    }),

  redo: () =>
    set((s) => {
      const next = s.future[0];
      if (!next) return s;
      return {
        past: [...s.past, cloneDoc(s.doc)].slice(-HISTORY_LIMIT),
        future: s.future.slice(1),
        doc: next,
        slideIndex: Math.min(s.slideIndex, next.slides.length - 1),
        selection: [],
        pathEditId: null,
        activePathNode: null,
        groupPath: [],
      };
    }),

  selectSlide: (index) =>
    set((s) => ({
      slideIndex: Math.min(Math.max(index, 0), s.doc.slides.length - 1),
      selection: [],
      groupPath: [],
      activeThreadId: null,
    })),

  addSlide: () => {
    get().commit();
    set((s) => {
      const slide = createSlide(s.doc.layouts[0]?.id);
      const slides = [...s.doc.slides];
      slides.splice(s.slideIndex + 1, 0, slide);
      return {
        doc: { ...s.doc, slides, version: s.doc.version + 1 },
        slideIndex: s.slideIndex + 1,
        selection: [],
      };
    });
  },

  duplicateSlide: (index) => {
    get().commit();
    set((s) => {
      const source = s.doc.slides[index];
      if (!source) return s;
      const copy: Slide = {
        ...cloneDoc({ ...s.doc, slides: [source] }).slides[0],
        id: createId('slide'),
      };
      const slides = [...s.doc.slides];
      slides.splice(index + 1, 0, copy);
      return {
        doc: { ...s.doc, slides, version: s.doc.version + 1 },
        slideIndex: index + 1,
        selection: [],
      };
    });
  },

  removeSlide: (index) => {
    get().commit();
    set((s) => {
      if (s.doc.slides.length <= 1) return s;
      const removed = s.doc.slides[index];
      const slides = s.doc.slides.filter((_, i) => i !== index);
      return {
        doc: {
          ...s.doc,
          slides: pruneSlideLinks(slides, new Set([removed.id])),
          // Deleting a section's first slide must not leave a boundary pointing at a missing slide
          sections: normalizeSections(s.doc.sections, slides),
          version: s.doc.version + 1,
        },
        slideIndex: Math.min(index, slides.length - 1),
        selection: [],
      };
    });
  },

  moveSlide: (from, to) => {
    get().commit();
    set((s) => {
      if (from === to || from < 0 || to < 0) return s;
      if (from >= s.doc.slides.length || to >= s.doc.slides.length) return s;
      const slides = [...s.doc.slides];
      const [moved] = slides.splice(from, 1);
      slides.splice(to, 0, moved);
      return {
        doc: { ...s.doc, slides, version: s.doc.version + 1 },
        slideIndex: to,
      };
    });
  },

  setSlideHidden: (index, hidden) => {
    const state = get();
    const slide = state.doc.slides[index];
    if (!slide || Boolean(slide.hidden) === hidden) return;
    state.commit();
    set((s) => ({
      doc: {
        ...s.doc,
        slides: s.doc.slides.map((item, i) =>
          // Drop the field when visible so a round trip doesn't keep `hidden: false` noise
          i === index ? { ...item, hidden: hidden || undefined } : item,
        ),
        version: s.doc.version + 1,
      },
    }));
  },

  updateSlide: (patch) => {
    get().commit();
    set((s) => {
      const slides = s.doc.slides.map((slide, i) =>
        i === s.slideIndex ? { ...slide, ...patch } : slide,
      );
      return { doc: { ...s.doc, slides, version: s.doc.version + 1 } };
    });
  },

  splitSection: (index, name) => {
    get().commit();
    set((s) => ({
      doc: {
        ...s.doc,
        sections: splitSectionAt(s.doc.sections, s.doc.slides, index, name),
        version: s.doc.version + 1,
      },
    }));
  },

  renameSection: (id, name) => {
    get().commit();
    set((s) => ({
      doc: {
        ...s.doc,
        sections: renameSectionIn(s.doc.sections, id, name),
        version: s.doc.version + 1,
      },
    }));
  },

  removeSection: (id) => {
    get().commit();
    set((s) => ({
      doc: {
        ...s.doc,
        sections: removeSectionAt(s.doc.sections, s.doc.slides, id),
        version: s.doc.version + 1,
      },
    }));
  },

  insertSummarySlide: (title) => {
    get().commit();
    set((s) => {
      const { slide } = buildSummarySlide(s.doc, title);
      const slides = [...s.doc.slides];
      // Right after the current slide: the summary reads as an agenda for what follows
      const at = Math.min(slides.length, s.slideIndex + 1);
      slides.splice(at, 0, slide);
      return {
        doc: { ...s.doc, slides, version: s.doc.version + 1 },
        slideIndex: at,
        selection: [],
      };
    });
  },

  select: (ids, additive = false) =>
    set((s) => {
      const selection = additive ? Array.from(new Set([...s.selection, ...ids])) : ids;
      // Node editing survives only while its shape stays selected
      const keepPath = Boolean(s.pathEditId && selection.includes(s.pathEditId));
      return {
        selection,
        // Clear the active table cell when the selection changes, so the panel doesn't point at an unselected table
        activeCell: null,
        pathEditId: keepPath ? s.pathEditId : null,
        activePathNode: keepPath ? s.activePathNode : null,
        // Picking something outside the entered group leaves it (PowerPoint behaviour)
        groupPath: groupPathAfterSelect(s, selection),
      };
    }),

  addElement: (element) => {
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => [...current, element]),
      selection: [element.id],
    }));
  },

  setPenMode: (on) => set({ penMode: on, penPoints: [] }),
  setDrawShapeGeom: (geom) => set({ drawShapeGeom: geom, penMode: false, penPoints: [] }),

  addPenPoint: (point) => set((s) => (s.penMode ? { penPoints: [...s.penPoints, point] } : {})),

  finishPen: () => {
    // A closing double-click arrives as two presses; drop the near-duplicate tail point
    const raw = get().penPoints;
    const points = raw.filter(
      (point, index) =>
        index === 0 || Math.hypot(point.x - raw[index - 1].x, point.y - raw[index - 1].y) > 2,
    );
    set({ penPoints: [], penMode: false });
    const built = geometryFromPoints(points);
    if (!built) return;
    const element = createShapeElement(get().doc, built.geom);
    element.x = built.x;
    element.y = built.y;
    element.width = built.width;
    element.height = built.height;
    get().addElement(element);
  },

  cancelPen: () => set({ penPoints: [], penMode: false }),

  setPathEdit: (id) => {
    if (!id) {
      set({ pathEditId: null, activePathNode: null });
      return;
    }
    const element = containerElements(get()).find((item) => item.id === id);
    if (!element || element.type !== 'shape' || !hasCustomGeometry(element.geom)) {
      set({ pathEditId: null, activePathNode: null });
      return;
    }
    set({ pathEditId: id, activePathNode: null, selection: [id], penMode: false, penPoints: [] });
  },

  setActivePathNode: (index) => set({ activePathNode: index }),

  setPathCommands: (id, commands) => {
    // A path needs a move plus one more command; anything shorter would be a dangling element
    if (commands.length < 2) return;
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) =>
        current.map((el) =>
          el.id === id && el.type === 'shape'
            ? {
                ...el,
                geom: {
                  ...el.geom,
                  kind: 'path',
                  custGeom: commands,
                  path: commandsToSvg(commands),
                },
              }
            : el,
        ),
      ),
    }));
  },

  movePathNode: (id, index, x, y) => {
    const element = containerElements(get()).find((item) => item.id === id);
    if (!element || element.type !== 'shape') return;
    const commands = commandsFromGeometry(element.geom);
    const next = movePathAnchor(commands, index, x, y);
    if (next === commands) return;
    get().setPathCommands(id, next);
  },

  movePathHandle: (id, index, which, x, y) => {
    const element = containerElements(get()).find((item) => item.id === id);
    if (!element || element.type !== 'shape') return;
    const commands = commandsFromGeometry(element.geom);
    const next = movePathControl(commands, index, which, x, y);
    if (next === commands) return;
    get().setPathCommands(id, next);
  },

  removePathNode: (id, index) => {
    const element = containerElements(get()).find((item) => item.id === id);
    if (!element || element.type !== 'shape') return;
    const commands = commandsFromGeometry(element.geom);
    const next = removePathAnchor(commands, index);
    if (next === commands) return;
    get().setPathCommands(id, next);
    get().setActivePathNode(null);
  },

  togglePathNode: (id, index) => {
    const element = containerElements(get()).find((item) => item.id === id);
    if (!element || element.type !== 'shape') return;
    const commands = commandsFromGeometry(element.geom);
    const next = togglePathNodeSmooth(commands, index);
    if (next === commands) return;
    get().setPathCommands(id, next);
  },

  enterGroup: (id) => {
    const state = get();
    // Only a group that sits on the current level can be entered
    const level = elementsAtPath(containerElements(state), state.groupPath);
    const target = level.find((element) => element.id === id);
    if (!target || target.type !== 'group') return;
    set({
      groupPath: [...state.groupPath, id],
      selection: [],
      pathEditId: null,
      activePathNode: null,
      activeCell: null,
    });
  },

  exitGroup: () => {
    const state = get();
    if (state.groupPath.length === 0) return;
    const leaving = state.groupPath[state.groupPath.length - 1];
    set({
      groupPath: state.groupPath.slice(0, -1),
      // Selecting the group as a whole is what the user expects after leaving it
      selection: [leaving],
      activeCell: null,
      pathEditId: null,
      activePathNode: null,
    });
  },

  setCommentAuthor: (name) => set({ commentAuthor: name }),

  setActiveThread: (id) => set({ activeThreadId: id }),

  addComment: (body, author) => {
    const state = get();
    // Master/layout views have no slide to anchor to
    if (state.viewMode !== 'normal' || !body.trim()) return;
    const slide = state.doc.slides[state.slideIndex];
    if (!slide) return;
    const target =
      state.selection.length === 1
        ? findElementDeep(containerElements(state), state.selection[0])
        : undefined;
    const anchor: CommentAnchor = target
      ? { kind: 'element', slideId: slide.id, elementId: target.id, dx: 0.5, dy: 0.5 }
      : {
          kind: 'page',
          slideId: slide.id,
          x: Math.round(state.doc.width / 2),
          y: Math.round(state.doc.height / 2),
        };
    const thread = createThread(anchor, { author, body });
    get().commit();
    set((s) => ({
      doc: writeCommentThreads(s.doc, [...(s.doc.comments ?? []), thread]),
      activeThreadId: thread.id,
    }));
  },

  replyComment: (threadId, body, author) => {
    if (!body.trim()) return;
    const state = get();
    const thread = (state.doc.comments ?? []).find((item) => item.id === threadId);
    if (!thread) return;
    const next = addReply(thread, { author, body });
    if (next === thread) return;
    get().commit();
    set((s) => ({
      doc: writeCommentThreads(
        s.doc,
        (s.doc.comments ?? []).map((item) => (item.id === threadId ? next : item)),
      ),
    }));
  },

  setCommentResolved: (threadId, resolved) => {
    const state = get();
    const thread = (state.doc.comments ?? []).find((item) => item.id === threadId);
    if (!thread) return;
    const next = setThreadResolved(thread, resolved);
    if (next === thread) return;
    get().commit();
    set((s) => ({
      doc: writeCommentThreads(
        s.doc,
        (s.doc.comments ?? []).map((item) => (item.id === threadId ? next : item)),
      ),
    }));
  },

  deleteCommentThread: (threadId) => {
    const state = get();
    if (!(state.doc.comments ?? []).some((item) => item.id === threadId)) return;
    get().commit();
    set((s) => ({
      doc: writeCommentThreads(
        s.doc,
        (s.doc.comments ?? []).filter((item) => item.id !== threadId),
      ),
      activeThreadId: s.activeThreadId === threadId ? null : s.activeThreadId,
    }));
  },

  patchElement: (id, patch, history = true) => {
    if (history) get().commit();
    set((s) => ({
      // Depth-aware: a child inside an entered group is patched in place
      doc: writeContainerElements(s, (current) =>
        patchElementsDeep(current, new Map([[id, patch]])),
      ),
    }));
  },

  patchAllElements: (patch, history = true) => {
    const state = get();
    if (containerElements(state).length === 0) return;
    if (history) state.commit();
    set((s) => ({
      // Spread over a discriminated union loses the discriminant, hence the assertion
      doc: writeContainerElements(s, (current) =>
        current.map((el) => ({ ...el, ...patch }) as SlideElement),
      ),
    }));
  },

  setShapeAdjustment: (id, adj) => {
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) =>
        current.map((el) => {
          if (el.id !== id || el.type !== 'shape') return el;
          const merged = { ...(el.geom.adj ?? {}), ...adj };
          return { ...el, geom: resolvePresetGeometry(el.geom.prst, merged) };
        }),
      ),
    }));
  },

  setConnectorEnd: (id, which, end) => {
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) =>
        current.map((el) => {
          if (el.id !== id || el.type !== 'line') return el;
          return which === 'start'
            ? { ...el, startCxn: end ?? undefined }
            : { ...el, endCxn: end ?? undefined };
        }),
      ),
    }));
  },

  patchSelected: (patch, history = true) => {
    if (history) get().commit();
    set((s) => {
      const patches = new Map<string, Partial<SlideElement>>();
      for (const id of s.selection) patches.set(id, patch);
      return { doc: writeContainerElements(s, (current) => patchElementsDeep(current, patches)) };
    });
  },

  patchSelectedWith: (updater, history = true) => {
    const state = get();
    const patches = new Map<string, Partial<SlideElement>>();
    for (const element of flattenElements(containerElements(state))) {
      if (!state.selection.includes(element.id)) continue;
      const patch = updater(element);
      // Skip empty patches (e.g. font size already at its limit) to avoid a "nothing changed" undo step
      if (patch && Object.keys(patch).length > 0) patches.set(element.id, patch);
    }
    if (patches.size === 0) return;
    if (history) get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => patchElements(current, patches)),
    }));
  },

  moveSelected: (dx, dy) =>
    set((s) => {
      // Page clamping only applies at slide level; children live in group-local coordinates
      const topLevel = new Set(containerElements(s).map((element) => element.id));
      return {
        doc: writeContainerElements(s, (current) =>
          offsetElementsDeep(current, s.selection, (element) =>
            topLevel.has(element.id)
              ? clampBounds({ ...element, x: element.x + dx, y: element.y + dy }, s.doc)
              : { x: element.x + dx, y: element.y + dy },
          ),
        ),
      };
    }),

  removeSelected: () => {
    get().commit();
    set((s) => {
      if (s.selection.length === 0) return s;
      // Deleting inside an entered group removes the child, not the group
      const doc = writeContainerElements(s, (current) => removeElementsDeep(current, s.selection));
      // 元素没了，它的动画也要走：留下悬空步骤会让放映时静默跳过一拍
      const slides = doc.slides.map((slide) => {
        if (!slide.animations?.length) return slide;
        const ids = new Set(flattenElements(slide.elements).map((element) => element.id));
        const animations = pruneAnimations(slide.animations, ids);
        return animations.length === slide.animations.length ? slide : { ...slide, animations };
      });
      return {
        doc: { ...doc, slides },
        selection: [],
        pathEditId: null,
        activePathNode: null,
      };
    });
  },

  duplicateAtPositions: (origin) => {
    if (origin.length === 0) return;
    const state = get();
    const byId = new Map(containerElements(state).map((element) => [element.id, element]));
    const copies: SlideElement[] = [];
    for (const item of origin) {
      const source = byId.get(item.id);
      if (!source) continue;
      copies.push({ ...cloneElement(source, true), x: item.x, y: item.y } as SlideElement);
    }
    if (copies.length === 0) return;
    state.commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => [...current, ...copies]),
    }));
  },

  duplicateSelected: () => {
    const { commit } = get();
    commit();
    set((s) => {
      const current = containerElements(s);
      const copies = current
        .filter((el) => s.selection.includes(el.id))
        .map((el) => {
          const copy = cloneElement(el, true);
          return { ...copy, x: copy.x + 16, y: copy.y + 16 } as SlideElement;
        });
      if (copies.length === 0) return s;
      return {
        doc: writeContainerElements(s, (list) => [...list, ...copies]),
        selection: copies.map((el) => el.id),
      };
    });
  },

  bringForward: () => {
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => {
        const elements = [...current];
        for (let index = elements.length - 2; index >= 0; index -= 1) {
          if (s.selection.includes(elements[index].id)) {
            const below = elements[index + 1];
            if (s.selection.includes(below.id)) continue;
            elements[index] = below;
            elements[index + 1] = current[index];
          }
        }
        return elements;
      }),
    }));
  },

  sendBackward: () => {
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => {
        const elements = [...current];
        for (let index = 1; index < elements.length; index += 1) {
          if (s.selection.includes(elements[index].id)) {
            const above = elements[index - 1];
            if (s.selection.includes(above.id)) continue;
            elements[index] = above;
            elements[index - 1] = current[index];
          }
        }
        return elements;
      }),
    }));
  },

  bringToFront: () => {
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => {
        const picked = current.filter((el) => s.selection.includes(el.id));
        if (picked.length === 0) return current;
        const rest = current.filter((el) => !s.selection.includes(el.id));
        // Move the selection to the end as a block, keeping its internal relative order
        return [...rest, ...picked];
      }),
    }));
  },

  sendToBack: () => {
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => {
        const picked = current.filter((el) => s.selection.includes(el.id));
        if (picked.length === 0) return current;
        const rest = current.filter((el) => !s.selection.includes(el.id));
        return [...picked, ...rest];
      }),
    }));
  },

  alignSelected: (mode) => {
    const state = get();
    const targets = containerElements(state).filter((el) => state.selection.includes(el.id));
    if (targets.length === 0) return;
    const boxes = targets.map(toBox);
    // Multi-select: align to the union bounds of the selection (align to selection); single: align to slide
    const bounds =
      targets.length > 1
        ? unionBounds(boxes)
        : { x: 0, y: 0, width: state.doc.width, height: state.doc.height };
    const deltas = computeAlign(mode, boxes, bounds);
    const patches = new Map<string, Partial<SlideElement>>();
    targets.forEach((element, index) => {
      const { dx, dy } = deltas[index];
      if (dx === 0 && dy === 0) return;
      patches.set(element.id, { x: element.x + dx, y: element.y + dy });
    });
    if (patches.size === 0) return;
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => patchElements(current, patches)),
    }));
  },

  distributeSelected: (axis) => {
    const state = get();
    const targets = containerElements(state).filter((el) => state.selection.includes(el.id));
    if (targets.length < 3) return;
    const deltas = computeDistribute(axis, targets.map(toBox));
    const patches = new Map<string, Partial<SlideElement>>();
    targets.forEach((element, index) => {
      const { dx, dy } = deltas[index];
      if (dx === 0 && dy === 0) return;
      patches.set(element.id, { x: element.x + dx, y: element.y + dy });
    });
    if (patches.size === 0) return;
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => patchElements(current, patches)),
    }));
  },

  groupSelected: () => {
    const state = get();
    // Grouping inside an entered group would need a path-aware writer; keep it at slide level for now
    if (state.groupPath.length > 0) return;
    const current = containerElements(state);
    const picked = current.filter((el) => state.selection.includes(el.id));
    if (picked.length < 2) return;
    const bounds = unionBounds(picked.map(toBox));
    // children store coordinates relative to the group origin (see the GroupElement comment)
    const children = picked.map(
      (element) =>
        ({
          ...cloneElement(element),
          x: element.x - bounds.x,
          y: element.y - bounds.y,
        }) as SlideElement,
    );
    const group: SlideElement = {
      id: createId('el'),
      type: 'group',
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
      children,
    };
    const rest = current.filter((el) => !state.selection.includes(el.id));
    // Insert at the earliest index among the selected elements to keep z-order intuitive
    const firstIndex = current.findIndex((el) => state.selection.includes(el.id));
    const elements = [...rest];
    elements.splice(Math.min(Math.max(firstIndex, 0), rest.length), 0, group);
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, elements),
      selection: [group.id],
    }));
  },

  combineSelection: async (op) => {
    const state = get();
    const picked = containerElements(state).filter(
      (element): element is ShapeElement =>
        element.type === 'shape' && state.selection.includes(element.id),
    );
    if (picked.length < 2) return 'too-few-shapes';

    // The clipper is async (it lazy-loads the backend), so build the result before touching history:
    // an empty/failed combine must not leave an undo entry behind
    const combined = await combineShapes(op, picked);
    if (!combined.ok) return combined.reason;

    get().commit();
    set((s) => {
      const elements = containerElements(s);
      const ids = new Set(picked.map((element) => element.id));
      const firstIndex = elements.findIndex((element) => ids.has(element.id));
      const rest = elements.filter((element) => !ids.has(element.id));
      // Keep the z-position of the bottom-most input, like the group action does
      rest.splice(Math.min(Math.max(firstIndex, 0), rest.length), 0, combined.element);
      return { doc: writeContainerElements(s, rest), selection: [combined.element.id] };
    });
    return 'ok';
  },

  ungroupSelected: () => {
    const state = get();
    if (state.groupPath.length > 0) return;
    const current = containerElements(state);
    const hasGroup = current.some((el) => state.selection.includes(el.id) && el.type === 'group');
    if (!hasGroup) return;
    const elements: SlideElement[] = [];
    const restored: string[] = [];
    for (const element of current) {
      if (!state.selection.includes(element.id) || element.type !== 'group') {
        elements.push(element);
        continue;
      }
      for (const child of element.children) {
        // Convert relative coordinates back to absolute page coordinates
        const abs = {
          ...cloneElement(child),
          x: element.x + child.x,
          y: element.y + child.y,
        } as SlideElement;
        elements.push(abs);
        restored.push(abs.id);
      }
    }
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, elements),
      selection: restored,
    }));
  },

  replacePlaceholderWithDiagram: (id, templateId) => {
    const state = get();
    const target = containerElements(state).find((element) => element.id === id);
    // 只接占位框：图表/公式有自己的编辑面板，误点不该被图示顶掉
    if (!target || target.type !== 'placeholder') return false;
    const group = buildDiagram(state.doc, templateId, target);
    get().commit();
    set((s) => {
      const elements = containerElements(s).map((element) => (element.id === id ? group : element));
      const doc = writeContainerElements(s, elements);
      // 原先指向占位框的动画步骤改指新组合，否则放映时会静默跳过一拍
      // 注意必须基于刚写回的 doc 改 slides：用 s.doc.slides 会把上面替换好的元素覆盖回去
      const slides = doc.slides.map((slide) => {
        if (!slide.animations?.length) return slide;
        if (!slide.animations.some((step) => step.elementId === id)) return slide;
        const animations = slide.animations.map((step) =>
          step.elementId === id ? { ...step, elementId: group.id } : step,
        );
        return { ...slide, animations };
      });
      // 导入报告里的"降级为占位框"数量同步减少：这条降级已经由用户手工消掉了
      const report =
        s.report && s.report.placeholders > 0
          ? { ...s.report, placeholders: s.report.placeholders - 1 }
          : s.report;
      return { doc: { ...doc, slides }, selection: [group.id], report };
    });
    return true;
  },

  toggleLockSelected: () => {
    const state = get();
    const targets = containerElements(state).filter((el) => state.selection.includes(el.id));
    if (targets.length === 0) return;
    // Lock everything if any target is unlocked, otherwise unlock everything
    const next = targets.some((el) => !el.locked);
    const patches = new Map<string, Partial<SlideElement>>(
      targets.map((el) => [el.id, { locked: next }]),
    );
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => patchElements(current, patches)),
      // A locked element should not stay selected
      selection: next ? [] : s.selection,
    }));
  },

  toggleVisibleSelected: () => {
    const state = get();
    const targets = containerElements(state).filter((el) => state.selection.includes(el.id));
    if (targets.length === 0) return;
    const next = targets.some((el) => el.visible !== false);
    const patches = new Map<string, Partial<SlideElement>>(
      targets.map((el) => [el.id, { visible: !next }]),
    );
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => patchElements(current, patches)),
    }));
  },

  copySelected: () => {
    const state = get();
    const picked = containerElements(state)
      .filter((el) => state.selection.includes(el.id))
      .map((el) => cloneElement(el, true));
    if (picked.length === 0) return;
    set({ clipboard: picked });
  },

  cutSelected: () => {
    get().copySelected();
    get().removeSelected();
  },

  pasteClipboard: () => {
    const state = get();
    if (state.clipboard.length === 0) return;
    const copies = state.clipboard.map(
      (el) => ({ ...cloneElement(el, true), x: el.x + 16, y: el.y + 16 }) as SlideElement,
    );
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => [...current, ...copies]),
      selection: copies.map((el) => el.id),
    }));
  },

  copySelectionToSystem: async () => {
    const state = get();
    const picked = containerElements(state).filter((el) => state.selection.includes(el.id));
    if (picked.length === 0) return;
    // Only the media actually referenced by the selection travels with it
    const media: Record<string, MediaAsset> = {};
    for (const element of picked) {
      if (element.type !== 'image') continue;
      const asset = state.doc.media[element.mediaId];
      if (asset) media[asset.id] = asset;
    }
    await writeClipboardContent({ elements: picked.map((el) => cloneElement(el, true)), media });
  },

  pasteSmart: async () => {
    /** 纯文本兜底：多行拆成多段，单行就是一个文本框 */
    const pastePlainText = (raw: string): void => {
      const doc = get().doc;
      const lines = raw.split('\n');
      const element = createTextElement(doc, lines[0] ?? '');
      if (element.type === 'text' && lines.length > 1) {
        element.body = { ...element.body, paragraphs: lines.map((line) => createParagraph(line)) };
      }
      get().pasteExternal([element], {});
    };

    const content = await readClipboardContent();
    if (!content) {
      get().pasteClipboard();
      return;
    }
    if (content.kind === 'elements') {
      get().pasteExternal(content.elements, content.media);
      return;
    }
    // M2-10: 先试 HTML（表格 / 绝对定位块 → 可编辑元素），解析不出内容再退回纯文本
    if (content.kind === 'html') {
      const parsed = parseClipboardHtml(content.html, get().doc);
      if (parsed && parsed.elements.length > 0) {
        get().pasteExternal(parsed.elements, {});
        return;
      }
      pastePlainText(content.text);
      return;
    }
    if (content.kind === 'text') {
      pastePlainText(content.text);
      return;
    }
    // A picture from another application: register it as media, then insert one image element
    const file = new File([content.bytes], 'clipboard.png', { type: content.mime });
    const result = await createMediaFromFile(file);
    if (!result.ok) {
      get().pasteClipboard();
      return;
    }
    const asset = result.value;
    set((s) => ({
      doc: { ...s.doc, media: { ...s.doc.media, [asset.id]: asset }, version: s.doc.version + 1 },
    }));
    get().addElement(createImageElement(get().doc, asset));
  },

  pasteExternal: (elements, media) => {
    if (elements.length === 0) return;
    const state = get();
    const copies = elements.map(
      (el) => ({ ...cloneElement(el, true), x: el.x + 16, y: el.y + 16 }) as SlideElement,
    );
    const merged: Record<string, MediaAsset> = { ...state.doc.media };
    for (const [id, asset] of Object.entries(media)) {
      // Prefer whichever copy actually carries bytes; never let a payload overwrite local media
      if (!merged[id]) merged[id] = asset;
      else if (!merged[id].bytes && asset.bytes) merged[id] = asset;
    }
    state.commit();
    set((s) => ({
      doc: writeContainerElements({ ...s, doc: { ...s.doc, media: merged } }, (current) => [
        ...current,
        ...copies,
      ]),
      selection: copies.map((el) => el.id),
    }));
  },

  replaceElementMedia: (id, asset) => {
    const state = get();
    const target = containerElements(state).find(
      (element) =>
        element.id === id &&
        (element.type === 'image' || element.type === 'video' || element.type === 'audio'),
    );
    if (!target) return;
    state.commit();
    set((s) => {
      const doc = writeContainerElements(s, (current) =>
        patchElements(current, new Map([[id, { mediaId: asset.id }]])),
      );
      return { doc: { ...doc, media: { ...doc.media, [asset.id]: asset } } };
    });
  },

  replaceImageMedia: (id, asset) => {
    // 图片替换 = 通用替换的类型子集，保留旧入口避免改动所有调用方
    get().replaceElementMedia(id, asset);
  },

  updateImageMedia: (mediaId, asset) => {
    const state = get();
    if (!state.doc.media[mediaId] || !asset.bytes) return;
    state.commit();
    set((s) => ({
      doc: {
        ...s.doc,
        media: { ...s.doc.media, [mediaId]: { ...asset, id: mediaId } },
        // Bump the doc version so thumbnail caches keyed off it also refresh
        version: s.doc.version + 1,
      },
    }));
  },

  setActiveCell: (cell) => set({ activeCell: cell }),

  toggleGridSnap: () => set((s) => ({ gridSnap: !s.gridSnap })),

  toggleRulers: () => set((s) => ({ showRulers: !s.showRulers })),

  toggleSpellcheck: () => set((s) => ({ spellcheck: !s.spellcheck })),

  setInsertPanel: (panel) => set({ insertPanel: panel }),

  addGuide: (axis, position) =>
    set((s) => ({
      guides: [...s.guides, { id: createId('guide'), axis, position: Math.round(position) }],
    })),

  moveGuide: (id, position) =>
    set((s) => ({
      guides: s.guides.map((guide) =>
        guide.id === id ? { ...guide, position: Math.round(position) } : guide,
      ),
    })),

  removeGuide: (id) => set((s) => ({ guides: s.guides.filter((guide) => guide.id !== id) })),

  setTableSize: (rows, cols) => {
    const state = get();
    const target = containerElements(state).find(
      (el) => state.selection.includes(el.id) && el.type === 'table',
    );
    if (!target || target.type !== 'table') return;
    const nextRows = Math.max(1, Math.min(50, Math.round(rows)));
    const nextCols = Math.max(1, Math.min(50, Math.round(cols)));
    if (nextRows === target.rows.length && nextCols === target.colWidths.length) return;

    const emptyCell = (): TableCell => ({ text: '', align: 'left', valign: 'middle' });
    // Keep existing content: pad missing rows/columns with empty cells, drop the removed ones
    const nextCells = target.rows.slice(0, nextRows).map((row) => {
      const copy = row.slice(0, nextCols);
      while (copy.length < nextCols) copy.push(emptyCell());
      return copy;
    });
    while (nextCells.length < nextRows) {
      nextCells.push(Array.from({ length: nextCols }, emptyCell));
    }
    // Divide row/column sizes evenly (there is no per-column resize entry point, even is most predictable)
    const colWidths = Array.from({ length: nextCols }, () => Math.round(target.width / nextCols));
    const rowHeights = Array.from({ length: nextRows }, () => Math.round(target.height / nextRows));
    const patches = new Map<string, Partial<SlideElement>>();
    patches.set(target.id, { rows: nextCells, colWidths, rowHeights });
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => patchElements(current, patches)),
      activeCell: null,
    }));
  },

  patchTableCell: (row, col, patch) => {
    const state = get();
    const target = containerElements(state).find(
      (el) => state.selection.includes(el.id) && el.type === 'table',
    );
    if (!target || target.type !== 'table') return;
    if (!target.rows[row]?.[col]) return;
    // 富文本 run 会被新的纯文本/整格样式覆盖：不清掉的话面板里改字号/加粗看起来"没反应"
    const staleRuns =
      patch.runs === undefined &&
      (patch.text !== undefined ||
        patch.bold !== undefined ||
        patch.color !== undefined ||
        patch.size !== undefined);
    const rows = target.rows.map((cells, rowIndex) =>
      rowIndex === row
        ? cells.map((cell, colIndex) =>
            colIndex === col
              ? { ...cell, ...patch, ...(staleRuns ? { runs: undefined } : {}) }
              : cell,
          )
        : cells,
    );
    const patches = new Map<string, Partial<SlideElement>>();
    patches.set(target.id, { rows });
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => patchElements(current, patches)),
    }));
  },

  setTableStyle: (styleId) => {
    const state = get();
    const target = containerElements(state).find(
      (element) => state.selection.includes(element.id) && element.type === 'table',
    );
    if (!target || target.type !== 'table') return;
    const next = applyTableStyle(target, styleId);
    const patches = new Map<string, Partial<SlideElement>>([
      [
        target.id,
        {
          style: next.style,
          // 换了画布调色板就不再"继承源文件表样式"：否则导出仍按 GUID 写，面板里选的颜色看起来没生效
          styleId: undefined,
          headerRow: next.headerRow,
          bandRow: next.bandRow,
          borderColor: next.borderColor,
          rows: next.rows,
        },
      ],
    ]);
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => patchElements(current, patches)),
    }));
  },

  toggleCellBorder: (side) => {
    const state = get();
    const active = state.activeCell;
    if (!active) return;
    const target = containerElements(state).find(
      (element) => state.selection.includes(element.id) && element.type === 'table',
    );
    if (!target || target.type !== 'table') return;
    const cell = target.rows[active.row]?.[active.col];
    if (!cell) return;
    const borders: TableCellBorders = { ...cell.borders };
    // 三态简化为两态：显式 null（不画）↔ 缺省（沿用表格边框色）
    if (borders[side] === null) delete borders[side];
    else borders[side] = null;
    // patchTableCell 自己会 commit，这里再 commit 会变成两步撤销
    get().patchTableCell(active.row, active.col, { borders });
  },

  promoteSelectedToMaster: () => {
    const state = get();
    const master = state.doc.masters[0];
    if (!master || state.selection.length === 0) return;
    const source = containerElements(state);
    const picked = source.filter((el) => state.selection.includes(el.id));
    if (picked.length === 0) return;
    // Already in master view: nothing to promote (avoids pushing master elements back into the master)
    if (state.viewMode === 'master') return;
    get().commit();
    set((s) => {
      const withoutPicked = source.filter((el) => !s.selection.includes(el.id));
      const doc = writeContainerElements(s, withoutPicked);
      return {
        doc: {
          ...doc,
          // Master element coordinates are page coordinates already, no conversion needed
          masters: doc.masters.map((item, index) =>
            index === 0 ? { ...item, elements: [...item.elements, ...picked] } : item,
          ),
          version: doc.version + 1,
        },
        selection: [],
      };
    });
  },

  clearMasterElements: () => {
    const master = get().doc.masters[0];
    if (!master || master.elements.length === 0) return;
    get().commit();
    set((s) => ({
      doc: {
        ...s.doc,
        masters: s.doc.masters.map((item, index) =>
          index === 0 ? { ...item, elements: [] } : item,
        ),
        version: s.doc.version + 1,
      },
    }));
  },

  setMasterBackground: (color) => {
    const master = get().doc.masters[0];
    if (!master) return;
    get().commit();
    set((s) => ({
      doc: {
        ...s.doc,
        masters: s.doc.masters.map((item, index) =>
          index === 0 ? { ...item, background: color } : item,
        ),
        version: s.doc.version + 1,
      },
    }));
  },

  replaceSlides: (slides) => {
    if (slides.length === 0) return;
    get().commit();
    set((s) => ({
      doc: { ...s.doc, slides, version: s.doc.version + 1 },
      slideIndex: 0,
      selection: [],
      activeCell: null,
    }));
  },

  mergeCellRight: () => {
    const state = get();
    const target = containerElements(state).find(
      (el) => state.selection.includes(el.id) && el.type === 'table',
    );
    const cell = state.activeCell;
    if (!target || target.type !== 'table' || !cell) return;
    const row = target.rows[cell.row];
    const current = row?.[cell.col];
    const next = row?.[cell.col + 1];
    // Only swallow right-hand neighbors that are not covered yet
    if (!current || !next || next.covered) return;
    const consume = Math.max(1, next.colSpan ?? 1);
    const rows = target.rows.map((cells, rowIndex) =>
      rowIndex !== cell.row
        ? cells
        : cells.map((item, colIndex) => {
            if (colIndex === cell.col) {
              return { ...item, colSpan: (item.colSpan ?? 1) + consume };
            }
            if (colIndex > cell.col && colIndex <= cell.col + consume) {
              return {
                ...item,
                covered: true,
                coveredBy: 'h' as const,
                colSpan: undefined,
                text: '',
              };
            }
            return item;
          }),
    );
    const patches = new Map<string, Partial<SlideElement>>();
    patches.set(target.id, { rows });
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => patchElements(current, patches)),
    }));
  },

  mergeCellDown: () => {
    const state = get();
    const target = containerElements(state).find(
      (el) => state.selection.includes(el.id) && el.type === 'table',
    );
    const cell = state.activeCell;
    if (!target || target.type !== 'table' || !cell) return;
    const anchor = target.rows[cell.row]?.[cell.col];
    const below = target.rows[cell.row + 1]?.[cell.col];
    if (!anchor || !below || below.covered) return;
    // The block keeps the columns the anchor already covers; all of them must be free below
    const width = anchor.colSpan ?? 1;
    const rowBelow = target.rows[cell.row + 1] ?? [];
    const blocked = rowBelow
      .slice(cell.col, cell.col + width)
      .some((item) => !item || item.covered);
    if (blocked) return;

    const rows = target.rows.map((cells, rowIndex) => {
      if (rowIndex === cell.row) {
        return cells.map((item, colIndex) =>
          colIndex === cell.col ? { ...item, rowSpan: (item.rowSpan ?? 1) + 1 } : item,
        );
      }
      if (rowIndex === cell.row + 1) {
        return cells.map((item, colIndex) =>
          colIndex >= cell.col && colIndex < cell.col + width
            ? {
                ...item,
                covered: true,
                coveredBy: 'v' as const,
                rowSpan: undefined,
                colSpan: undefined,
                text: '',
              }
            : item,
        );
      }
      return cells;
    });
    const patches = new Map<string, Partial<SlideElement>>();
    patches.set(target.id, { rows });
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => patchElements(current, patches)),
    }));
  },

  splitCell: () => {
    const state = get();
    const target = containerElements(state).find(
      (el) => state.selection.includes(el.id) && el.type === 'table',
    );
    const cell = state.activeCell;
    if (!target || target.type !== 'table' || !cell) return;
    const anchor = target.rows[cell.row]?.[cell.col];
    const colSpan = anchor?.colSpan ?? 1;
    const rowSpan = anchor?.rowSpan ?? 1;
    // Horizontal and vertical merges split the same way: clear the anchor, release its covered block
    if (!anchor || (colSpan <= 1 && rowSpan <= 1)) return;
    const rows = target.rows.map((cells, rowIndex) => {
      if (rowIndex < cell.row || rowIndex >= cell.row + rowSpan) return cells;
      return cells.map((item, colIndex) => {
        if (colIndex < cell.col || colIndex >= cell.col + colSpan) return item;
        if (rowIndex === cell.row && colIndex === cell.col) {
          return { ...item, colSpan: undefined, rowSpan: undefined };
        }
        return item.covered ? { ...item, covered: undefined, coveredBy: undefined } : item;
      });
    });
    const patches = new Map<string, Partial<SlideElement>>();
    patches.set(target.id, { rows });
    get().commit();
    set((s) => ({
      doc: writeContainerElements(s, (current) => patchElements(current, patches)),
    }));
  },

  applyTemplate: (templateId) => {
    const template = findTemplate(templateId);
    if (!template) return;
    const { theme, masters, layouts } = instantiateTemplate(template);
    const defaultLayoutId = layouts[0]?.id;
    get().commit();
    set((s) => ({
      doc: {
        ...s.doc,
        theme,
        masters,
        layouts,
        // The old layoutId is gone after a template change; point every slide at the new template's first layout to avoid dangling refs
        slides: s.doc.slides.map((slide) => ({ ...slide, layoutId: defaultLayoutId })),
        version: s.doc.version + 1,
      },
      selection: [],
    }));
  },

  applyThemeColor: (key, color) => {
    get().commit();
    set((s) => ({
      doc: {
        ...s.doc,
        theme: { ...s.doc.theme, colors: { ...s.doc.theme.colors, [key]: color } },
        version: s.doc.version + 1,
      },
    }));
  },

  setThemeFont: (scope, font) => {
    const fonts = { latin: font, ea: font, cs: font };
    get().commit();
    set((s) => ({
      doc: {
        ...s.doc,
        theme: {
          ...s.doc.theme,
          [scope === 'major' ? 'majorFont' : 'minorFont']: fonts,
        },
        version: s.doc.version + 1,
      },
    }));
  },
}));

/** Current active slide (falls back to the last slide when out of range) */
export function activeSlide(state: SlideState): Slide | undefined {
  return state.doc.slides[state.slideIndex];
}

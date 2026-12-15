import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ProgressBar } from '@/core/components/ProgressBar';
import { HintTip } from '@/core/components/DocumentHeader';
import { Icon } from '@/core/components/Icon';
import { EditorStatusBar } from '@/core/components/EditorStatusBar';
import {
  EDITOR_STRIP_TITLE_INPUT_CLASS,
  STRIP_ICON_BUTTON_CLASS,
  editorMenuItem,
  estimateJsonBytes,
  formatBytes,
  type EditorMenu,
} from '@/core/components/editorChrome';
import { useViewportFill } from '@/core/hooks/useViewportFill';
import { i18n } from '@/core/i18n';
import { translateToolError } from '@/core/i18n/helpers';
import {
  createFidelityReport,
  isFidelityMuted,
  muteFidelity,
  type FidelityIssue,
  type FidelityReport,
} from '@/core/fidelity';
import { FidelityDialog } from '@/core/components/FidelityDialog';
import { downloadBytes, downloadDataUrl } from '@/core/pdf/download';
import { buildExportFilename } from './core';
import { clearDraft, readDraft, writeDraft } from './draft';
import { countElementActions } from './model/action';
import { detectMissingFonts } from './model/fonts';
import { runStyleOf, runStylePatch } from './model/format';
import { disposeRaster, renderSlideToDataUrl } from './io/raster';
import { exportSlidesToVectorPdf } from './io/pdfVector';
import { exportPrintPdf, printSlides, type PrintOptions } from './io/print';
import { buildDeck, parseOutline } from './io/outline';
import { openProject, saveProject } from './io/project';
import { attachKeyboard } from './interaction/keyboard';
import { disposeThumbnails } from './render/thumbnail';
import { createMediaFromFile, revokeAllMediaUrls } from './model/media';
import { createDoc, createImageElement } from './model/factory';
import { checkImportFile, importPptxFile } from './pptx/import';
import { exportPptxWithDiagnostics } from './pptx/export';
import { analyzeExport, toFidelityIssues } from './pptx/capabilities';
import { registerSlideStrings } from './strings';
import { registerInsertPanelStrings } from '../../core/components/insert/insertStrings';
import { containerElements, useSlideStore } from './store';
import { countUnresolved } from '../../core/comments/model';
import { FindReplaceBar } from './ui/FindReplaceBar';
import { CommentPanel } from './ui/CommentPanel';
import { LayerPanel } from './ui/LayerPanel';
import { AnimationPanel } from './ui/AnimationPanel';
import { MasterView } from './ui/MasterView';
import { PresentOverlay } from './ui/PresentOverlay';
import { PrintDialog } from './ui/PrintDialog';
import { PropertyPanel } from './ui/PropertyPanel';
import { SlideCanvas } from './ui/SlideCanvas';
import { SlideToolbar } from './ui/SlideToolbar';
import { TemplateGallery } from './ui/TemplateGallery';
import { ThemePanel } from './ui/ThemePanel';
import { ThumbnailRail } from './ui/ThumbnailRail';
import { ZoomControl } from './ui/ZoomControl';
import './slide.css';

// Tool copy is registered lazily with this chunk, keeping it out of the first-screen language bundle
registerSlideStrings(i18n);
registerInsertPanelStrings(i18n, 'slide');

type BusyKind = 'import' | 'export' | null;
type Failure = { error: string; params?: Record<string, string | number> };
/**
 * Draft status shown in the header.
 * `partial` is the important one: media bytes did not fit (quota / size), so images will be blank
 * after a refresh. The old implementation dropped them silently.
 */
type DraftUiState = 'saving' | 'saved' | 'partial' | 'failed';

const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const DRAFT_DEBOUNCE_MS = 1200;

/**
 * Slide editor: Konva canvas + browser-local pptx import/export.
 * All Konva / DOM side effects stay inside lazily loaded modules, so prerender SSR never triggers them.
 */
export default function SlideTool() {
  const { t } = useTranslation();
  const doc = useSlideStore((s) => s.doc);
  const unresolvedComments = countUnresolved(doc.comments ?? []);
  const slideIndex = useSlideStore((s) => s.slideIndex);
  const selection = useSlideStore((s) => s.selection);
  const report = useSlideStore((s) => s.report);
  const viewMode = useSlideStore((s) => s.viewMode);
  const setViewMode = useSlideStore((s) => s.setViewMode);
  const loadDoc = useSlideStore((s) => s.loadDoc);
  const selectSlide = useSlideStore((s) => s.selectSlide);
  const undo = useSlideStore((s) => s.undo);
  const redo = useSlideStore((s) => s.redo);
  const removeSelected = useSlideStore((s) => s.removeSelected);
  const duplicateSelected = useSlideStore((s) => s.duplicateSelected);
  const select = useSlideStore((s) => s.select);
  const setDocName = useSlideStore((s) => s.setDocName);
  const copySelected = useSlideStore((s) => s.copySelected);
  const cutSelected = useSlideStore((s) => s.cutSelected);
  const copySelectionToSystem = useSlideStore((s) => s.copySelectionToSystem);
  const pasteSmart = useSlideStore((s) => s.pasteSmart);
  const groupSelected = useSlideStore((s) => s.groupSelected);
  const ungroupSelected = useSlideStore((s) => s.ungroupSelected);
  // Menu-only actions/state (the toolbar owns its own copies of most of these)
  const addElement = useSlideStore((s) => s.addElement);
  const addSlide = useSlideStore((s) => s.addSlide);
  const duplicateSlide = useSlideStore((s) => s.duplicateSlide);
  const removeSlide = useSlideStore((s) => s.removeSlide);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  const [busy, setBusy] = useState<BusyKind>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [runtimeError, setRuntimeError] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const [draftState, setDraftState] = useState<DraftUiState>('saving');
  const [rightTab, setRightTab] = useState<
    'element' | 'layers' | 'theme' | 'template' | 'comments' | 'animation'
  >('element');
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [fidelity, setFidelity] = useState<FidelityReport | null>(null);
  const [outlineText, setOutlineText] = useState('');
  const [findOpen, setFindOpen] = useState(false);
  const saveTimer = useRef<number | null>(null);
  /** Sequence guard: a slow draft write must not overwrite the state of a newer one */
  const draftWriteSeq = useRef(0);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const projectInputRef = useRef<HTMLInputElement | null>(null);
  /** Workspace height (thumbnail rail + canvas + right panel) = the space left below the first screen */
  const workRowRef = useRef<HTMLDivElement | null>(null);
  const workHeight = useViewportFill(workRowRef, { min: 360, signature: viewMode });

  const fail = useCallback((error: string, params?: Record<string, string | number>) => {
    setFailure({ error, params });
  }, []);

  const handleImport = useCallback(
    async (file: File) => {
      setFailure(null);
      const check = checkImportFile(file);
      if (!check.ok) {
        setFailure(check as Failure);
        return;
      }
      setBusy('import');
      const result = await importPptxFile(file);
      setBusy(null);
      if (!result.ok) {
        setFailure(result as Failure);
        return;
      }
      loadDoc(result.value.doc, result.value.report);
      const { placeholders, skipped, unsupportedMotion } = result.value.report;
      const issues: FidelityIssue[] = [];
      if (placeholders > 0 || skipped.length > 0) {
        issues.push({
          code: 'slide.placeholders',
          severity: 'loss',
          count: placeholders > 0 ? placeholders : skipped.length,
          messageKey: 'tools.slide.downgraded',
          ...(skipped.length > 0 ? { detail: skipped.slice(0, 5).join(', ') } : {}),
        });
      }
      // P2-5.5 / M2-5: 还原 6 种切换与 4 种入场；其余效果的标识进报告，不静默丢弃
      const motionLoss = unsupportedMotion ?? [];
      if (motionLoss.length > 0) {
        issues.push({
          code: 'slide.motion',
          severity: 'warning',
          count: motionLoss.length,
          messageKey: 'tools.slide.motionLoss',
          detail: motionLoss.slice(0, 5).join(', '),
        });
      }
      // M0-4: a missing family silently reflows text on this machine, so say which ones
      const missingFonts = detectMissingFonts(result.value.doc);
      if (missingFonts.length > 0) {
        issues.push({
          code: 'slide.fonts',
          severity: 'warning',
          count: missingFonts.length,
          messageKey: 'tools.slide.fontMissing',
          detail: missingFonts.slice(0, 5).join(', '),
        });
      }
      setFidelity(isFidelityMuted() ? null : createFidelityReport('slide', 'import', issues));
    },
    [loadDoc],
  );

  const handleExport = useCallback(async () => {
    setFailure(null);
    setBusy('export');
    const result = await exportPptxWithDiagnostics(useSlideStore.getState().doc);
    setBusy(null);
    if (!result.ok) {
      setFailure(result as Failure);
      return;
    }
    downloadBytes(
      result.value.bytes,
      buildExportFilename(useSlideStore.getState().doc.name || 'presentation', 'pptx'),
      PPTX_MIME,
    );
    // Comments now round-trip through `p:cmLst` (M0-6), so they no longer need a loss notice
    const current = useSlideStore.getState().doc;
    const exportIssues: FidelityIssue[] = [];
    // 能力矩阵给出的损失清单：所选通道（pptxgen / 手写）无法按画布原样导出的东西都在这里，
    // 不再只覆盖"动画/节把文档推去手写通道"这一种情况（渐变、图片裁剪、组合打平等以前是静默的）
    // M2-3：补漆失败的元素保留了 pptxgenjs 原样（渐变被压成纯色 / 效果丢失），必须一并报出来
    exportIssues.push(
      ...toFidelityIssues(
        analyzeExport(current, {
          // 报告里的通道必须就是真正写出这些字节的通道（pptxgen 失败会自动降级到 legacy）
          channel: result.value.channel,
          paintPatchFailures: result.value.diagnostics.paintPatchFailures.length,
          chartFallbacks: result.value.diagnostics.chartFallbacks.length,
        }),
      ),
    );
    // M2-6：跳转页 / 导航已经写成真正的 `ppaction` 链接；只有"播放媒体"缺少 p:timing 支撑，
    // 导出后点了不会有反应，必须明说而不是给个死动作
    const mediaActions = current.slides.reduce(
      (sum, slide) => sum + countElementActions(slide.elements, 'playMedia'),
      0,
    );
    if (mediaActions > 0) {
      exportIssues.push({
        code: 'slide.playMediaAction',
        severity: 'warning',
        count: mediaActions,
        messageKey: 'tools.slide.playMediaActionLoss',
      });
    }
    setFidelity(
      exportIssues.length === 0 || isFidelityMuted()
        ? null
        : createFidelityReport('slide', 'export', exportIssues),
    );
  }, []);

  /**
   * Export PDF: text and solid shapes stay vector (searchable); a slide we cannot express
   * faithfully falls back to its bitmap, and the report says how many pages did.
   */
  const handleExportPdf = useCallback(async () => {
    setFailure(null);
    setBusy('export');
    const state = useSlideStore.getState();
    const result = await exportSlidesToVectorPdf(state.doc);
    setBusy(null);
    if (!result.ok) {
      setFailure(result as Failure);
      return;
    }
    downloadBytes(
      result.value.bytes,
      buildExportFilename(state.doc.name || 'presentation', 'pdf'),
      'application/pdf',
    );
    if (result.value.rasterPages > 0) {
      setFidelity(
        isFidelityMuted()
          ? null
          : createFidelityReport('slide', 'export', [
              {
                code: 'slide.pdfRasterPages',
                severity: 'info',
                count: result.value.rasterPages,
                messageKey: 'tools.slide.pdfRasterPages',
              },
            ]),
      );
    }
  }, []);

  /** Print using the chosen sheet layout; popup-blocked browsers fall back to the PDF path */
  const handlePrint = useCallback(async (options: PrintOptions) => {
    setFailure(null);
    setBusy('export');
    const state = useSlideStore.getState();
    const result = await printSlides(state.doc, options);
    if (result.ok) {
      setBusy(null);
      setPrintOpen(false);
      return;
    }
    if (result.error === 'PRINT_BLOCKED' || result.error === 'PRINT_UNSUPPORTED') {
      const pdf = await exportPrintPdf(state.doc, options);
      setBusy(null);
      if (!pdf.ok) {
        setFailure(pdf as Failure);
        return;
      }
      downloadBytes(
        pdf.value,
        buildExportFilename(state.doc.name || 'presentation', 'pdf'),
        'application/pdf',
      );
      setPrintOpen(false);
      return;
    }
    setBusy(null);
    setFailure(result as Failure);
  }, []);

  /** Export the print layout as PDF (paper / orientation / slides per sheet) */
  const handlePrintPdf = useCallback(async (options: PrintOptions) => {
    setFailure(null);
    setBusy('export');
    const state = useSlideStore.getState();
    const result = await exportPrintPdf(state.doc, options);
    setBusy(null);
    if (!result.ok) {
      setFailure(result as Failure);
      return;
    }
    downloadBytes(
      result.value,
      buildExportFilename(state.doc.name || 'presentation', 'pdf'),
      'application/pdf',
    );
    setPrintOpen(false);
  }, []);

  /** Export the current slide as PNG (2× resolution or more) */
  const handleExportPng = useCallback(() => {
    setFailure(null);
    const state = useSlideStore.getState();
    const slide = state.doc.slides[state.slideIndex];
    if (!slide) return;
    const dataUrl = renderSlideToDataUrl(state.doc, slide);
    if (!dataUrl) {
      setFailure({ error: 'RENDER_FAILED' });
      return;
    }
    downloadDataUrl(
      dataUrl,
      buildExportFilename(`${state.doc.name || 'presentation'}-${state.slideIndex + 1}`, 'png'),
    );
  }, []);

  /** Open a .sld project file: lossless restore (raw image bytes included) */
  const handleOpenProject = useCallback(
    async (file: File) => {
      setFailure(null);
      setBusy('import');
      const result = await openProject(file);
      setBusy(null);
      if (!result.ok) {
        setFailure(result as Failure);
        return;
      }
      loadDoc(result.value, null);
    },
    [loadDoc],
  );

  /** Save as a .sld project file (image bytes packed in, bypassing OOXML fidelity loss) */
  const handleSaveProject = useCallback(async () => {
    setFailure(null);
    setBusy('export');
    const state = useSlideStore.getState();
    const result = await saveProject(state.doc);
    setBusy(null);
    if (!result.ok) {
      setFailure(result as Failure);
      return;
    }
    downloadBytes(
      result.value,
      buildExportFilename(state.doc.name || 'presentation', 'sld'),
      'application/zip',
    );
  }, []);

  /** Outline → slides: parse, then replace the current slide set wholesale */
  const handleOutlineGenerate = useCallback(() => {
    const state = useSlideStore.getState();
    const slides = buildDeck(state.doc, parseOutline(outlineText), state.doc.layouts[0]?.id);
    if (slides.length === 0) {
      setFailure({ error: 'EMPTY' });
      return;
    }
    setFailure(null);
    state.replaceSlides(slides);
    setOutlineOpen(false);
    setOutlineText('');
  }, [outlineText]);

  const handleNew = useCallback(() => {
    if (
      useSlideStore.getState().doc.slides.length > 0 &&
      !window.confirm(t('common.discardConfirm'))
    ) {
      return;
    }
    loadDoc(createDoc(''), null);
    void clearDraft();
    setDraftState('saving');
  }, [loadDoc, t]);

  const handleClear = useCallback(() => {
    loadDoc(createDoc(''), null);
    void clearDraft();
    setDraftState('saving');
  }, [loadDoc]);

  /** Copy keeps the in-memory clipboard authoritative and additionally publishes to the system one */
  const copyToClipboard = useCallback(() => {
    copySelected();
    void copySelectionToSystem();
  }, [copySelected, copySelectionToSystem]);

  /** Cut has to read the selection before it is removed, so the system write starts first */
  const cutToClipboard = useCallback(() => {
    void copySelectionToSystem();
    cutSelected();
  }, [copySelectionToSystem, cutSelected]);

  /** Paste prefers the system clipboard and falls back to the in-memory one */
  const pasteFromClipboard = useCallback(() => {
    void pasteSmart();
  }, [pasteSmart]);

  // Restore the local draft on first mount
  useEffect(() => {
    let cancelled = false;
    void readDraft().then((draft) => {
      if (cancelled || !draft || draft.doc.slides.length === 0) return;
      loadDoc(draft.doc, null);
      // Say it out loud when the images were not kept: blank pictures must not look like a bug
      setDraftState(draft.mediaDropped ? 'partial' : 'saved');
    });
    return () => {
      cancelled = true;
      revokeAllMediaUrls();
      disposeThumbnails();
      disposeRaster();
    };
  }, [loadDoc]);

  // Debounced draft write after document changes
  useEffect(() => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    const seq = ++draftWriteSeq.current;
    setDraftState('saving');
    saveTimer.current = window.setTimeout(() => {
      void writeDraft(useSlideStore.getState().doc).then((outcome) => {
        // A slow write must not overwrite the state reported by a newer one
        if (seq !== draftWriteSeq.current) return;
        if (!outcome.ok) {
          setDraftState('failed');
          return;
        }
        setDraftState(outcome.mediaDropped ? 'partial' : 'saved');
      });
    }, DRAFT_DEBOUNCE_MS);
    return () => {
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    };
  }, [doc]);

  useEffect(
    () =>
      attachKeyboard({
        onDelete: () => {
          const state = useSlideStore.getState();
          // Node editing owns Delete: it removes the focused anchor, not the whole shape
          if (state.pathEditId && state.activePathNode !== null) {
            state.removePathNode(state.pathEditId, state.activePathNode);
            return;
          }
          removeSelected();
        },
        onUndo: () => undo(),
        onRedo: () => redo(),
        onDuplicate: () => duplicateSelected(),
        onNudge: (dx, dy) => moveBy(dx, dy),
        onSelectAll: () => select(containerElements(useSlideStore.getState()).map((el) => el.id)),
        onEscape: () => {
          const state = useSlideStore.getState();
          if (state.pathEditId) {
            state.setPathEdit(null);
            return;
          }
          // Esc leaves the deepest entered group one level at a time
          if (state.groupPath.length > 0) {
            state.exitGroup();
            return;
          }
          if (state.penMode) {
            state.cancelPen();
            return;
          }
          select([]);
        },
        onCopy: copyToClipboard,
        onCut: cutToClipboard,
        onPaste: pasteFromClipboard,
        onGroup: () => groupSelected(),
        onUngroup: () => ungroupSelected(),
        onPrevSlide: () => selectSlide(useSlideStore.getState().slideIndex - 1),
        onNextSlide: () => selectSlide(useSlideStore.getState().slideIndex + 1),
        onPresent: () => setPresenting(true),
        onFind: () => setFindOpen(true),
        onCopyFormat: () => useSlideStore.getState().copyFormat(),
        onPasteFormat: () => useSlideStore.getState().applyFormat(),
        onToggleMaster: () =>
          setViewMode(useSlideStore.getState().viewMode === 'master' ? 'normal' : 'master'),
        onSave: () => {
          void handleSaveProject();
        },
        onBringForward: () => useSlideStore.getState().bringForward(),
        onSendBackward: () => useSlideStore.getState().sendBackward(),
        onBringToFront: () => useSlideStore.getState().bringToFront(),
        onSendToBack: () => useSlideStore.getState().sendToBack(),
        onCycleSelection: (backward) => {
          const state = useSlideStore.getState();
          const ids = containerElements(state).map((el) => el.id);
          if (ids.length === 0) return;
          const current = state.selection[state.selection.length - 1];
          const index = current ? ids.indexOf(current) : -1;
          const next = backward
            ? index <= 0
              ? ids.length - 1
              : index - 1
            : (index + 1) % ids.length;
          state.select([ids[next]]);
        },
        onEnterEdit: () => {
          const state = useSlideStore.getState();
          const id = state.selection[state.selection.length - 1];
          if (id) state.setPendingTextEdit(id);
        },
        onToggleBold: () =>
          useSlideStore
            .getState()
            .patchSelectedWith((el) => runStylePatch(el, { bold: !runStyleOf(el)?.bold })),
        onToggleItalic: () =>
          useSlideStore
            .getState()
            .patchSelectedWith((el) => runStylePatch(el, { italic: !runStyleOf(el)?.italic })),
        onToggleUnderline: () =>
          useSlideStore
            .getState()
            .patchSelectedWith((el) =>
              runStylePatch(el, { underline: !runStyleOf(el)?.underline }),
            ),
      }),
    [
      copyToClipboard,
      cutToClipboard,
      duplicateSelected,
      groupSelected,
      handleSaveProject,
      pasteFromClipboard,
      redo,
      removeSelected,
      select,
      selectSlide,
      setViewMode,
      undo,
      ungroupSelected,
    ],
  );

  /** Menu image insert: same decode + media registration path as the toolbar picker */
  const handleInsertImage = useCallback(
    async (file: File) => {
      const result = await createMediaFromFile(file);
      if (!result.ok) {
        fail(result.error);
        return;
      }
      const asset = result.value;
      useSlideStore.setState((state) => ({
        doc: {
          ...state.doc,
          media: { ...state.doc.media, [asset.id]: asset },
          version: state.doc.version + 1,
        },
      }));
      addElement(createImageElement(useSlideStore.getState().doc, asset));
    },
    [addElement, fail],
  );

  const hasSelection = selection.length > 0;
  const hasElements = (doc.slides[slideIndex]?.elements.length ?? 0) > 0;

  /**
   * 只放"工具库里没有"的命令：导入 / 导出 / 打印 / 打开工程 / 从大纲生成，以及 ribbon 没有放入口
   * 的编辑与幻灯片操作。其余（格式、插入、排列、视图、放映）都在八个标签页上，菜单里再列一遍只会
   * 出现两条路径、两处要同步。
   */
  const menu: EditorMenu = {
    id: 'more',
    label: t('common.more'),
    entries: [
      editorMenuItem('file-import-pptx', t('tools.slide.importPptx'), () =>
        importInputRef.current?.click(),
      ),
      editorMenuItem('file-import-project', t('tools.slide.openProject'), () =>
        projectInputRef.current?.click(),
      ),
      editorMenuItem('file-import-outline', t('tools.slide.outlineImport'), () =>
        setOutlineOpen(true),
      ),
      { type: 'separator' },
      editorMenuItem('file-export-pptx', t('tools.slide.exportPptx'), () => void handleExport()),
      editorMenuItem('file-export-pdf', t('tools.slide.exportPdf'), () => void handleExportPdf()),
      editorMenuItem('file-print', t('tools.slide.print'), () => setPrintOpen(true), {
        disabled: doc.slides.length === 0,
      }),
      editorMenuItem('file-export-image', t('tools.slide.exportImage'), () => handleExportPng()),
      editorMenuItem(
        'file-export-project',
        t('tools.slide.saveProject'),
        () => void handleSaveProject(),
      ),
      { type: 'separator' },
      editorMenuItem('edit-cut', t('tools.slide.cut'), cutToClipboard, {
        shortcut: '⌘X',
        disabled: !hasSelection,
      }),
      editorMenuItem('edit-copy', t('tools.slide.copy'), copyToClipboard, {
        shortcut: '⌘C',
        disabled: !hasSelection,
      }),
      editorMenuItem('edit-paste', t('tools.slide.paste'), pasteFromClipboard, { shortcut: '⌘V' }),
      editorMenuItem('edit-duplicate', t('tools.slide.duplicateElement'), duplicateSelected, {
        shortcut: '⌘D',
        disabled: !hasSelection,
      }),
      editorMenuItem('edit-delete', t('tools.slide.deleteElement'), removeSelected, {
        shortcut: 'Del',
        danger: true,
        disabled: !hasSelection,
      }),
      { type: 'separator' },
      editorMenuItem(
        'edit-select-all',
        t('tools.slide.selectAll'),
        () => select(containerElements(useSlideStore.getState()).map((el) => el.id)),
        { shortcut: '⌘A', disabled: !hasElements },
      ),
      editorMenuItem('edit-find', t('tools.slide.findReplace'), () => setFindOpen(true), {
        shortcut: '⌘F',
      }),
      { type: 'separator' },
      editorMenuItem('slide-add', t('tools.slide.addSlide'), addSlide),
      editorMenuItem('slide-duplicate', t('tools.slide.duplicate'), () =>
        duplicateSlide(useSlideStore.getState().slideIndex),
      ),
      editorMenuItem(
        'slide-delete',
        t('tools.slide.deleteSlide'),
        () => removeSlide(useSlideStore.getState().slideIndex),
        { danger: true, disabled: doc.slides.length <= 1 },
      ),
    ],
  };

  const statusText =
    draftState === 'saved'
      ? t('tools.slide.saved')
      : draftState === 'partial'
        ? t('tools.slide.draftPartial')
        : draftState === 'failed'
          ? t('tools.slide.draftFailed')
          : t('tools.slide.saving');
  const draftTone =
    draftState === 'saved'
      ? 'text-green-600 dark:text-green-400'
      : draftState === 'partial'
        ? 'text-amber-600 dark:text-amber-400'
        : draftState === 'failed'
          ? 'text-red-600 dark:text-red-400'
          : 'text-gray-400 dark:text-gray-500';
  const draftIcon = draftState === 'saved' ? 'check' : draftState === 'saving' ? 'clock' : 'info';
  const memory = useMemo(() => formatBytes(estimateJsonBytes(doc)), [doc]);

  return (
    <div className="flex flex-col gap-3" data-tool-root>
      <SlideToolbar
        menu={menu}
        headerRight={
          <>
            <span
              role="status"
              title={statusText}
              aria-label={statusText}
              className={`inline-flex h-6 w-6 items-center justify-center rounded-md ${draftTone}`}
            >
              <Icon name={draftIcon} className="h-3.5 w-3.5" />
            </span>
            <button
              type="button"
              onClick={handleClear}
              disabled={doc.slides.length === 0 && !doc.name.trim()}
              aria-label={t('common.clear')}
              title={t('common.clear')}
              className={`${STRIP_ICON_BUTTON_CLASS} disabled:cursor-not-allowed disabled:opacity-40`}
            >
              <Icon name="trash" className="h-3.5 w-3.5" />
            </button>
            <HintTip text={t('tools.slide.unsupportedTip')} />
            <input
              type="text"
              value={doc.name}
              aria-label={t('tools.slide.docTitle')}
              placeholder={t('tools.slide.titlePlaceholder')}
              onChange={(event) => setDocName(event.target.value)}
              className={EDITOR_STRIP_TITLE_INPUT_CLASS}
            />
            <button
              type="button"
              onClick={handleNew}
              aria-label={t('tools.slide.newDoc')}
              title={t('tools.slide.newDoc')}
              className={STRIP_ICON_BUTTON_CLASS}
            >
              <Icon name="slides" className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setPresenting(true)}
              data-testid="slide-present"
              aria-label={t('tools.slide.present')}
              title={t('tools.slide.present')}
              className={STRIP_ICON_BUTTON_CLASS}
            >
              <Icon name="present" className="h-3.5 w-3.5" />
            </button>
          </>
        }
        onFailure={(error) => fail(error)}
        onOpenRightPanel={(tab) => {
          // The ribbon's 设计 / 动画 / 审阅 / 放映 tabs reveal the matching side panel
          setViewMode('normal');
          setRightTab(tab);
        }}
        onPresent={() => setPresenting(true)}
      />

      {viewMode === 'master' ? (
        <MasterView onRuntimeFailure={() => setRuntimeError(true)} />
      ) : (
        <div
          ref={workRowRef}
          className="flex h-[max(360px,calc(100vh-28rem))] gap-3"
          style={workHeight ? { height: workHeight } : undefined}
        >
          <ThumbnailRail />

          <main className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-900">
            <SlideCanvas onRuntimeFailure={() => setRuntimeError(true)} />
          </main>

          <aside className="flex w-[248px] shrink-0 flex-col gap-2 overflow-y-auto rounded-xl border border-gray-200 bg-gray-50 p-2 dark:border-gray-700 dark:bg-gray-800/40">
            <div className="flex gap-1">
              {(['element', 'layers', 'theme', 'template', 'comments', 'animation'] as const).map(
                (tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setRightTab(tab)}
                    className={`h-7 flex-1 rounded-md text-[12px] transition-colors ${
                      rightTab === tab
                        ? 'bg-white text-blue-600 shadow-sm dark:bg-gray-900 dark:text-blue-300'
                        : 'text-gray-500 hover:bg-white/60 dark:text-gray-400 dark:hover:bg-gray-700'
                    }`}
                  >
                    {tab === 'element'
                      ? t('tools.slide.panelElement')
                      : tab === 'layers'
                        ? t('tools.slide.panelLayers')
                        : tab === 'theme'
                          ? t('tools.slide.panelTheme')
                          : tab === 'template'
                            ? t('tools.slide.panelTemplate')
                            : tab === 'comments'
                              ? t('tools.slide.panelComments')
                              : t('tools.slide.panelAnimation')}
                  </button>
                ),
              )}
            </div>
            {rightTab === 'element' ? (
              <PropertyPanel />
            ) : rightTab === 'layers' ? (
              <LayerPanel />
            ) : rightTab === 'theme' ? (
              <ThemePanel />
            ) : rightTab === 'template' ? (
              <TemplateGallery />
            ) : rightTab === 'comments' ? (
              <CommentPanel />
            ) : (
              <AnimationPanel />
            )}
          </aside>
        </div>
      )}

      <EditorStatusBar
        left={
          <>
            <span>
              {t('tools.slide.slidesLabel')}: {doc.slides.length} · {slideIndex + 1}/
              {doc.slides.length}
            </span>
            <span>
              {selection.length > 0
                ? t('tools.slide.selected', { count: selection.length })
                : t('tools.slide.noSelection')}
            </span>
            {unresolvedComments > 0 ? (
              <span className="text-amber-600 dark:text-amber-400">
                {t('tools.slide.commentUnresolved', { count: unresolvedComments })}
              </span>
            ) : null}
            {report && report.placeholders > 0 ? (
              <span className="text-amber-600 dark:text-amber-400">
                {t('tools.slide.downgraded', { count: report.placeholders })}
              </span>
            ) : null}
          </>
        }
        right={
          <>
            <span>{t('common.memoryUsage', { size: memory })}</span>
            {/* 母版视图没有页面画布，缩放控件只对普通视图有意义 */}
            {viewMode === 'normal' ? <ZoomControl /> : null}
          </>
        }
      />

      {findOpen ? <FindReplaceBar onClose={() => setFindOpen(false)} /> : null}

      {busy !== null ? (
        <ProgressBar
          indeterminate
          label={busy === 'import' ? t('tools.slide.importing') : t('tools.slide.exporting')}
        />
      ) : null}

      {failure ? (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {translateToolError('tools.slide', {
            ok: false,
            error: failure.error,
            params: failure.params,
          })}
        </p>
      ) : null}

      {runtimeError ? (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {translateToolError('tools.slide', { ok: false, error: 'RUNTIME_FAILED' })}
        </p>
      ) : null}

      <input
        ref={importInputRef}
        type="file"
        accept=".pptx"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void handleImport(file);
        }}
      />

      <input
        ref={projectInputRef}
        type="file"
        accept=".sld"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void handleOpenProject(file);
        }}
      />

      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void handleInsertImage(file);
        }}
      />

      {outlineOpen ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4">
          <div className="flex w-full max-w-xl flex-col gap-3 rounded-xl border border-gray-200 bg-white p-4 shadow-xl dark:border-gray-700 dark:bg-gray-900">
            <h2 className="text-sm font-semibold text-gray-700 dark:text-gray-200">
              {t('tools.slide.outlineImport')}
            </h2>
            <p className="text-[12px] text-gray-500 dark:text-gray-400">
              {t('tools.slide.outlineHint')}
            </p>
            <textarea
              aria-label={t('tools.slide.outlineImport')}
              rows={12}
              value={outlineText}
              onChange={(event) => setOutlineText(event.target.value)}
              className="w-full resize-y rounded-md border border-gray-300 bg-white px-2 py-1.5 font-mono text-[12px] leading-relaxed text-gray-800 outline-none focus:border-blue-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setOutlineOpen(false)}
                className="h-8 rounded-md border border-gray-300 px-3 text-[12px] text-gray-600 transition-colors hover:bg-gray-100 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800"
              >
                {t('tools.slide.outlineCancel')}
              </button>
              <button
                type="button"
                onClick={handleOutlineGenerate}
                className="h-8 rounded-md bg-blue-600 px-3 text-[12px] font-medium text-white transition-colors hover:bg-blue-700"
              >
                {t('tools.slide.outlineGenerate')}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <FidelityDialog
        report={fidelity}
        muted={isFidelityMuted()}
        onClose={() => setFidelity(null)}
        onMute={muteFidelity}
      />

      {printOpen ? (
        <PrintDialog
          slideCount={doc.slides.length}
          visibleCount={doc.slides.filter((slide) => !slide.hidden).length}
          aspect={doc.width / doc.height}
          busy={busy === 'export'}
          onCancel={() => setPrintOpen(false)}
          onPrint={(options) => void handlePrint(options)}
          onExportPdf={(options) => void handlePrintPdf(options)}
        />
      ) : null}

      {presenting ? <PresentOverlay onClose={() => setPresenting(false)} /> : null}
    </div>
  );
}

/** Arrow-key nudge: move every selected element (through the store's container-aware action, so master view works too) */
function moveBy(dx: number, dy: number): void {
  const state = useSlideStore.getState();
  if (state.selection.length === 0) return;
  state.commit();
  state.moveSelected(dx, dy);
}

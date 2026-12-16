import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { Editor } from '@tiptap/react';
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
import { normalizeRichTextRuns, plainTextOfRuns, type RichTextRun } from '@/core/richText/runs';
import { startPointerDrag } from './pointerDrag';
import { shapeAdjustValues, shapeAdjustments } from '../../core/drawing/shapeDefs';
import { readZoom } from './imageLayer';
import {
  docShapeIsRichText,
  docShapeTextBaseStyle,
  docShapeTextRuns,
  findSelectedShape,
  keepShapeSelected,
  shapeSpec,
  type DocShapeAttrs,
} from './shapeNode';

/**
 * Shape interaction overlay (P3-1.2): selection frame, 8 resize handles, a rotation handle and the
 * yellow adjustment handles of the current preset.
 *
 * Same design as `ImageResizeOverlay`: a React overlay in content coordinates rather than a
 * NodeView, so rendering stays inside the node's HTML (drafts / print / PDF all agree) and the
 * overlay follows scrolling for free. Drags never enter the undo history; releasing commits a
 * single undoable step.
 */

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
type HandleDirection = (typeof HANDLES)[number];

const MIN_SIZE = 20;
const MAX_SIZE = 4000;

interface ShapeBox {
  pos: number;
  /** Overlay box in the scroll container's content coordinates */
  top: number;
  left: number;
  width: number;
  height: number;
  /** Unrotated layout size (what resize drags actually change) */
  layoutWidth: number;
  layoutHeight: number;
  rotation: number;
  /** Current view zoom: the overlay lives outside the zoom layer, so screen sizes need it */
  zoom: number;
  attrs: DocShapeAttrs;
}

interface ShapeOverlayProps {
  editor: Editor | null;
  viewportRef: RefObject<HTMLDivElement | null>;
}

function measure(editor: Editor, viewport: HTMLElement): ShapeBox | null {
  const found = findSelectedShape(editor.state);
  if (!found) return null;
  const dom = editor.view.nodeDOM(found.pos) as HTMLElement | null;
  if (!dom || dom.nodeType !== 1) return null;
  const rect = dom.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  const viewportRect = viewport.getBoundingClientRect();
  const zoom = readZoom(dom);
  const attrs = shapeSpec(found.node.attrs);
  // The overlay sits OUTSIDE the zoom layer, so its coordinates and sizes stay in screen pixels:
  // dividing by the zoom factor would draw the frame larger than the shape at any zoom below 100%.
  return {
    pos: found.pos,
    left: rect.left - viewportRect.left + viewport.scrollLeft,
    top: rect.top - viewportRect.top + viewport.scrollTop,
    width: rect.width,
    height: rect.height,
    layoutWidth: attrs.width,
    layoutHeight: attrs.height,
    rotation: attrs.rotation,
    zoom,
    attrs,
  };
}

/** CSS text-decoration string for a shape's base text style */
function textDecorationOf(attrs: DocShapeAttrs): string {
  return attrs.textUnderline && attrs.textStrike
    ? 'underline line-through'
    : attrs.textUnderline
      ? 'underline'
      : attrs.textStrike
        ? 'line-through'
        : 'none';
}

/** Resize delta → new box size per handle direction (free resize, not proportional) */
function nextSize(
  direction: HandleDirection,
  dx: number,
  dy: number,
  start: { width: number; height: number },
) {
  const horizontal = direction.includes('e') ? 1 : direction.includes('w') ? -1 : 0;
  const vertical = direction.includes('s') ? 1 : direction.includes('n') ? -1 : 0;
  return {
    width: start.width + horizontal * dx,
    height: start.height + vertical * dy,
  };
}

export function ShapeOverlay({ editor, viewportRef }: ShapeOverlayProps) {
  const { t } = useTranslation();
  const [box, setBox] = useState<ShapeBox | null>(null);
  /** Inline text editing: double-click the shape and type, like Word's shape text */
  const [editing, setEditing] = useState(false);
  const editableRef = useRef<HTMLDivElement | null>(null);
  const editingHostRef = useRef<HTMLDivElement | null>(null);
  const boxRef = useRef<ShapeBox | null>(box);
  boxRef.current = box;
  const finishEditingRef = useRef<(commit: boolean) => void>(() => undefined);
  /**
   * Rich runs carry their own `text-decoration`, so the editable root must not keep the base
   * underline/strike decoration (CSS propagates it to descendants and children cannot remove it).
   * Only when the editor is still showing raw text (no spans yet) does the root need the decoration.
   */
  const syncEditingDecoration = useCallback(() => {
    const div = editableRef.current;
    if (!div) return;
    const attrs = boxRef.current?.attrs;
    if (!attrs) return;
    div.style.textDecoration = div.querySelector('span') ? 'none' : textDecorationOf(attrs);
  }, []);

  const refresh = useCallback(() => {
    const viewport = viewportRef.current;
    if (!editor || !viewport) {
      setBox(null);
      return;
    }
    setBox(measure(editor, viewport));
  }, [editor, viewportRef]);

  useEffect(() => {
    if (!editor) return;
    refresh();
    editor.on('transaction', refresh);
    editor.on('selectionUpdate', refresh);
    window.addEventListener('resize', refresh);
    const viewport = viewportRef.current;
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refresh);
    if (observer && viewport) observer.observe(viewport);
    if (observer) observer.observe(editor.view.dom);
    return () => {
      editor.off('transaction', refresh);
      editor.off('selectionUpdate', refresh);
      window.removeEventListener('resize', refresh);
      observer?.disconnect();
    };
  }, [editor, refresh, viewportRef]);

  const pos = box?.pos ?? null;

  // Leaving the shape (or the editor) must not leave a dangling caret box
  useEffect(() => {
    if (!box) setEditing(false);
  }, [box]);

  // Double-click on the selected shape enters text editing, matching Word / PowerPoint
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const onDoubleClick = (event: MouseEvent) => {
      const found = findSelectedShape(editor.state);
      if (!found) return;
      const node = editor.view.nodeDOM(found.pos) as HTMLElement | null;
      if (!node || !node.contains(event.target as Node)) return;
      event.preventDefault();
      setEditing(true);
    };
    dom.addEventListener('dblclick', onDoubleClick);
    return () => dom.removeEventListener('dblclick', onDoubleClick);
  }, [editor]);

  // Hide the node's own text while the overlay holds the caret (otherwise it shows through)
  useEffect(() => {
    if (!editing || !editor || pos === null) return;
    const node = editor.view.nodeDOM(pos) as HTMLElement | null;
    node?.classList.add('rte-shape-editing');
    return () => node?.classList.remove('rte-shape-editing');
  }, [editing, editor, pos]);

  // Seed the editable with the current rich runs and put the caret at its end
  useEffect(() => {
    if (!editing) return;
    const div = editableRef.current;
    if (!div || !box) return;
    const base = docShapeTextBaseStyle(box.attrs);
    const runs = docShapeTextRuns(box.attrs);
    renderRunsToElement(div, runs, base, box.zoom);
    syncEditingDecoration();
    div.focus();
    const end = plainTextOfRuns(runs).length;
    setSelectionOffsets(div, end, end);
    const session = openInlineRichTextSession({
      root: div,
      getBase: () => docShapeTextBaseStyle((boxRef.current ?? box).attrs),
      getScale: () => (boxRef.current ?? box).zoom,
      onStateChange: syncEditingDecoration,
    });
    return () => session.dispose();
    // Only on entering edit mode: re-seeding on every render would fight the caret
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  // A ribbon control that took focus and was then abandoned (e.g. clicking elsewhere without
  // choosing a value) must still end the editing session
  useEffect(() => {
    if (!editing) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (editingHostRef.current?.contains(target)) return;
      if (isRibbonNode(target)) return;
      finishEditingRef.current(true);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [editing]);

  if (!editor || !box || pos === null) return null;

  const apply = (attrs: Partial<DocShapeAttrs>, history: boolean): void => {
    const node = editor.state.doc.nodeAt(pos);
    if (!node || node.type.name !== 'docShape') return;
    const tr = editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs });
    if (!history) tr.setMeta('addToHistory', false);
    keepShapeSelected(tr, pos);
    editor.view.dispatch(tr);
  };

  /**
   * Ends inline editing. One undoable step per editing session: typing inside the overlay does not
   * touch the document, only the commit does.
   */
  const finishEditing = (commit: boolean): void => {
    const div = editableRef.current;
    const base = docShapeTextBaseStyle(box.attrs);
    const currentRuns = docShapeTextRuns(box.attrs);
    const currentRich = Boolean(box.attrs.textRuns && box.attrs.textRuns.length > 0);
    let nextRuns: RichTextRun[] = currentRuns;
    let nextText = box.attrs.text;
    let nextRich = currentRich;
    if (commit && div) {
      nextRuns = normalizeRichTextRuns(parseRunsFromElement(div, base));
      nextText = plainTextOfRuns(nextRuns);
      nextRich = docShapeIsRichText(nextRuns, base);
    }
    const changed =
      commit &&
      div !== null &&
      (nextText !== box.attrs.text ||
        nextRich !== currentRich ||
        (currentRich && JSON.stringify(nextRuns) !== JSON.stringify(currentRuns)));
    setEditing(false);
    if (!changed) return;
    apply({ text: nextText, textRuns: nextRich ? nextRuns : null }, true);
  };
  finishEditingRef.current = finishEditing;

  const dragResize = (event: React.PointerEvent<HTMLElement>, direction: HandleDirection) => {
    const startX = event.clientX;
    const startY = event.clientY;
    const zoom = readZoom(editor.view.dom);
    const start = { width: box.layoutWidth, height: box.layoutHeight };
    let current = start;

    const onMove = (moveEvent: MouseEvent): void => {
      const size = nextSize(
        direction,
        (moveEvent.clientX - startX) / zoom,
        (moveEvent.clientY - startY) / zoom,
        start,
      );
      current = {
        width: Math.round(Math.min(MAX_SIZE, Math.max(MIN_SIZE, size.width))),
        height: Math.round(Math.min(MAX_SIZE, Math.max(MIN_SIZE, size.height))),
      };
      apply(current, false);
    };
    const onUp = (): void => {
      if (current.width === start.width && current.height === start.height) return;
      apply(start, false);
      apply(current, true);
    };
    startPointerDrag(event, { move: onMove, end: onUp });
  };

  const dragRotate = (event: React.PointerEvent<HTMLElement>) => {
    const dom = editor.view.nodeDOM(pos) as HTMLElement | null;
    if (!dom) return;
    const rect = dom.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const startAngle = box.rotation;
    let current = startAngle;

    const angleOf = (clientX: number, clientY: number): number => {
      // 0° = handle pointing up, clockwise positive (matching `a:xfrm@rot`)
      const radians = Math.atan2(clientY - cy, clientX - cx);
      return (radians * 180) / Math.PI + 90;
    };

    const onMove = (moveEvent: PointerEvent): void => {
      const raw = angleOf(moveEvent.clientX, moveEvent.clientY);
      // Snap to whole degrees, and to 15° steps while Shift is held
      const step = moveEvent.shiftKey ? 15 : 1;
      current = Math.round(raw / step) * step;
      apply({ rotation: current }, false);
    };
    const onUp = (): void => {
      if (current === startAngle) return;
      apply({ rotation: startAngle }, false);
      apply({ rotation: current }, true);
    };
    startPointerDrag(event, { move: onMove, end: onUp });
  };

  const dragAdjust = (
    event: React.PointerEvent<HTMLElement>,
    id: string,
    from: (p: { x: number; y: number }) => number,
    min: number,
    max: number,
  ) => {
    const dom = editor.view.nodeDOM(pos) as HTMLElement | null;
    if (!dom) return;
    const rect = dom.getBoundingClientRect();
    const base = box.attrs.adj ?? {};
    let current = base;

    const onMove = (moveEvent: PointerEvent): void => {
      if (rect.width <= 0 || rect.height <= 0) return;
      const point = {
        x: (moveEvent.clientX - rect.left) / rect.width,
        y: (moveEvent.clientY - rect.top) / rect.height,
      };
      const raw = from(point);
      const value = Math.min(max, Math.max(min, Number.isFinite(raw) ? raw : min));
      current = { ...base, [id]: Math.round(value * 1000) / 1000 };
      apply({ adj: current }, false);
    };
    const onUp = (): void => {
      if (JSON.stringify(current) === JSON.stringify(base)) return;
      apply({ adj: base }, false);
      apply({ adj: current }, true);
    };
    startPointerDrag(event, { move: onMove, end: onUp });
  };

  const values = shapeAdjustValues({ prst: box.attrs.prst, adj: box.attrs.adj ?? undefined });
  const adjusts = shapeAdjustments(box.attrs.prst);

  // Text editing supersedes the handle frame: the caret box takes the shape's place
  if (editing) {
    const base = docShapeTextBaseStyle(box.attrs);
    return (
      <div
        ref={editingHostRef}
        data-testid="rich-text-shape-text-editor"
        className="rte-shape-text-editor"
        style={{
          top: `${box.top}px`,
          left: `${box.left}px`,
          width: `${box.width}px`,
          height: `${box.height}px`,
          transform: box.rotation ? `rotate(${box.rotation}deg)` : undefined,
          overflow: 'visible',
        }}
        onBlur={(event) => {
          const next = event.relatedTarget as Node | null;
          if (event.currentTarget.contains(next) || isRibbonNode(next)) return;
          finishEditing(true);
        }}
      >
        <RichTextToolbar
          rootRef={editableRef}
          base={base}
          scale={box.zoom}
          labels={{
            bold: t('tools.richText.bold'),
            italic: t('tools.richText.italic'),
            underline: t('tools.richText.underline'),
            strike: t('tools.richText.strike'),
            fontSize: t('tools.richText.fontSize'),
            color: t('tools.richText.color'),
          }}
          style={{ position: 'absolute', left: 0, top: -36, zIndex: 20 }}
        />
        <div
          ref={editableRef}
          className="rte-shape-text-editor__body"
          role="textbox"
          aria-multiline="true"
          aria-label={box.attrs.text ? box.attrs.text : 'shape text'}
          contentEditable
          suppressContentEditableWarning
          style={{
            fontSize: `${Math.round(box.attrs.textSize * box.zoom)}px`,
            color: box.attrs.textColor,
            textAlign: box.attrs.textAlign,
            fontWeight: box.attrs.textBold ? 700 : 400,
            fontStyle: box.attrs.textItalic ? 'italic' : 'normal',
          }}
          onKeyDown={(event) => {
            // Esc closes the editor; Cmd/Ctrl+Enter commits explicitly
            if (event.key === 'Escape') {
              event.preventDefault();
              finishEditing(true);
              return;
            }
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              finishEditing(true);
              return;
            }
            if ((event.metaKey || event.ctrlKey) && !event.altKey) {
              const key = event.key.toLowerCase();
              const flag =
                key === 'b' ? 'bold' : key === 'i' ? 'italic' : key === 'u' ? 'underline' : null;
              if (flag) {
                event.preventDefault();
                event.stopPropagation();
                const root = editableRef.current;
                if (!root) return;
                const session = getInlineRichTextSession();
                if (session && session.root === root) {
                  session.toggleFlag(flag);
                } else {
                  const flags = queryDomSelectionFlags(root, base);
                  applyStyleToDomSelection(root, base, { [flag]: !flags[flag] }, box.zoom);
                }
              }
            }
          }}
        />
      </div>
    );
  }

  return (
    <div
      className="rte-image-frame"
      data-testid="rich-text-shape-frame"
      style={{
        top: `${box.top}px`,
        left: `${box.left}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
      }}
      aria-hidden="true"
    >
      {adjusts.map((spec, index) => {
        const point = spec.at(values[spec.id]);
        return (
          <span
            key={spec.id}
            data-shape-adjust={spec.id}
            className="rte-shape-adjust"
            title={String(index + 1)}
            style={{ left: `${point.x * box.width}px`, top: `${point.y * box.height}px` }}
            onPointerDown={(event) => dragAdjust(event, spec.id, spec.from, spec.min, spec.max)}
          />
        );
      })}
      <span data-shape-handle="rotate" className="rte-shape-rotate" onPointerDown={dragRotate} />
      {HANDLES.map((direction) => (
        <span
          key={direction}
          data-handle={direction}
          className={`rte-image-handle rte-image-handle--${direction}`}
          onPointerDown={(event) => dragResize(event, direction)}
        />
      ))}
    </div>
  );
}

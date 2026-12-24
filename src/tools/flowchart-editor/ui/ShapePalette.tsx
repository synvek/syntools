import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/core/components/Icon';
import { defaultData } from '../core';
import { nodeDashArrayOf } from '../ops';
import { drawDecor, drawShape } from '../nodes/shapeDraw';
import { DROP_MIME } from './FlowCanvas';
import { ICON_GROUPS, iconsOfGroup, type IconDef } from '../model/icons';
import { DEFAULT_LINE_HEIGHT, VERTICAL_ALIGN_FLEX, type ShapeKind } from '../model/types';
import {
  SHAPE_CATEGORY_ORDER,
  shapesOfCategory,
  type ShapeCategory,
  type ShapeDef,
} from '../model/shapes';
import { ShapeGlyph } from './ShapeGlyph';

/**
 * Full-size drag preview: drawn with the same shape/decor functions and default style as the node created on drop,
 * so the ghost under the cursor matches the final shape instead of the tiny palette glyph.
 */
function ShapeDragPreview({ def }: { def: ShapeDef }) {
  const w = def.size.width;
  const h = def.size.height;
  const data = defaultData(def.kind);
  const style = data.style;
  const strokeWidth = style.strokeWidth;
  return (
    <>
      <svg
        width={w}
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        className="overflow-visible"
        style={{ filter: 'drop-shadow(0 4px 10px rgba(15, 23, 42, 0.22))' }}
      >
        <g
          fill={style.fill}
          stroke={style.stroke}
          strokeWidth={strokeWidth}
          fillOpacity={style.opacity ?? 1}
          strokeDasharray={nodeDashArrayOf(style.lineDash, strokeWidth)}
        >
          {drawShape(def, w, h, style)}
        </g>
        <g stroke={style.stroke} fill={style.stroke} strokeWidth={Math.max(1.5, strokeWidth - 0.5)}>
          {drawDecor(def, w, h, style)}
        </g>
      </svg>
      {data.label ? (
        <div
          className="pointer-events-none absolute inset-0 flex flex-col overflow-hidden px-2"
          style={{
            color: style.textColor ?? style.stroke,
            fontSize: style.fontSize,
            fontWeight: style.bold ? 700 : 400,
            fontStyle: style.italic ? 'italic' : 'normal',
            textAlign: style.align,
            fontFamily: style.fontFamily,
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            lineHeight: style.lineHeight ?? DEFAULT_LINE_HEIGHT,
            justifyContent: VERTICAL_ALIGN_FLEX[style.verticalAlign ?? 'middle'],
          }}
        >
          <span style={{ width: '100%', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {data.label}
          </span>
        </div>
      ) : null}
    </>
  );
}

function ShapeButton({ def, onAddNode }: { def: ShapeDef; onAddNode: (kind: ShapeKind) => void }) {
  const { t } = useTranslation();
  /** Mounted only around a drag (pointer down → release), so the drag image ref is ready for `setDragImage` */
  const [ghost, setGhost] = useState(false);
  const ghostRef = useRef<HTMLDivElement>(null);
  const { width, height } = def.size;
  useEffect(() => {
    if (!ghost) return;
    const clear = () => setGhost(false);
    window.addEventListener('pointerup', clear);
    window.addEventListener('pointercancel', clear);
    return () => {
      window.removeEventListener('pointerup', clear);
      window.removeEventListener('pointercancel', clear);
    };
  }, [ghost]);
  return (
    <>
      <button
        type="button"
        draggable
        onClick={() => onAddNode(def.kind)}
        onPointerDown={() => setGhost(true)}
        onDragStart={(e) => {
          e.dataTransfer.setData(DROP_MIME, def.kind);
          e.dataTransfer.effectAllowed = 'move';
          const preview = ghostRef.current;
          // Center the preview under the cursor: matching onDrop, which places the new node centered at the pointer
          if (preview) e.dataTransfer.setDragImage(preview, width / 2, height / 2);
        }}
        onDragEnd={() => setGhost(false)}
        title={t(`tools.flowchart.shape_${def.kind}`)}
        className="flex cursor-grab items-center justify-center rounded-lg border border-gray-200 bg-white p-1 text-gray-600 transition-all hover:-translate-y-0.5 hover:border-blue-400 hover:shadow-sm active:cursor-grabbing dark:border-gray-700 dark:bg-gray-900/60 dark:text-gray-300 dark:hover:border-blue-500"
      >
        <ShapeGlyph def={def} />
      </button>
      {ghost && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={ghostRef}
              data-testid="flowchart-shape-drag-ghost"
              aria-hidden="true"
              className="pointer-events-none fixed"
              style={{ left: -9999, top: -9999, width, height }}
            >
              <ShapeDragPreview def={def} />
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/** Icon button: clicking inserts an icon node at the canvas center */
function IconButton({ def, onAddIcon }: { def: IconDef; onAddIcon: (id: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onAddIcon(def.id)}
      title={def.id}
      data-testid={`icon-${def.id}`}
      className="flex h-8 w-8 items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-700 transition-all hover:-translate-y-0.5 hover:border-blue-400 hover:text-blue-600 hover:shadow-sm dark:border-gray-700 dark:bg-gray-900/60 dark:text-gray-200"
    >
      <svg
        viewBox="0 0 24 24"
        className="h-4 w-4"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {def.paths.map((p, i) => (
          <path key={i} d={p} />
        ))}
      </svg>
    </button>
  );
}

interface ShapePaletteProps {
  onAddNode: (kind: ShapeKind) => void;
  onAddIcon: (iconId: string) => void;
  onAddImage: () => void;
  onAddFormula: () => void;
  onAddTable: () => void;
}

export function ShapePalette({
  onAddNode,
  onAddIcon,
  onAddImage,
  onAddFormula,
  onAddTable,
}: ShapePaletteProps) {
  const { t } = useTranslation();
  const [iconsOpen, setIconsOpen] = useState(false);
  const [expanded, setExpanded] = useState<Record<ShapeCategory, boolean>>(
    () =>
      Object.fromEntries(SHAPE_CATEGORY_ORDER.map((c) => [c, true])) as Record<
        ShapeCategory,
        boolean
      >,
  );
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();

  // Sidebar width is drag-adjustable (248 by default, about 5 columns)
  const [width, setWidth] = useState(248);
  const resizing = useRef(false);
  const onResizeStart = (e: ReactPointerEvent) => {
    e.preventDefault();
    resizing.current = true;
    const startX = e.clientX;
    const startW = width;
    const onMove = (ev: PointerEvent) => {
      if (!resizing.current) return;
      setWidth(Math.min(460, Math.max(180, startW + (ev.clientX - startX))));
    };
    const onUp = () => {
      resizing.current = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const sections = useMemo(() => {
    return SHAPE_CATEGORY_ORDER.map((c) => {
      const all = shapesOfCategory(c);
      const items = q
        ? all.filter((def) => {
            const name = t(`tools.flowchart.shape_${def.kind}`);
            return name.toLowerCase().includes(q) || def.kind.toLowerCase().includes(q);
          })
        : all;
      return { c, items };
    });
  }, [q, t]);

  const hasResult = q ? sections.some((s) => s.items.length > 0) : true;

  return (
    <aside
      className="relative flex shrink-0 flex-col gap-2 rounded-xl border border-gray-200 bg-gray-50 p-2.5 dark:border-gray-700 dark:bg-gray-800/40"
      style={{ width }}
    >
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('tools.flowchart.searchShape')}
        className="h-8 w-full rounded-md border border-gray-200 bg-white px-2 text-[13px] text-gray-800 outline-none placeholder:text-gray-400 focus:border-blue-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
      />

      {/* Insert: image / icon / formula / table (icon buttons with localized tooltips) */}
      <div className="grid grid-cols-4 gap-1.5">
        <button
          type="button"
          data-testid="insert-image"
          onClick={onAddImage}
          title={t('tools.flowchart.insertImage')}
          aria-label={t('tools.flowchart.insertImage')}
          className="flex h-8 items-center justify-center rounded-md border border-gray-200 bg-white text-gray-700 transition-colors hover:border-blue-400 hover:text-blue-600 dark:border-gray-700 dark:bg-gray-900/60 dark:text-gray-200"
        >
          <Icon name="image" className="h-4 w-4" />
        </button>
        <button
          type="button"
          data-testid="insert-icon"
          onClick={() => setIconsOpen((v) => !v)}
          title={t('tools.flowchart.insertIcon')}
          aria-label={t('tools.flowchart.insertIcon')}
          aria-expanded={iconsOpen}
          className={`flex h-8 items-center justify-center rounded-md border transition-colors ${
            iconsOpen
              ? 'border-blue-500 bg-blue-50 text-blue-600 dark:bg-blue-500/10 dark:text-blue-300'
              : 'border-gray-200 bg-white text-gray-700 hover:border-blue-400 hover:text-blue-600 dark:border-gray-700 dark:bg-gray-900/60 dark:text-gray-200'
          }`}
        >
          <Icon name="star" className="h-4 w-4" />
        </button>
        <button
          type="button"
          data-testid="insert-formula"
          onClick={onAddFormula}
          title={t('tools.flowchart.insertFormula')}
          aria-label={t('tools.flowchart.insertFormula')}
          className="flex h-8 items-center justify-center rounded-md border border-gray-200 bg-white text-gray-700 transition-colors hover:border-blue-400 hover:text-blue-600 dark:border-gray-700 dark:bg-gray-900/60 dark:text-gray-200"
        >
          <Icon name="math" className="h-4 w-4" />
        </button>
        <button
          type="button"
          data-testid="insert-table"
          onClick={onAddTable}
          title={t('tools.flowchart.insertTable')}
          aria-label={t('tools.flowchart.insertTable')}
          className="flex h-8 items-center justify-center rounded-md border border-gray-200 bg-white text-gray-700 transition-colors hover:border-blue-400 hover:text-blue-600 dark:border-gray-700 dark:bg-gray-900/60 dark:text-gray-200"
        >
          <Icon name="table" className="h-4 w-4" />
        </button>
      </div>

      {iconsOpen ? (
        <div className="max-h-40 shrink-0 overflow-y-auto rounded-lg border border-gray-200 bg-white p-1.5 dark:border-gray-700 dark:bg-gray-900/60">
          {ICON_GROUPS.map((group) => (
            <div key={group} className="mb-1">
              <p className="px-1 pb-1 text-[11px] font-medium text-gray-400 dark:text-gray-500">
                {t(`tools.flowchart.iconGroup_${group}`)}
              </p>
              <div className="flex flex-wrap gap-1">
                {iconsOfGroup(group).map((def) => (
                  <IconButton key={def.id} def={def} onAddIcon={onAddIcon} />
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto pr-0.5">
        {sections.map(({ c, items }) => {
          if (q && items.length === 0) return null;
          const open = expanded[c];
          return (
            <section key={c} className="rounded-lg">
              <button
                type="button"
                onClick={() => setExpanded((m) => ({ ...m, [c]: !m[c] }))}
                className="flex w-full items-center justify-between rounded-md px-1.5 py-1.5 text-[12px] font-semibold text-gray-700 hover:bg-blue-50 dark:text-gray-200 dark:hover:bg-blue-500/10"
              >
                <span>{t(`tools.flowchart.cat_${c}`)}</span>
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className={`h-3.5 w-3.5 text-gray-400 transition-transform ${open ? 'rotate-90' : ''}`}
                >
                  <path d="M9 6l6 6-6 6" />
                </svg>
              </button>
              {open ? (
                <div
                  data-testid="shape-grid"
                  className="grid gap-1.5 pb-1.5 pl-0.5 pr-0.5"
                  style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(38px, 1fr))' }}
                >
                  {items.map((def) => (
                    <ShapeButton key={def.kind} def={def} onAddNode={onAddNode} />
                  ))}
                </div>
              ) : null}
            </section>
          );
        })}
      </div>

      {!hasResult ? (
        <p className="py-2 text-center text-[11px] text-gray-400 dark:text-gray-500">
          {t('tools.flowchart.noShape')}
        </p>
      ) : null}

      <div
        role="separator"
        aria-orientation="vertical"
        onPointerDown={onResizeStart}
        title={t('tools.flowchart.resizeSidebar')}
        className="absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize hover:bg-blue-400/50"
      />
    </aside>
  );
}

import { useMemo, useState } from 'react';
import { Icon } from '@/core/components/Icon';
import { useModalBehavior } from '@/core/hooks/useOverlayStack';
import { resolvePresetGeometry } from '@/core/drawing/shapeDefs';
import { shapePathD } from '@/core/drawing/svgPath';

/**
 * Shared insert panel: shape library / chart types / icon library / formula input.
 *
 * Used by the word processor, spreadsheet and slide editor so one button set behaves the same in
 * all three tools. The panel is presentation + local picker state only: every insert is handed to
 * the host editor through a callback, which keeps each editor's own object model, undo history and
 * export pipeline authoritative.
 */

export type InsertPanelTab = 'shape' | 'chart' | 'icon' | 'formula';

export interface InsertPanelShapeGroup {
  id: string;
  label: string;
}

export interface InsertPanelShape {
  prst: string;
  label: string;
  group: string;
}

export interface InsertPanelChart {
  id: string;
  label: string;
}

export interface InsertPanelIcon {
  id: string;
  label: string;
  category: string;
  /** Full inline SVG markup for the thumbnail */
  svg: string;
}

export interface InsertPanelLabels {
  title: string;
  close: string;
  tabs: Record<InsertPanelTab, string>;
  shapeSearch: string;
  shapeSearchEmpty: string;
  iconSearch: string;
  formulaLabel: string;
  formulaHint: string;
  insertChart: string;
  insertFormula: string;
}

export interface InsertPanelProps {
  initialTab?: InsertPanelTab;
  labels: InsertPanelLabels;
  shapeGroups: InsertPanelShapeGroup[];
  shapes: InsertPanelShape[];
  charts: InsertPanelChart[];
  icons: { categories: string[]; items: InsertPanelIcon[] };
  /** Initial LaTeX shown in the formula tab */
  initialFormula?: string;
  /** Rich text supports inline and block equations; other editors can omit the toggle */
  formulaDisplays?: { id: 'inline' | 'block'; label: string }[];
  onInsertShape: (prst: string) => void;
  onInsertChart: (chartId: string) => void;
  onInsertIcon: (iconId: string) => void;
  onInsertFormula: (latex: string, display?: 'inline' | 'block') => void;
  onClose: () => void;
  testId?: string;
}

const CARD =
  'flex flex-col items-center justify-center gap-1 rounded-lg border border-gray-200 bg-white p-2 text-[11px] text-gray-600 transition-all hover:-translate-y-0.5 hover:border-blue-400 hover:text-blue-600 hover:shadow-sm dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300';
const TAB_BASE = 'h-7 flex-1 rounded-md text-[12px] transition-colors';
const TABS: InsertPanelTab[] = ['shape', 'chart', 'icon', 'formula'];

export function InsertPanel({
  initialTab = 'shape',
  labels,
  shapeGroups,
  shapes,
  charts,
  icons,
  initialFormula = 'E = mc^2',
  formulaDisplays,
  onInsertShape,
  onInsertChart,
  onInsertIcon,
  onInsertFormula,
  onClose,
  testId = 'insert-panel',
}: InsertPanelProps) {
  useModalBehavior(true, onClose);
  const [tab, setTab] = useState<InsertPanelTab>(initialTab);
  const [shapeQuery, setShapeQuery] = useState('');
  const [chartType, setChartType] = useState<string>(charts[0]?.id ?? 'bar');
  const [iconCategory, setIconCategory] = useState<string>(icons.categories[0] ?? '');
  const [iconQuery, setIconQuery] = useState('');
  const [latex, setLatex] = useState(initialFormula);
  const [display, setDisplay] = useState<'inline' | 'block'>('block');

  const filteredIcons = useMemo(() => {
    const query = iconQuery.trim().toLowerCase();
    return icons.items.filter(
      (icon) =>
        icon.category === iconCategory &&
        (!query ||
          icon.label.toLowerCase().includes(query) ||
          icon.id.toLowerCase().includes(query)),
    );
  }, [iconCategory, iconQuery, icons.items]);

  const filteredShapeGroups = useMemo(() => {
    const query = shapeQuery.trim().toLowerCase();
    return shapeGroups
      .map((group) => ({
        ...group,
        items: shapes.filter(
          (shape) =>
            shape.group === group.id &&
            (!query ||
              shape.label.toLowerCase().includes(query) ||
              shape.prst.toLowerCase().includes(query)),
        ),
      }))
      .filter((group) => group.items.length > 0);
  }, [shapeGroups, shapes, shapeQuery]);

  const selectedChart = charts.find((chart) => chart.id === chartType)?.id ?? charts[0]?.id;
  const submitFormula = () => {
    const source = latex.trim();
    if (!source) return;
    onInsertFormula(source, formulaDisplays ? display : undefined);
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={labels.title}
      data-testid={testId}
    >
      <div
        className="flex w-full max-w-2xl flex-col gap-3 rounded-xl border border-gray-200 bg-white p-4 shadow-xl dark:border-gray-700 dark:bg-gray-900"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-gray-700 dark:text-gray-200">{labels.title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={labels.close}
            className="flex h-7 w-7 items-center justify-center rounded-md text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800"
          >
            <Icon name="close" className="h-4 w-4" />
          </button>
        </div>

        <div className="flex gap-1 rounded-lg bg-gray-100 p-1 dark:bg-gray-800">
          {TABS.map((item) => (
            <button
              key={item}
              type="button"
              data-insert-tab={item}
              aria-pressed={tab === item}
              onClick={() => setTab(item)}
              className={`${TAB_BASE} ${
                tab === item
                  ? 'bg-white font-medium text-blue-600 shadow-sm dark:bg-gray-900 dark:text-blue-300'
                  : 'text-gray-500 hover:text-gray-700 dark:text-gray-400'
              }`}
            >
              {labels.tabs[item]}
            </button>
          ))}
        </div>

        <div className="max-h-[46vh] overflow-y-auto">
          {tab === 'shape' ? (
            <div className="flex flex-col gap-3">
              <input
                value={shapeQuery}
                onChange={(event) => setShapeQuery(event.target.value)}
                placeholder={labels.shapeSearch}
                aria-label={labels.shapeSearch}
                className="h-7 w-full rounded-md border border-gray-200 bg-white px-2 text-[12px] text-gray-700 outline-none focus:border-blue-400 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"
              />
              {filteredShapeGroups.map((group) => (
                <section key={group.id} data-shape-group={group.id}>
                  <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-gray-400">
                    {group.label}
                  </div>
                  <div className="grid grid-cols-6 gap-2">
                    {group.items.map((shape) => (
                      <button
                        key={shape.prst}
                        type="button"
                        data-shape-preset={shape.prst}
                        onClick={() => onInsertShape(shape.prst)}
                        className={CARD}
                        title={shape.label}
                      >
                        <ShapeThumb prst={shape.prst} />
                        <span className="truncate">{shape.label}</span>
                      </button>
                    ))}
                  </div>
                </section>
              ))}
              {filteredShapeGroups.length === 0 ? (
                <div className="py-6 text-center text-[12px] text-gray-400">
                  {labels.shapeSearchEmpty}
                </div>
              ) : null}
            </div>
          ) : null}

          {tab === 'chart' ? (
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-3 gap-2">
                {charts.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    data-chart-type={item.id}
                    aria-pressed={chartType === item.id}
                    onClick={() => setChartType(item.id)}
                    className={`${CARD} ${
                      chartType === item.id
                        ? 'border-blue-500 text-blue-600 ring-1 ring-blue-200'
                        : ''
                    }`}
                  >
                    <ChartThumb type={item.id} />
                    <span className="truncate">{item.label}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={!selectedChart}
                onClick={() => {
                  if (selectedChart) onInsertChart(selectedChart);
                }}
                className="h-9 self-end rounded-md bg-blue-600 px-4 text-[12px] font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {labels.insertChart}
              </button>
            </div>
          ) : null}

          {tab === 'icon' ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {icons.categories.map((category) => (
                  <button
                    key={category}
                    type="button"
                    aria-pressed={iconCategory === category}
                    onClick={() => setIconCategory(category)}
                    className={`h-7 rounded-md border px-2 text-[11px] transition-colors ${
                      iconCategory === category
                        ? 'border-blue-500 bg-blue-50 text-blue-600 dark:bg-blue-950'
                        : 'border-gray-300 text-gray-600 dark:border-gray-600 dark:text-gray-300'
                    }`}
                  >
                    {category}
                  </button>
                ))}
                <input
                  value={iconQuery}
                  onChange={(event) => setIconQuery(event.target.value)}
                  aria-label={labels.iconSearch}
                  placeholder={labels.iconSearch}
                  className="h-7 flex-1 rounded-md border border-gray-300 bg-white px-2 text-[12px] text-gray-800 outline-none focus:border-blue-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
                />
              </div>
              <div className="grid grid-cols-8 gap-2">
                {filteredIcons.map((icon) => (
                  <button
                    key={icon.id}
                    type="button"
                    data-icon-id={icon.id}
                    onClick={() => onInsertIcon(icon.id)}
                    className={CARD}
                    title={icon.label}
                    aria-label={icon.label}
                  >
                    <span
                      className="h-6 w-6 text-blue-500"
                      aria-hidden
                      dangerouslySetInnerHTML={{ __html: icon.svg }}
                    />
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {tab === 'formula' ? (
            <div className="flex flex-col gap-2">
              {formulaDisplays && formulaDisplays.length > 0 ? (
                <div className="flex gap-1">
                  {formulaDisplays.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={display === option.id}
                      onClick={() => setDisplay(option.id)}
                      className={`h-7 rounded-md border px-2 text-[11px] transition-colors ${
                        display === option.id
                          ? 'border-blue-500 bg-blue-50 text-blue-600 dark:bg-blue-950'
                          : 'border-gray-300 text-gray-600 dark:border-gray-600 dark:text-gray-300'
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              ) : null}
              <label className="text-[12px] text-gray-600 dark:text-gray-300">
                {labels.formulaLabel}
              </label>
              <textarea
                value={latex}
                onChange={(event) => setLatex(event.target.value)}
                rows={3}
                spellCheck={false}
                aria-label={labels.formulaLabel}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    submitFormula();
                  }
                }}
                className="w-full resize-y rounded-md border border-gray-300 bg-white px-2 py-1.5 font-mono text-[12px] text-gray-800 outline-none focus:border-blue-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
              />
              <p className="text-[11px] text-gray-500 dark:text-gray-400">{labels.formulaHint}</p>
              <button
                type="button"
                disabled={!latex.trim()}
                onClick={submitFormula}
                className="h-9 self-end rounded-md bg-blue-600 px-4 text-[12px] font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {labels.insertFormula}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Shape thumbnail: same outline path the canvas renders */
function ShapeThumb({ prst }: { prst: string }) {
  return (
    <svg viewBox="0 0 32 24" className="h-6 w-8 text-blue-500" aria-hidden>
      <path d={shapePathD(resolvePresetGeometry(prst), 32, 24)} fill="currentColor" />
    </svg>
  );
}

/** Chart type thumbnail */
function ChartThumb({ type }: { type: string }) {
  const bars = (
    <>
      <rect x="2" y="12" width="4" height="10" />
      <rect x="8" y="7" width="4" height="15" />
      <rect x="14" y="3" width="4" height="19" />
    </>
  );
  return (
    <svg viewBox="0 0 24 24" className="h-7 w-7 text-blue-500" fill="currentColor" aria-hidden>
      {type === 'line' ? (
        <polyline points="2,18 8,10 14,14 22,4" fill="none" stroke="currentColor" strokeWidth="2" />
      ) : type === 'area' ? (
        <polygon points="2,18 8,10 14,14 22,4 22,20 2,20" opacity="0.35" />
      ) : type === 'pie' || type === 'doughnut' ? (
        <>
          <path d="M12 3a9 9 0 1 0 9 9h-9z" />
          {type === 'doughnut' ? <circle cx="12" cy="12" r="4" fill="#fff" /> : null}
        </>
      ) : type === 'scatter' ? (
        <>
          <circle cx="5" cy="17" r="2" />
          <circle cx="11" cy="10" r="2" />
          <circle cx="17" cy="6" r="2" />
          <circle cx="20" cy="15" r="2" />
        </>
      ) : type === 'radar' ? (
        <polygon
          points="12,3 21,10 17,20 7,20 3,10"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        />
      ) : type === 'combo' ? (
        <>
          <rect x="2" y="12" width="4" height="10" />
          <rect x="8" y="7" width="4" height="15" />
          <rect x="14" y="3" width="4" height="19" />
          <polyline
            points="2,17 8,11 14,15 22,5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          />
        </>
      ) : (
        bars
      )}
    </svg>
  );
}

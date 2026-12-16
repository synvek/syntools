import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { buildChartOption, buildRangeLabel, type ChartConfig, type ChartData } from '../charts';
import { createChartRenderer, type ChartRenderer } from '../chartRender';

const MIN_WIDTH = 260;
const MIN_HEIGHT = 200;

export interface ChartOverlayProps {
  config: ChartConfig;
  data: ChartData | null;
  selected: boolean;
  /** Sheet area size, used to clamp dragging / resizing */
  bounds: { width: number; height: number };
  onSelect: () => void;
  onChange: (patch: Partial<ChartConfig>) => void;
  /** Hands the PNG exporter to the sheet so the contextual 图表设置 tab can trigger it */
  registerExporter?: (id: string, exporter: (() => void) | null) => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * Floating chart on the sheet: renders only the chart and can be dragged / resized like a shape.
 * Type, data range, formatting, export and delete all live in the contextual 图表设置 ribbon tab.
 *
 * Dragging / resizing listens for pointer events on window (rather than setPointerCapture +
 * onPointerMove): pointer capture fails or drops events in some environments (automation, certain
 * browsers), while window listeners are more reliable.
 */
export function ChartOverlay({
  config,
  data,
  selected,
  bounds,
  onSelect,
  onChange,
  registerExporter,
}: ChartOverlayProps) {
  const { t } = useTranslation();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<ChartRenderer | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  // Read the latest values inside gesture callbacks (avoids stale closures)
  const latest = useRef({ config, bounds, onChange });
  latest.current = { config, bounds, onChange };
  const registerRef = useRef(registerExporter);
  registerRef.current = registerExporter;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let observer: ResizeObserver | null = null;
    void (async () => {
      try {
        // 模块注册表与打印出图共用 `chartRender.ts`：两边各抄一份迟早漂移
        const instance = await createChartRenderer(host);
        if (cancelled) {
          instance.dispose();
          return;
        }
        instanceRef.current = instance;
        // Let ECharts recompute the canvas after a size change (drag-resize / window resize)
        observer = new ResizeObserver(() => instance.resize());
        observer.observe(host);
        setReady(true);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      observer?.disconnect();
      instanceRef.current?.dispose();
      instanceRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!ready || !data) return;
    instanceRef.current?.setOption(
      buildChartOption(data, config.type, {
        secondary: config.secondary,
        title: config.title,
        legend: config.legend,
        axisTitles: config.axisTitles,
        dataLabels: config.dataLabels,
        showGridlines: config.showGridlines,
      }),
      true,
    );
  }, [
    ready,
    data,
    config.type,
    config.secondary,
    config.title,
    config.legend,
    config.axisTitles,
    config.dataLabels,
    config.showGridlines,
  ]);

  /** Export lives on the ribbon, which triggers the renderer registered by this overlay */
  useEffect(() => {
    if (!ready) return;
    const exportPng = () => {
      const instance = instanceRef.current;
      if (!instance) return;
      const url = instance.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#ffffff' });
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `chart-${buildRangeLabel(latest.current.config.range).replace(/[^\w-]+/g, '_')}.png`;
      anchor.click();
    };
    registerRef.current?.(config.id, exportPng);
    return () => registerRef.current?.(config.id, null);
  }, [ready, config.id]);

  /**
   * Attach pointermove / pointerup to window for the duration of a gesture.
   * Movement is computed from "geometry at gesture start + accumulated delta", so per-frame reads of
   * the latest value cannot compound the offset.
   */
  const beginGesture = (
    event: React.PointerEvent<HTMLElement>,
    compute: (total: { x: number; y: number }, start: ChartConfig) => Partial<ChartConfig> | null,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    onSelect();
    const origin = { x: event.clientX, y: event.clientY };
    const start = { ...latest.current.config };
    const onMove = (move: PointerEvent) => {
      const patch = compute({ x: move.clientX - origin.x, y: move.clientY - origin.y }, start);
      if (patch) latest.current.onChange(patch);
    };
    const onEnd = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    beginGesture(event, (total, start) => {
      const area = latest.current.bounds;
      // The sheet area is a fixed-height overflow-hidden container, so keep the whole chart inside
      // it — otherwise clipping would put the resize handle out of reach.
      return {
        x: Math.round(clamp(start.x + total.x, 0, Math.max(0, area.width - start.width))),
        y: Math.round(clamp(start.y + total.y, 0, Math.max(0, area.height - start.height))),
      };
    });
  };

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    beginGesture(event, (total, start) => {
      const area = latest.current.bounds;
      return {
        width: Math.round(
          clamp(start.width + total.x, MIN_WIDTH, Math.max(MIN_WIDTH, area.width - start.x)),
        ),
        height: Math.round(
          clamp(start.height + total.y, MIN_HEIGHT, Math.max(MIN_HEIGHT, area.height - start.y)),
        ),
      };
    });
  };

  return (
    <section
      data-testid="sheet-chart-overlay"
      aria-label={t('tools.sheet.insertChart')}
      onPointerDown={(event) => {
        event.stopPropagation();
        onSelect();
      }}
      // z-50: Univer render layers bring their own z-index, so the overlay must sit above them to stay interactive
      className={`absolute z-50 overflow-hidden rounded-lg border bg-white shadow-lg dark:bg-gray-900 ${
        selected
          ? 'border-blue-500 ring-2 ring-blue-500/40'
          : 'border-gray-300 dark:border-gray-600'
      }`}
      style={{ left: config.x, top: config.y, width: config.width, height: config.height }}
    >
      <div
        ref={hostRef}
        data-testid="sheet-chart-canvas"
        onPointerDown={startDrag}
        title={t('tools.sheet.chartDragHint')}
        className="h-full w-full cursor-move"
      />
      {!data || failed ? (
        <p className="pointer-events-none absolute inset-0 flex items-center justify-center px-3 text-center text-xs text-amber-600 dark:text-amber-400">
          {t('tools.sheet.chartEmpty')}
        </p>
      ) : null}

      {/* Resize handle: bottom-right corner */}
      <div
        role="presentation"
        data-testid="sheet-chart-resize"
        onPointerDown={startResize}
        className="absolute bottom-0 right-0 h-4 w-4 cursor-nwse-resize text-gray-400"
      >
        <svg viewBox="0 0 16 16" className="h-4 w-4" aria-hidden="true">
          <path d="M15 9 9 15M15 13l-2 2" stroke="currentColor" strokeWidth="1.4" fill="none" />
        </svg>
      </div>
    </section>
  );
}

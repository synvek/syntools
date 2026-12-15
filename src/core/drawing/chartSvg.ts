import { escapeXml } from './drawingml';
import type { InsertChartType } from './chartCatalog';

/**
 * Pure SVG chart preview used when an editor has no native chart object (the word processor).
 *
 * Same sample data and Office palette as the slide chart default so the three editors' insert panel
 * charts look consistent. Keeping it pure means it works in the browser and in tests without ECharts
 * or Konva.
 */

export interface ChartSvgSeries {
  name: string;
  values: number[];
}

export interface ChartSvgData {
  categories: string[];
  series: ChartSvgSeries[];
  palette?: string[];
  width?: number;
  height?: number;
  title?: string;
}

export const DEFAULT_CHART_SVG_DATA: Required<Omit<ChartSvgData, 'title'>> & { title: string } = {
  categories: ['A', 'B', 'C'],
  series: [
    { name: 'Series 1', values: [32, 45, 28] },
    { name: 'Series 2', values: [21, 38, 52] },
  ],
  palette: ['#4472C4', '#ED7D31', '#A5A5A5', '#FFC000', '#5B9BD5', '#70AD47'],
  width: 480,
  height: 300,
  title: '',
};

const FONT = 'Arial, Helvetica, sans-serif';
const AXIS = '#CBD5E1';
const GRID = '#E2E8F0';
const TEXT = '#475569';

function fmt(value: number): string {
  return Number.isFinite(value) ? String(Math.round(value * 10) / 10) : '0';
}

function niceMax(data: ChartSvgData): number {
  let max = 0;
  for (const series of data.series) {
    for (const value of series.values) max = Math.max(max, Math.abs(value));
  }
  if (max <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(max));
  return Math.ceil(max / magnitude) * magnitude;
}

function polar(cx: number, cy: number, radius: number, angle: number): { x: number; y: number } {
  return { x: cx + Math.sin(angle) * radius, y: cy - Math.cos(angle) * radius };
}

function pieSlicePath(
  cx: number,
  cy: number,
  outer: number,
  inner: number,
  start: number,
  end: number,
): string {
  const large = end - start > Math.PI ? 1 : 0;
  const o1 = polar(cx, cy, outer, start);
  const o2 = polar(cx, cy, outer, end);
  if (inner <= 0) {
    return `M ${fmt(cx)} ${fmt(cy)} L ${fmt(o1.x)} ${fmt(o1.y)} A ${fmt(outer)} ${fmt(outer)} 0 ${large} 1 ${fmt(o2.x)} ${fmt(o2.y)} Z`;
  }
  const i1 = polar(cx, cy, inner, end);
  const i2 = polar(cx, cy, inner, start);
  return (
    `M ${fmt(o1.x)} ${fmt(o1.y)} A ${fmt(outer)} ${fmt(outer)} 0 ${large} 1 ${fmt(o2.x)} ${fmt(o2.y)} ` +
    `L ${fmt(i1.x)} ${fmt(i1.y)} A ${fmt(inner)} ${fmt(inner)} 0 ${large} 0 ${fmt(i2.x)} ${fmt(i2.y)} Z`
  );
}

export function renderChartSvg(type: InsertChartType, input: Partial<ChartSvgData> = {}): string {
  const data: ChartSvgData = {
    ...DEFAULT_CHART_SVG_DATA,
    ...input,
    categories: input.categories ?? DEFAULT_CHART_SVG_DATA.categories,
    series: input.series ?? DEFAULT_CHART_SVG_DATA.series,
    palette: input.palette ?? DEFAULT_CHART_SVG_DATA.palette,
  };
  const width = Math.max(120, Math.round(data.width ?? 480));
  const height = Math.max(80, Math.round(data.height ?? 300));
  const palette = data.palette ?? [];
  const color = (index: number) => palette[index % Math.max(1, palette.length)] ?? '#4472C4';
  const parts: string[] = [];
  const titleHeight = data.title?.trim() ? 28 : 0;
  const showLegend = data.series.length > 1;
  const legendHeight = showLegend ? 22 : 0;
  const pad = 14;
  const axisWidth = 38;
  const axisHeight = 22;
  const plot = {
    x: pad + axisWidth,
    y: pad + titleHeight,
    width: width - pad * 2 - axisWidth,
    height: height - pad * 2 - titleHeight - axisHeight - legendHeight,
  };
  const categories = data.categories.length > 0 ? data.categories : ['1'];

  if (data.title?.trim()) {
    parts.push(
      `<text x="${fmt(width / 2)}" y="${pad + 15}" text-anchor="middle" font-family="${FONT}" font-size="14" font-weight="600" fill="#1F2937">${escapeXml(data.title.trim())}</text>`,
    );
  }

  const legend = () => {
    if (!showLegend) return '';
    const items = data.series.map((series, index) => {
      const x = pad + index * 92;
      return (
        `<rect x="${x}" y="${height - legendHeight + 4}" width="9" height="9" fill="${color(index)}"/>` +
        `<text x="${x + 13}" y="${height - legendHeight + 13}" font-family="${FONT}" font-size="10" fill="${TEXT}">${escapeXml(series.name)}</text>`
      );
    });
    return items.join('');
  };

  const cartesianAxes = (max: number) => {
    const out: string[] = [];
    for (let i = 1; i <= 4; i += 1) {
      const y = plot.y + plot.height - (plot.height * i) / 4;
      out.push(
        `<line x1="${plot.x}" y1="${fmt(y)}" x2="${plot.x + plot.width}" y2="${fmt(y)}" stroke="${GRID}" stroke-width="1"/>`,
      );
    }
    out.push(
      `<line x1="${plot.x}" y1="${plot.y + plot.height}" x2="${plot.x + plot.width}" y2="${plot.y + plot.height}" stroke="${AXIS}" stroke-width="1"/>`,
      `<line x1="${plot.x}" y1="${plot.y}" x2="${plot.x}" y2="${plot.y + plot.height}" stroke="${AXIS}" stroke-width="1"/>`,
    );
    const step = plot.width / categories.length;
    categories.forEach((category, index) => {
      const x = plot.x + step * (index + 0.5);
      out.push(
        `<text x="${fmt(x)}" y="${plot.y + plot.height + 15}" text-anchor="middle" font-family="${FONT}" font-size="10" fill="${TEXT}">${escapeXml(category)}</text>`,
      );
    });
    for (let i = 0; i <= 4; i += 1) {
      const value = (max * i) / 4;
      const y = plot.y + plot.height - (plot.height * i) / 4;
      out.push(
        `<text x="${plot.x - 5}" y="${fmt(y + 3)}" text-anchor="end" font-family="${FONT}" font-size="9" fill="${TEXT}">${fmt(value)}</text>`,
      );
    }
    return out.join('');
  };

  if (type === 'pie' || type === 'doughnut') {
    const series = data.series[0] ?? { name: 'Series 1', values: categories.map(() => 0) };
    const total = series.values.reduce((sum, value) => sum + Math.max(0, value), 0) || 1;
    const cx = width / 2;
    const cy = plot.y + plot.height / 2;
    const radius = Math.max(20, Math.min(plot.width, plot.height) / 2 - 4);
    const inner = type === 'doughnut' ? radius * 0.48 : 0;
    let angle = 0;
    parts.push(cartesianAxes(0) ? '' : '');
    series.values.forEach((value, index) => {
      const slice = (Math.max(0, value) / total) * Math.PI * 2;
      parts.push(
        `<path d="${pieSlicePath(cx, cy, radius, inner, angle, angle + slice)}" fill="${color(index)}" stroke="#fff" stroke-width="1"/>`,
      );
      angle += slice;
    });
    // Pie legends list categories rather than series names
    if (categories.length > 1) {
      const items = categories.map((category, index) => {
        const x = pad + index * 76;
        return (
          `<rect x="${x}" y="${height - legendHeight + 4}" width="9" height="9" fill="${color(index)}"/>` +
          `<text x="${x + 13}" y="${height - legendHeight + 13}" font-family="${FONT}" font-size="10" fill="${TEXT}">${escapeXml(category)}</text>`
        );
      });
      parts.push(items.join(''));
    } else {
      parts.push(legend());
    }
    return wrapSvg(width, height, parts.join(''));
  }

  if (type === 'radar') {
    const cx = plot.x + plot.width / 2;
    const cy = plot.y + plot.height / 2;
    const radius = Math.max(20, Math.min(plot.width, plot.height) / 2 - 8);
    const count = categories.length;
    for (let ring = 1; ring <= 3; ring += 1) {
      const points = categories
        .map((_, index) => {
          const point = polar(cx, cy, (radius * ring) / 3, (index / count) * Math.PI * 2);
          return `${fmt(point.x)},${fmt(point.y)}`;
        })
        .join(' ');
      parts.push(
        `<polygon points="${points}" fill="none" stroke="${ring === 3 ? AXIS : GRID}" stroke-width="1"/>`,
      );
    }
    categories.forEach((category, index) => {
      const angle = (index / count) * Math.PI * 2;
      const end = polar(cx, cy, radius, angle);
      parts.push(
        `<line x1="${fmt(cx)}" y1="${fmt(cy)}" x2="${fmt(end.x)}" y2="${fmt(end.y)}" stroke="${GRID}" stroke-width="1"/>`,
      );
      const label = polar(cx, cy, radius + 12, angle);
      parts.push(
        `<text x="${fmt(label.x)}" y="${fmt(label.y + 3)}" text-anchor="middle" font-family="${FONT}" font-size="10" fill="${TEXT}">${escapeXml(category)}</text>`,
      );
    });
    const max = niceMax(data);
    data.series.forEach((series, index) => {
      const points = categories
        .map((_, catIndex) => {
          const value = Math.max(0, series.values[catIndex] ?? 0) / max;
          const point = polar(
            cx,
            cy,
            radius * Math.min(1, value),
            (catIndex / count) * Math.PI * 2,
          );
          return `${fmt(point.x)},${fmt(point.y)}`;
        })
        .join(' ');
      parts.push(
        `<polygon points="${points}" fill="${color(index)}" fill-opacity="0.22" stroke="${color(index)}" stroke-width="2"/>`,
      );
    });
    parts.push(legend());
    return wrapSvg(width, height, parts.join(''));
  }

  if (type === 'scatter') {
    const max = niceMax(data);
    parts.push(cartesianAxes(max));
    const step = plot.width / categories.length;
    data.series.forEach((series, seriesIndex) => {
      series.values.forEach((value, index) => {
        const x = plot.x + step * (index + 0.5) + (seriesIndex - (data.series.length - 1) / 2) * 6;
        const y = plot.y + plot.height - (Math.abs(value) / max) * plot.height;
        parts.push(`<circle cx="${fmt(x)}" cy="${fmt(y)}" r="4" fill="${color(seriesIndex)}"/>`);
      });
    });
    parts.push(legend());
    return wrapSvg(width, height, parts.join(''));
  }

  if (type === 'line' || type === 'area') {
    const max = niceMax(data);
    parts.push(cartesianAxes(max));
    const step = plot.width / categories.length;
    data.series.forEach((series, seriesIndex) => {
      const points = categories.map((_, index) => {
        const x = plot.x + step * (index + 0.5);
        const y =
          plot.y + plot.height - (Math.max(0, series.values[index] ?? 0) / max) * plot.height;
        return { x, y };
      });
      if (type === 'area' && points.length > 0) {
        const baseY = plot.y + plot.height;
        parts.push(
          `<polygon points="${points.map((p) => `${fmt(p.x)},${fmt(p.y)}`).join(' ')} ${fmt(points[points.length - 1]!.x)},${fmt(baseY)} ${fmt(points[0]!.x)},${fmt(baseY)}" fill="${color(seriesIndex)}" fill-opacity="0.25"/>`,
        );
      }
      parts.push(
        `<polyline points="${points.map((p) => `${fmt(p.x)},${fmt(p.y)}`).join(' ')}" fill="none" stroke="${color(seriesIndex)}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`,
      );
    });
    parts.push(legend());
    return wrapSvg(width, height, parts.join(''));
  }

  // Bar family: grouped, stacked or 100% stacked
  const stacked = type === 'barStacked' || type === 'barPercent';
  const percent = type === 'barPercent';
  let max = niceMax(data);
  if (stacked) {
    max = 0;
    categories.forEach((_, index) => {
      const total = data.series.reduce(
        (sum, series) => sum + Math.max(0, series.values[index] ?? 0),
        0,
      );
      max = Math.max(max, percent ? 1 : total);
    });
    max = max || 1;
    if (percent) max = 1;
  }
  parts.push(cartesianAxes(max));
  const step = plot.width / categories.length;
  const groupWidth = Math.min(42, step * 0.62);
  const gap = 6;
  const barWidth = stacked
    ? groupWidth
    : Math.max(4, (groupWidth - gap * (data.series.length - 1)) / Math.max(1, data.series.length));
  categories.forEach((_, index) => {
    const center = plot.x + step * (index + 0.5);
    if (stacked) {
      let stack = 0;
      const denominator = percent
        ? data.series.reduce((sum, series) => sum + Math.max(0, series.values[index] ?? 0), 0) || 1
        : 1;
      data.series.forEach((series, seriesIndex) => {
        const raw = Math.max(0, series.values[index] ?? 0);
        const value = raw / denominator;
        const h = (value / max) * plot.height;
        const x = center - groupWidth / 2;
        const y = plot.y + plot.height - (stack + value) * (plot.height / max);
        parts.push(
          `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(groupWidth)}" height="${fmt(h)}" fill="${color(seriesIndex)}"/>`,
        );
        stack += value;
      });
    } else {
      data.series.forEach((series, seriesIndex) => {
        const value = Math.max(0, series.values[index] ?? 0);
        const h = (value / max) * plot.height;
        const x = center - groupWidth / 2 + seriesIndex * (barWidth + gap);
        const y = plot.y + plot.height - h;
        parts.push(
          `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(barWidth)}" height="${fmt(h)}" fill="${color(seriesIndex)}"/>`,
        );
      });
    }
  });
  parts.push(legend());
  return wrapSvg(width, height, parts.join(''));
}

function wrapSvg(width: number, height: number, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#ffffff"/>${body}</svg>`;
}

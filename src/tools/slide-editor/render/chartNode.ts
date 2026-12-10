import Konva from 'konva';
import { chartAxisScale, OFFICE_ACCENT_PALETTE, type ChartAxisScale } from '../model/chart';
import type { ChartElement } from '../model/types';

/**
 * Chart element → Konva vector nodes.
 *
 * Why not render offscreen with echarts into a bitmap:
 * thumbnails (`render/thumbnail.ts`) and PNG / PDF raster export (`io/raster.ts`) render **synchronously**
 * with no chance to await async image decoding, so a bitmap would leave charts blank in those paths.
 * Drawing directly with Konva shapes keeps them vector-crisp and makes every render path behave the same.
 *
 * Relation to export: the canvas vector only serves display and bitmap export;
 * .pptx export goes through pptxgenjs's native `addChart`, so charts stay editable data charts in PowerPoint.
 */

const LABEL_FONT = 'Arial, Helvetica, sans-serif';
const AXIS_WIDTH = 46;
const AXIS_HEIGHT = 26;
const PADDING = 6;
/** 字号对齐 PowerPoint 的默认量级：坐标轴/图例 10pt、数据标签 9pt（96dpi 下 1pt ≈ 1.333px） */
const AXIS_LABEL_SIZE = 13;
const DATA_LABEL_SIZE = 12;
const LEGEND_SIZE = 13;
/** 轴线与刻度线的颜色/长度（PowerPoint 默认 majorTickMark="out"） */
const AXIS_COLOR = '#CBD5E1';
const TICK_LENGTH = 4;
/** 有坐标轴、需要给"标签画在柱子上方"留出顶部余量的图表类型 */
const CARTESIAN_TYPES = new Set(['bar', 'barStacked', 'barPercent', 'line', 'area', 'scatter']);

function paletteOf(element: ChartElement): string[] {
  const custom = element.options?.palette?.filter(Boolean) ?? [];
  return custom.length > 0 ? custom : OFFICE_ACCENT_PALETTE;
}

/** 坐标轴标签字号：模型存的是磅（来自源 pptx），画布按 96dpi 换算成 px。 */
function axisSizeOf(element: ChartElement): number {
  const points = element.options?.axisFontSize;
  return points && points > 0 ? Math.max(8, Math.round((points * 4) / 3)) : AXIS_LABEL_SIZE;
}

/** 数据标签字号同理；缺省沿用原来的 12px */
function dataLabelSizeOf(element: ChartElement): number {
  const points = element.options?.dataLabelFontSize;
  return points && points > 0 ? Math.max(8, Math.round((points * 4) / 3)) : DATA_LABEL_SIZE;
}

function niceMax(values: number[]): number {
  const max = values.reduce((acc, value) => Math.max(acc, Math.abs(value)), 0);
  if (max <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(max));
  return Math.ceil(max / magnitude) * magnitude;
}

function formatNumber(value: number): string {
  if (Math.abs(value) >= 10000) return `${(value / 1000).toFixed(1)}k`;
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(1);
}

function textNode(value: string, size: number, color: string): Konva.Text {
  return new Konva.Text({
    text: value,
    fontSize: size,
    fontFamily: LABEL_FONT,
    fill: color,
    listening: false,
  });
}

interface Plot {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface LegendBox {
  position: 'r' | 'l' | 't' | 'b';
  /** 横向图例的左侧起点 / 纵向图例的列左边界 */
  x: number;
  /** 横向图例的基线 / 纵向图例的中心线 */
  y: number;
  width: number;
}

/** Chart layout: title on top, value axis on the left, category axis underneath, legend where the model says */
function layout(element: ChartElement): {
  plot: Plot;
  palette: string[];
  titleHeight: number;
  showLegend: boolean;
  axisSize: number;
  legend: LegendBox | null;
} {
  const width = Math.max(1, element.width);
  const height = Math.max(1, element.height);
  const titleHeight = element.title?.trim() ? Math.min(34, Math.round(height * 0.16)) : 0;
  // PowerPoint 只看 c:legend 在不在：单系列图表同样有图例；饼图/圆环图自己画类别图例
  const showLegend =
    (element.options?.legend ?? true) &&
    element.chartType !== 'pie' &&
    element.chartType !== 'doughnut' &&
    (CARTESIAN_TYPES.has(element.chartType) || element.series.length > 1);
  const position = element.options?.legendPosition ?? 'b';
  const sideLegend = showLegend && (position === 'l' || position === 'r');
  const legendWidth = sideLegend ? Math.min(110, Math.round(width * 0.24)) : 0;
  const legendHeight = showLegend && !sideLegend ? Math.min(26, Math.round(height * 0.14)) : 0;
  // 数据标签画在柱子 / 点的上方，plot 顶部留一行，否则最高的柱子会把标签顶进标题区
  const labelPad =
    element.options?.dataLabels && CARTESIAN_TYPES.has(element.chartType)
      ? dataLabelSizeOf(element)
      : 0;
  const plotX = AXIS_WIDTH + (showLegend && position === 'l' ? legendWidth : 0);
  const plot: Plot = {
    x: plotX,
    y: titleHeight + PADDING + labelPad + (showLegend && position === 't' ? legendHeight : 0),
    width: Math.max(
      1,
      width - plotX - PADDING * 2 - (showLegend && position === 'r' ? legendWidth : 0),
    ),
    height: Math.max(1, height - titleHeight - legendHeight - AXIS_HEIGHT - PADDING * 2 - labelPad),
  };
  const legend: LegendBox | null = showLegend
    ? position === 'r'
      ? { position, x: width - legendWidth, y: plot.y + plot.height / 2, width: legendWidth - 6 }
      : position === 'l'
        ? { position, x: AXIS_WIDTH + 2, y: plot.y + plot.height / 2, width: legendWidth - 6 }
        : position === 't'
          ? { position, x: 0, y: titleHeight + 2, width }
          : { position, x: 0, y: height - 20, width }
    : null;
  return {
    plot,
    palette: paletteOf(element),
    titleHeight,
    showLegend,
    axisSize: axisSizeOf(element),
    legend,
  };
}

/** Horizontal grid lines; drawn before the series so the bars / lines stay on top */
function addGridLines(group: Konva.Group, plot: Plot, show: boolean, divisions = 5): void {
  if (!show) return;
  for (let i = 1; i <= divisions; i += 1) {
    const y = plot.y + plot.height - (plot.height * i) / divisions;
    group.add(
      new Konva.Line({
        points: [plot.x, y, plot.x + plot.width, y],
        stroke: '#E2E8F0',
        strokeWidth: 1,
        listening: false,
      }),
    );
  }
}

/** 分类轴竖向网格线（c:catAx/c:majorGridlines）：PowerPoint 默认关闭，只有源里显式开着才画 */
function addCategoryGridLines(
  group: Konva.Group,
  plot: Plot,
  tickXs: number[],
  show: boolean,
): void {
  if (!show) return;
  for (const x of tickXs) {
    group.add(
      new Konva.Line({
        points: [x, plot.y, x, plot.y + plot.height],
        stroke: '#E2E8F0',
        strokeWidth: 1,
        listening: false,
      }),
    );
  }
}

/** Value axis: tick labels plus the outward tick marks PowerPoint draws by default */
function addValueAxis(
  group: Konva.Group,
  plot: Plot,
  scale: ChartAxisScale,
  labelSize: number,
): void {
  for (let i = 0; i <= scale.divisions; i += 1) {
    const ratio = i / scale.divisions;
    const y = plot.y + plot.height - plot.height * ratio;
    group.add(
      new Konva.Line({
        points: [plot.x - TICK_LENGTH, y, plot.x, y],
        stroke: AXIS_COLOR,
        strokeWidth: 1,
        listening: false,
      }),
    );
    const label = textNode(formatNumber(scale.step * i), labelSize, '#64748B');
    label.position({ x: 0, y: y - labelSize / 2 + 1 });
    label.width(AXIS_WIDTH - 8);
    label.align('right');
    group.add(label);
  }
}

/**
 * Both axis lines + category tick marks + category labels.
 *
 * `tickXs` are the category tick positions (slot boundaries for bar charts, point positions for
 * line/scatter): PowerPoint always shows the axis with outward tick marks, even without grid lines.
 */
function addCategoryAxis(
  group: Konva.Group,
  plot: Plot,
  categories: string[],
  tickXs: number[],
  labelSize: number,
): void {
  const bottom = plot.y + plot.height;
  group.add(
    new Konva.Line({
      points: [plot.x, plot.y, plot.x, bottom],
      stroke: AXIS_COLOR,
      strokeWidth: 1,
      listening: false,
    }),
    new Konva.Line({
      points: [plot.x, bottom, plot.x + plot.width, bottom],
      stroke: AXIS_COLOR,
      strokeWidth: 1,
      listening: false,
    }),
  );
  for (const x of tickXs) {
    group.add(
      new Konva.Line({
        points: [x, bottom, x, bottom + TICK_LENGTH],
        stroke: AXIS_COLOR,
        strokeWidth: 1,
        listening: false,
      }),
    );
  }
  const count = Math.max(1, categories.length);
  const step = plot.width / count;
  categories.forEach((label, index) => {
    if (!label) return;
    const node = textNode(label, labelSize, '#64748B');
    node.position({ x: plot.x + step * index, y: bottom + TICK_LENGTH + 5 });
    node.width(step);
    node.align('center');
    group.add(node);
  });
}

function addTitle(group: Konva.Group, element: ChartElement, width: number): void {
  const title = element.title?.trim();
  if (!title) return;
  // 模型存的是磅（来自源 pptx）；画布按 96dpi 换算成 px，缺省沿用原来的 15px
  const points = element.options?.titleFontSize;
  const size = points && points > 0 ? Math.max(10, Math.round((points * 4) / 3)) : 15;
  const node = textNode(title, size, '#0F172A');
  node.position({ x: 0, y: 2 });
  node.width(width);
  node.align('center');
  node.fontStyle('bold');
  group.add(node);
}

/**
 * 图例：按 `c:legendPos` 放在上/下（一行横排）或左/右（一列竖排）。
 * 横排的基线就是 box.y；竖排的 box.y 是整列的垂直中心。
 */
function addLegend(
  group: Konva.Group,
  element: ChartElement,
  palette: string[],
  box: LegendBox,
): void {
  const swatch = 10;
  const gap = 14;
  /** 13px 的 Arial 平均字宽约 7.2，用于估算图例总宽 */
  const charWidth = 7.2;
  const items = element.series.map((series, index) => ({
    name: series.name || `Series ${index + 1}`,
    color: palette[index % palette.length],
  }));
  if (box.position === 'l' || box.position === 'r') {
    const lineHeight = 18;
    const totalHeight = items.length * lineHeight;
    let y = box.y - totalHeight / 2;
    for (const item of items) {
      group.add(
        new Konva.Rect({
          x: box.x,
          y,
          width: swatch,
          height: swatch,
          fill: item.color,
          listening: false,
        }),
      );
      const label = textNode(item.name, LEGEND_SIZE, '#475569');
      label.position({ x: box.x + swatch + 4, y: y - 2 });
      group.add(label);
      y += lineHeight;
    }
    return;
  }
  const total = items.reduce(
    (sum, item) => sum + swatch + 4 + item.name.length * charWidth + gap,
    0,
  );
  let cursor = Math.max(0, (box.width - total) / 2);
  for (const item of items) {
    group.add(
      new Konva.Rect({
        x: cursor,
        y: box.y,
        width: swatch,
        height: swatch,
        fill: item.color,
        listening: false,
      }),
    );
    const label = textNode(item.name, LEGEND_SIZE, '#475569');
    label.position({ x: cursor + swatch + 4, y: box.y - 2 });
    group.add(label);
    cursor += swatch + 4 + item.name.length * charWidth + gap;
  }
}

/* ------------------------------ Chart kinds ------------------------------ */

function addBars(group: Konva.Group, element: ChartElement, plot: Plot, palette: string[]): void {
  const categories = element.categories.length > 0 ? element.categories : [''];
  const stacked = element.chartType === 'barStacked' || element.chartType === 'barPercent';
  const percent = element.chartType === 'barPercent';
  const seriesCount = Math.max(1, element.series.length);
  const labelSize = dataLabelSizeOf(element);
  const slot = plot.width / categories.length;
  const groupWidth = slot * 0.68;
  const barWidth = stacked ? groupWidth : groupWidth / seriesCount;

  const totals = categories.map((_, index) =>
    element.series.reduce((sum, series) => sum + (series.values[index] ?? 0), 0),
  );
  const scale: ChartAxisScale = percent
    ? { max: 100, step: 20, divisions: 5 }
    : chartAxisScale(
        Math.max(0, ...element.series.flatMap((series) => series.values.map(Math.abs))),
      );
  const max = scale.max;

  addGridLines(group, plot, element.options?.gridLines !== false, scale.divisions);
  // 类别轴的刻度落在两个柱子之间的分界上（PowerPoint crossBetween="between" 的表现）
  const tickXs = Array.from({ length: categories.length + 1 }, (_, index) => plot.x + slot * index);
  addCategoryGridLines(group, plot, tickXs, Boolean(element.options?.catGridLines));

  categories.forEach((_, categoryIndex) => {
    const baseX = plot.x + slot * categoryIndex + (slot - groupWidth) / 2;
    let stackCursor = 0;
    element.series.forEach((series, seriesIndex) => {
      const raw = series.values[categoryIndex] ?? 0;
      const value = percent ? (totals[categoryIndex] ? raw : 0) : raw;
      const height = Math.max(0, (Math.abs(value) / max) * plot.height);
      const x = stacked ? baseX : baseX + barWidth * seriesIndex;
      const y = stacked
        ? plot.y + plot.height - stackCursor - height
        : plot.y + plot.height - height;
      group.add(
        new Konva.Rect({
          x,
          y,
          width: Math.max(1, barWidth - 1),
          height,
          fill: palette[seriesIndex % palette.length],
          listening: false,
        }),
      );
      if (element.options?.dataLabels) {
        // PowerPoint 的默认位置：簇状柱形/条形是"轴外侧"（柱子上方），堆叠段则是"居中"
        const position = element.options.dataLabelPosition ?? (stacked ? 'ctr' : 'outEnd');
        if (position !== 'ctr' || height > labelSize) {
          const label = textNode(
            percent && totals[categoryIndex]
              ? `${Math.round((raw / totals[categoryIndex]) * 100)}%`
              : formatNumber(raw),
            labelSize,
            '#334155',
          );
          const labelY =
            position === 'outEnd'
              ? y - labelSize - 4
              : position === 'inEnd'
                ? y + 3
                : y + height / 2 - labelSize / 2;
          label.position({ x: x - 6, y: labelY });
          label.width(barWidth + 12);
          label.align('center');
          group.add(label);
        }
      }
      if (stacked) stackCursor += height;
    });
  });

  addValueAxis(group, plot, scale, axisSizeOf(element));
  addCategoryAxis(group, plot, categories, tickXs, axisSizeOf(element));
}

function addLines(
  group: Konva.Group,
  element: ChartElement,
  plot: Plot,
  palette: string[],
  area: boolean,
): void {
  const categories = element.categories.length > 0 ? element.categories : [''];
  const scale = chartAxisScale(
    Math.max(0, ...element.series.flatMap((series) => series.values.map(Math.abs))),
  );
  const max = scale.max;
  const step = categories.length > 1 ? plot.width / (categories.length - 1) : plot.width;
  const labelSize = dataLabelSizeOf(element);

  addGridLines(group, plot, element.options?.gridLines !== false, scale.divisions);
  const tickXs = categories.map((_, index) => plot.x + step * index);
  addCategoryGridLines(group, plot, tickXs, Boolean(element.options?.catGridLines));

  element.series.forEach((series, index) => {
    const color = palette[index % palette.length];
    const points: number[] = [];
    series.values.forEach((value, valueIndex) => {
      points.push(
        plot.x + step * valueIndex,
        plot.y + plot.height - (Math.abs(value) / max) * plot.height,
      );
    });
    if (area && points.length >= 4) {
      group.add(
        new Konva.Line({
          points: [
            ...points.slice(0, 2),
            ...points,
            plot.x + step * (series.values.length - 1),
            plot.y + plot.height,
            points[0],
            plot.y + plot.height,
          ],
          closed: true,
          fill: color,
          opacity: 0.18,
          listening: false,
        }),
      );
    }
    group.add(
      new Konva.Line({
        points,
        stroke: color,
        strokeWidth: 2.5,
        lineCap: 'round',
        lineJoin: 'round',
        listening: false,
      }),
    );
    series.values.forEach((value, valueIndex) => {
      const x = plot.x + step * valueIndex;
      const y = plot.y + plot.height - (Math.abs(value) / max) * plot.height;
      group.add(
        new Konva.Circle({ x, y, radius: 3.5, fill: '#FFFFFF', stroke: color, strokeWidth: 2 }),
      );
      if (element.options?.dataLabels) {
        // 折线图默认把数值放在标记点上方（PowerPoint 的 outEnd）
        const centered = element.options.dataLabelPosition === 'ctr';
        const label = textNode(formatNumber(value), labelSize, '#334155');
        label.position({
          // 首尾的标签不要压到坐标轴上
          x: Math.min(Math.max(x - 24, plot.x), plot.x + plot.width - 48),
          y: centered ? y - labelSize / 2 : y - labelSize - 5,
        });
        label.width(48);
        label.align('center');
        group.add(label);
      }
    });
  });

  addValueAxis(group, plot, scale, axisSizeOf(element));
  addCategoryAxis(group, plot, categories, tickXs, axisSizeOf(element));
}

function addPie(
  group: Konva.Group,
  element: ChartElement,
  plot: Plot,
  palette: string[],
  doughnut: boolean,
): void {
  const series = element.series[0];
  const values = series?.values.filter((value) => value > 0) ?? [];
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return;
  const radius = Math.max(8, Math.min(plot.width, plot.height) / 2);
  const cx = plot.x + plot.width / 2;
  const cy = plot.y + plot.height / 2;
  const inner = doughnut ? radius * 0.55 : 0;
  let angle = -90;

  values.forEach((value, index) => {
    const sweep = (value / total) * 360;
    const wedge = new Konva.Arc({
      x: cx,
      y: cy,
      innerRadius: inner,
      outerRadius: radius,
      angle: sweep,
      rotation: angle,
      fill: palette[index % palette.length],
      stroke: '#FFFFFF',
      strokeWidth: 1.5,
      listening: false,
    });
    group.add(wedge);
    if (element.options?.dataLabels) {
      const mid = ((angle + sweep / 2) * Math.PI) / 180;
      const labelRadius = (radius + inner) / 2;
      const label = textNode(`${Math.round((value / total) * 100)}%`, 11, '#FFFFFF');
      label.position({
        x: cx + Math.cos(mid) * labelRadius - 14,
        y: cy + Math.sin(mid) * labelRadius - 7,
      });
      label.width(28);
      label.align('center');
      group.add(label);
    }
    angle += sweep;
  });

  // No category axis: category names are labeled in the legend below
  if (element.options?.legend !== false) {
    const names = element.categories.map((name, index) => `${name || `Item ${index + 1}`}`);
    names.forEach((name, index) => {
      const y = plot.y + plot.height + 2;
      const swatch = new Konva.Rect({
        x: plot.x + (plot.width / Math.max(1, names.length)) * index,
        y,
        width: 8,
        height: 8,
        fill: palette[index % palette.length],
        listening: false,
      });
      group.add(swatch);
      const label = textNode(name, 10, '#475569');
      label.position({ x: swatch.x() + 11, y: y - 2 });
      group.add(label);
    });
  }
}

function addScatter(
  group: Konva.Group,
  element: ChartElement,
  plot: Plot,
  palette: string[],
): void {
  const scale = chartAxisScale(
    Math.max(0, ...element.series.flatMap((series) => series.values.map(Math.abs))),
  );
  const max = scale.max;
  const count = Math.max(1, element.categories.length);
  const step = plot.width / Math.max(1, count - 1 || 1);
  addGridLines(group, plot, element.options?.gridLines !== false, scale.divisions);
  const tickXs = element.categories.map((_, index) => plot.x + step * index);
  addCategoryGridLines(group, plot, tickXs, Boolean(element.options?.catGridLines));
  element.series.forEach((series, index) => {
    const color = palette[index % palette.length];
    series.values.forEach((value, valueIndex) => {
      const x = plot.x + step * valueIndex;
      const y = plot.y + plot.height - (Math.abs(value) / max) * plot.height;
      group.add(
        new Konva.Circle({ x, y, radius: 4.5, fill: color, opacity: 0.85, listening: false }),
      );
    });
  });
  addValueAxis(group, plot, scale, axisSizeOf(element));
  addCategoryAxis(group, plot, element.categories, tickXs, axisSizeOf(element));
}

function addRadar(group: Konva.Group, element: ChartElement, plot: Plot, palette: string[]): void {
  const axes = Math.max(3, element.categories.length);
  const max = niceMax(element.series.flatMap((series) => series.values));
  const radius = Math.max(10, Math.min(plot.width, plot.height) / 2 - 14);
  const cx = plot.x + plot.width / 2;
  const cy = plot.y + plot.height / 2;
  const pointAt = (index: number, ratio: number) => {
    const angle = (Math.PI * 2 * index) / axes - Math.PI / 2;
    return { x: cx + Math.cos(angle) * radius * ratio, y: cy + Math.sin(angle) * radius * ratio };
  };

  for (let ring = 1; ring <= 4; ring += 1) {
    const ratio = ring / 4;
    const points: number[] = [];
    for (let i = 0; i < axes; i += 1) {
      const p = pointAt(i, ratio);
      points.push(p.x, p.y);
    }
    group.add(
      new Konva.Line({
        points,
        closed: true,
        stroke: '#E2E8F0',
        strokeWidth: 1,
        listening: false,
      }),
    );
  }
  for (let i = 0; i < axes; i += 1) {
    const p = pointAt(i, 1);
    group.add(
      new Konva.Line({
        points: [cx, cy, p.x, p.y],
        stroke: '#E2E8F0',
        strokeWidth: 1,
        listening: false,
      }),
    );
    const label = textNode(element.categories[i] ?? '', 11, '#64748B');
    label.position({ x: p.x - 24, y: p.y - 7 });
    label.width(48);
    label.align('center');
    group.add(label);
  }

  element.series.forEach((series, index) => {
    const points: number[] = [];
    for (let i = 0; i < axes; i += 1) {
      const p = pointAt(i, Math.min(1, Math.abs(series.values[i] ?? 0) / max));
      points.push(p.x, p.y);
    }
    group.add(
      new Konva.Line({
        points,
        closed: true,
        stroke: palette[index % palette.length],
        strokeWidth: 2,
        fill: palette[index % palette.length],
        opacity: 0.5,
        listening: false,
      }),
    );
  });
}

/** Chart element → Konva.Group (local coordinates 0,0 → width,height) */
export function createChartNode(element: ChartElement): Konva.Group {
  const group = new Konva.Group({ listening: false });
  const { plot, palette, showLegend, legend } = layout(element);

  addTitle(group, element, element.width);

  if (element.series.length === 0 || element.categories.length === 0) {
    const empty = textNode('（无数据）', 13, '#94A3B8');
    empty.position({ x: 0, y: plot.y + plot.height / 2 - 8 });
    empty.width(element.width);
    empty.align('center');
    group.add(empty);
    return group;
  }

  switch (element.chartType) {
    case 'bar':
    case 'barStacked':
    case 'barPercent':
      addBars(group, element, plot, palette);
      break;
    case 'line':
      addLines(group, element, plot, palette, false);
      break;
    case 'area':
      addLines(group, element, plot, palette, true);
      break;
    case 'pie':
      addPie(group, element, plot, palette, false);
      break;
    case 'doughnut':
      addPie(group, element, plot, palette, true);
      break;
    case 'scatter':
      addScatter(group, element, plot, palette);
      break;
    case 'radar':
      addRadar(group, element, plot, palette);
      break;
    default:
      addBars(group, element, plot, palette);
      break;
  }

  if (showLegend && legend) addLegend(group, element, palette, legend);
  return group;
}

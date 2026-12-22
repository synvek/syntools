import { createElement, type ReactNode } from 'react';
import { RibbonIcon } from '@/core/components/ribbon/ribbonIcons';
import type { LayoutDensity, LayoutDirection } from './layout';
import {
  EDGE_RELATION_PRESETS,
  type EdgeArrow,
  type EdgeDash,
  type EdgeJumpStyle,
  type EdgeType,
  type FlowEdgeStyle,
  type GridStyle,
  type WheelMode,
} from './model/types';

/**
 * Mini pictograms for the flowchart ribbon combo boxes.
 *
 * Text-only lists made users guess what "平滑折线" or "点阵" looks like; each option therefore carries
 * a small SVG sample drawn with `currentColor`, so it follows light / dark themes and stays
 * decorative (`aria-hidden`) while the option label remains the accessible name.
 */

type Attrs = Record<string, string | number | undefined>;

const LINE_VIEW = '0 0 24 16';
const BOX_VIEW = '0 0 16 16';
const LINE_CLASS = 'h-4 w-5 shrink-0';
const BOX_CLASS = 'h-4 w-4 shrink-0';

function lineSvg(children: ReactNode[], attrs: Attrs = {}): ReactNode {
  return createElement(
    'svg',
    {
      viewBox: LINE_VIEW,
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.4,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      className: LINE_CLASS,
      'aria-hidden': true,
      ...attrs,
    },
    ...children,
  );
}

function boxSvg(children: ReactNode[], attrs: Attrs = {}): ReactNode {
  return createElement(
    'svg',
    {
      viewBox: BOX_VIEW,
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.4,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      className: BOX_CLASS,
      'aria-hidden': true,
      ...attrs,
    },
    ...children,
  );
}

const p = (d: string, attrs: Attrs = {}): ReactNode => createElement('path', { d, ...attrs });
const ln = (x1: number, y1: number, x2: number, y2: number, attrs: Attrs = {}): ReactNode =>
  createElement('line', { x1, y1, x2, y2, ...attrs });
const rc = (
  x: number,
  y: number,
  width: number,
  height: number,
  rx = 1,
  attrs: Attrs = {},
): ReactNode => createElement('rect', { x, y, width, height, rx, ...attrs });
const ci = (cx: number, cy: number, r: number, attrs: Attrs = {}): ReactNode =>
  createElement('circle', { cx, cy, r, ...attrs });
const pg = (points: string, attrs: Attrs = {}): ReactNode =>
  createElement('polygon', { points, ...attrs });
const pl = (points: string, attrs: Attrs = {}): ReactNode =>
  createElement('polyline', { points, ...attrs });

/** Mirrors a right-edge glyph around x = 12 so it points inward from the left end */
const mirrored = (node: ReactNode): ReactNode =>
  createElement('g', { transform: 'translate(24 0) scale(-1 1)' }, node);

/** Layout direction: flow arrow with source / target blocks */
export function layoutDirectionVisual(direction: LayoutDirection): ReactNode {
  switch (direction) {
    case 'BT':
      return lineSvg([rc(8, 11.5, 8, 3.5, 1), p('M12 11V3'), pl('9.5 5.5 12 3 14.5 5.5')]);
    case 'LR':
      return lineSvg([
        rc(1.5, 5.5, 4.5, 5, 1),
        p('M6.5 8h10'),
        pl('14 5.5 16.5 8 14 10.5'),
        rc(18, 5.5, 4.5, 5, 1),
      ]);
    case 'RL':
      return lineSvg([
        rc(18, 5.5, 4.5, 5, 1),
        p('M17.5 8h-10'),
        pl('10 5.5 7.5 8 10 10.5'),
        rc(1.5, 5.5, 4.5, 5, 1),
      ]);
    default:
      return lineSvg([rc(8, 1, 8, 3.5, 1), p('M12 5v8'), pl('9.5 10.5 12 13 14.5 10.5')]);
  }
}

/** Layout density: three nodes spaced tight / normal / loose */
export function layoutDensityVisual(density: LayoutDensity): ReactNode {
  const xs =
    density === 'compact'
      ? [4.5, 10, 15.5]
      : density === 'loose'
        ? [1.5, 10, 18.5]
        : [2.75, 10, 17.25];
  return lineSvg(xs.map((x) => rc(x, 3, 4, 10, 1, { fill: 'currentColor', fillOpacity: 0.18 })));
}

/** Connector routing: straight / rounded elbow / right-angle elbow / curve */
export function edgeTypeVisual(type: EdgeType): ReactNode {
  switch (type) {
    case 'straight':
      return lineSvg([ln(2, 8, 22, 8), pl('19 5.5 22 8 19 10.5')]);
    case 'step':
      return lineSvg([p('M2 11.5 H11 V4.5 H22'), pl('19 2 22 4.5 19 7')]);
    case 'bezier':
      return lineSvg([p('M2 11.5 C7 11.5 7 4.5 12 4.5 S17 4.5 22 4.5'), pl('19 2 22 4.5 19 7')]);
    default:
      return lineSvg([
        p('M2 11.5 H8 C10.5 11.5 11.5 10.5 11.5 8 C11.5 5.5 12.5 4.5 15 4.5 H22'),
        pl('19 2 22 4.5 19 7'),
      ]);
  }
}

/** Stroke width: line sample whose thickness tracks the numeric value */
export function strokeWidthVisual(value: string): ReactNode {
  const amount = Number(value) || 1;
  const width = Math.max(1, Math.min(6, amount * 0.7));
  return lineSvg([ln(3, 8, 21, 8, { strokeWidth: width })]);
}

function dashAttrs(dash?: EdgeDash): Attrs {
  switch (dash) {
    case 'dashed':
      return { strokeDasharray: '4 3' };
    case 'dotted':
      return { strokeDasharray: '0.5 3', strokeLinecap: 'round' };
    case 'dashdot':
      return { strokeDasharray: '5 2 1 2' };
    case 'sketchDashed':
      return { strokeDasharray: '3 2' };
    default:
      return {};
  }
}

/** Line style: solid / dashed / dotted / dash-dot / hand-drawn variants */
export function edgeDashVisual(dash: EdgeDash): ReactNode {
  if (dash === 'sketch' || dash === 'sketchDashed') {
    const attrs = dashAttrs(dash);
    return lineSvg([
      p('M2 8.5 C5 6.5 8 9.5 11 8 S16 6.5 21.5 8.5', attrs),
      p('M3 10 C7 8.8 12 10.4 20 9', { ...attrs, strokeOpacity: 0.55 }),
    ]);
  }
  return lineSvg([ln(2, 8, 22, 8, dashAttrs(dash))]);
}

/** Jump style: a crossing without a bridge versus an arc bridging the other edge */
export function edgeJumpVisual(style: EdgeJumpStyle): ReactNode {
  const crossing = ln(12, 2, 12, 14, { strokeOpacity: 0.4, strokeDasharray: '2 2' });
  if (style === 'arc') {
    return lineSvg([crossing, p('M2 10 H8.5 Q12 3 15.5 10 H22')]);
  }
  return lineSvg([crossing, ln(2, 10, 22, 10)]);
}

/** Arrowhead-only glyph with its tip at x = 22, y = 8 (mirrored for the start side) */
function arrowMarker(type: EdgeArrow): ReactNode {
  switch (type) {
    case 'arrowclosed':
      return pg('22,8 16.5,5 16.5,11', { fill: 'currentColor' });
    case 'arrow':
      return pl('17,5.2 21.5,8 17,10.8');
    case 'circle':
      return ci(19.3, 8, 2.5);
    case 'diamond':
      return pg('22,8 19,5.3 16,8 19,10.7', { fill: 'currentColor' });
    case 'diamondHollow':
      return pg('22,8 19,5.3 16,8 19,10.7');
    case 'triangle':
      return pg('22,8 17,5 17,11');
    case 'square':
      return rc(17.5, 5.5, 5, 5, 0.8, { fill: 'currentColor' });
    case 'bar':
      return ln(21, 3, 21, 13, { strokeWidth: 2.2 });
    default:
      return null;
  }
}

/** Start / end arrowhead preview on a short line segment */
export function edgeArrowVisual(type: EdgeArrow, side: 'start' | 'end'): ReactNode {
  if (type === 'none') return lineSvg([ln(2, 8, 22, 8)]);
  const marker = arrowMarker(type);
  const tipX = type === 'bar' ? 21 : 17.5;
  if (side === 'start') {
    return lineSvg([mirrored(marker), ln(24 - tipX, 8, 22, 8)]);
  }
  return lineSvg([ln(2, 8, tipX, 8), marker]);
}

function relationPatchVisual(patch: Partial<FlowEdgeStyle>): ReactNode {
  const startArrow = patch.startArrow ?? 'none';
  const endArrow = patch.endArrow ?? 'none';
  const hasStart = startArrow !== 'none';
  const hasEnd = endArrow !== 'none';
  const attrs = dashAttrs(patch.dash);
  const segment =
    hasStart && hasEnd ? [6.5, 17.5] : hasStart ? [6.5, 22] : hasEnd ? [2, 17.5] : [2, 22];
  const children: ReactNode[] = [ln(segment[0]!, 8, segment[1]!, 8, attrs)];
  if (hasStart) children.push(mirrored(arrowMarker(startArrow)));
  if (hasEnd) children.push(arrowMarker(endArrow));
  return lineSvg(children);
}

/** UML relation preset preview built from the preset's own line / arrow patch */
export function relationPresetVisual(id: string): ReactNode {
  const preset = EDGE_RELATION_PRESETS.find((item) => item.id === id) ?? EDGE_RELATION_PRESETS[0];
  return preset ? relationPatchVisual(preset.patch) : null;
}

/** Grid style swatch: dots / lines / crosses / no pattern */
export function gridStyleVisual(style: GridStyle): ReactNode {
  switch (style) {
    case 'dots': {
      const dots: ReactNode[] = [];
      for (const x of [3.5, 8, 12.5]) {
        for (const y of [3.5, 8, 12.5]) {
          dots.push(ci(x, y, 1, { fill: 'currentColor', stroke: 'none' }));
        }
      }
      return boxSvg(dots);
    }
    case 'lines': {
      const lines: ReactNode[] = [];
      for (const v of [4, 8, 12]) {
        lines.push(ln(v, 2, v, 14), ln(2, v, 14, v));
      }
      return boxSvg(lines, { strokeWidth: 1 });
    }
    case 'cross': {
      const crosses: ReactNode[] = [];
      for (const x of [4.5, 11.5]) {
        for (const y of [4.5, 11.5]) {
          crosses.push(ln(x - 2, y, x + 2, y), ln(x, y - 2, x, y + 2));
        }
      }
      return boxSvg(crosses, { strokeWidth: 1.2 });
    }
    default:
      return boxSvg([rc(2, 2, 12, 12, 2, { strokeOpacity: 0.35 })], { strokeWidth: 1.2 });
  }
}

/** Grid snap size: grid lines tighten or open up with the chosen pixel step */
export function gridSizeVisual(value: string): ReactNode {
  const size = Number(value) || 20;
  const step = size <= 5 ? 3 : size <= 10 ? 4 : size <= 20 ? 5.5 : 7;
  const lines: ReactNode[] = [];
  for (let x = 4; x <= 12.5; x += step) lines.push(ln(x, 2, x, 14));
  for (let y = 4; y <= 12.5; y += step) lines.push(ln(2, y, 14, y));
  return boxSvg(lines, { strokeWidth: 1.1 });
}

/** Alignment threshold: one block snapped to the guide, one hovering inside the tolerance */
export function alignToleranceVisual(value: string): ReactNode {
  const tolerance = Number(value) || 6;
  const offset = Math.min(5, Math.max(1, Math.round(tolerance / 2)));
  return boxSvg([
    ln(7, 2, 7, 14, { strokeDasharray: '2 2', strokeOpacity: 0.45 }),
    rc(7 + offset, 3.5, 5.5, 3.5, 1, { fill: 'currentColor', fillOpacity: 0.18 }),
    rc(7, 9, 5.5, 3.5, 1, { fill: 'currentColor', fillOpacity: 0.35 }),
  ]);
}

/** Font size: a single glyph sized by the chosen px value (clamped to keep the row legible) */
export function fontSizeVisual(value: string): ReactNode {
  const size = Number(value);
  const px = Number.isFinite(size) && size > 0 ? Math.min(16, Math.max(9, Math.round(size))) : 12;
  return createElement(
    'span',
    {
      className: 'inline-flex w-4 items-center justify-center font-medium leading-none',
      style: { fontSize: px },
      'aria-hidden': 'true',
    },
    'A',
  );
}

/** Paper size: page outline matching the chosen orientation / scale */
export function paperVisual(id: string): ReactNode {
  switch (id) {
    case 'none':
      return boxSvg([rc(2, 2, 12, 12, 2, { strokeDasharray: '2 2', strokeOpacity: 0.55 })]);
    case 'a4l':
      return boxSvg([rc(2.5, 4, 11, 8, 1)]);
    case 'a3l':
      return boxSvg([rc(1.5, 3, 13, 10, 1)]);
    case 'letterl':
      return boxSvg([rc(2, 3.5, 12, 9, 1)]);
    case 'a4p':
      return boxSvg([rc(4.5, 1.5, 7, 13, 1)]);
    case 'letterp':
      return boxSvg([rc(3.5, 1.5, 9, 13, 1)]);
    default:
      return boxSvg([
        rc(3.5, 1.5, 9, 13, 1),
        rc(1.5, 4, 2.5, 2.5, 0.5, { fill: 'currentColor', stroke: 'none' }),
        rc(12, 4, 2.5, 2.5, 0.5, { fill: 'currentColor', stroke: 'none' }),
        rc(1.5, 9.5, 2.5, 2.5, 0.5, { fill: 'currentColor', stroke: 'none' }),
        rc(12, 9.5, 2.5, 2.5, 0.5, { fill: 'currentColor', stroke: 'none' }),
      ]);
  }
}

/** Canvas background: colour chip, or a checkerboard for transparent */
export function canvasBackgroundVisual(value: string): ReactNode {
  if (value === 'transparent') {
    return boxSvg(
      [
        rc(2, 2, 6, 6, 0, { fill: '#ffffff', stroke: 'none' }),
        rc(8, 2, 6, 6, 0, { fill: '#cbd5e1', stroke: 'none' }),
        rc(2, 8, 6, 6, 0, { fill: '#cbd5e1', stroke: 'none' }),
        rc(8, 8, 6, 6, 0, { fill: '#ffffff', stroke: 'none' }),
        rc(2, 2, 12, 12, 2, { strokeOpacity: 0.4 }),
      ],
      { strokeWidth: 1.2 },
    );
  }
  return boxSvg([rc(2, 2, 12, 12, 2, { fill: value, strokeOpacity: 0.35 })], { strokeWidth: 1.2 });
}

/** Wheel behaviour: hand for panning, magnifier for zooming */
export function wheelModeVisual(mode: WheelMode): ReactNode {
  return createElement(
    'span',
    {
      className: 'flex h-4 w-4 shrink-0 items-center justify-center',
      'aria-hidden': true,
    },
    createElement(RibbonIcon, {
      name: mode === 'zoom' ? 'zoomIn' : 'hand',
      className: 'h-3.5 w-3.5',
    }),
  );
}

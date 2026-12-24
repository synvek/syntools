import type { ShapeDef } from './index';

/** D-shaped delay symbol: flat left edge, semicircular right edge */
function delayPath(w: number, h: number): string {
  const rx = Math.min(h / 2, w / 2);
  return `M0,0 H${w - rx} A${rx},${h / 2} 0 0 1 ${w - rx},${h} H0 Z`;
}

/** Heart outline (cubic bezier approximation) */
function heartPath(w: number, h: number): string {
  return (
    `M${w / 2},${h * 0.92} ` +
    `C${w * 0.08},${h * 0.64} ${w * 0.02},${h * 0.3} ${w * 0.24},${h * 0.14} ` +
    `C${w * 0.38},${h * 0.04} ${w * 0.5},${h * 0.12} ${w / 2},${h * 0.26} ` +
    `C${w * 0.5},${h * 0.12} ${w * 0.62},${h * 0.04} ${w * 0.76},${h * 0.14} ` +
    `C${w * 0.98},${h * 0.3} ${w * 0.92},${h * 0.64} ${w / 2},${h * 0.92} Z`
  );
}

/** Tag: rectangle with a pointed right end */
function tagPath(w: number, h: number): string {
  const notch = Math.min(w * 0.35, h * 0.4);
  return `M0,0 H${w - notch} L${w},${h / 2} L${w - notch},${h} H0 Z`;
}

const ARROW_DEFAULT_STYLE = { fill: '#E2E8F0', stroke: '#475569' };

/** Generic shapes: base outlines used by every diagram type, listed first in the category */
export const GENERAL_SHAPES: ShapeDef[] = [
  {
    kind: 'text',
    category: 'general',
    draw: 'text',
    size: { width: 120, height: 40 },
    defaultStyle: { fill: 'transparent', stroke: 'transparent', textColor: '#0F172A' },
    defaultLabel: 'Text',
  },
  { kind: 'rect', category: 'general', draw: 'rect', size: { width: 150, height: 64 } },
  { kind: 'roundRect', category: 'general', draw: 'roundRect', size: { width: 150, height: 64 } },
  { kind: 'ellipse', category: 'general', draw: 'ellipse', size: { width: 140, height: 90 } },
  { kind: 'diamond', category: 'general', draw: 'diamond', size: { width: 140, height: 90 } },
  {
    kind: 'parallelogram',
    category: 'general',
    draw: 'parallelogram',
    size: { width: 150, height: 64 },
  },
  { kind: 'trapezoid', category: 'general', draw: 'trapezoid', size: { width: 150, height: 64 } },
  { kind: 'hexagon', category: 'general', draw: 'hexagon', size: { width: 170, height: 64 } },
  { kind: 'cylinder', category: 'general', draw: 'cylinder', size: { width: 130, height: 80 } },
  {
    kind: 'note',
    category: 'general',
    draw: 'note',
    size: { width: 150, height: 90 },
    defaultStyle: { fill: '#FEF3C7', stroke: '#B45309' },
  },
  { kind: 'triangle', category: 'general', draw: 'triangle', size: { width: 150, height: 120 } },
  {
    kind: 'star',
    category: 'general',
    draw: 'star',
    size: { width: 150, height: 140 },
    defaultStyle: { fill: '#FEF3C7', stroke: '#D97706' },
  },
  { kind: 'pentagon', category: 'general', draw: 'pentagon', size: { width: 150, height: 130 } },
  { kind: 'octagon', category: 'general', draw: 'octagon', size: { width: 150, height: 130 } },
  {
    kind: 'chevron',
    category: 'general',
    draw: 'chevron',
    size: { width: 150, height: 90 },
    defaultStyle: { fill: '#DBEAFE', stroke: '#2563EB' },
  },
  { kind: 'card', category: 'general', draw: 'card', size: { width: 160, height: 100 } },
  { kind: 'callout', category: 'general', draw: 'callout', size: { width: 170, height: 110 } },
  {
    kind: 'cloud',
    category: 'general',
    draw: 'cloud',
    size: { width: 170, height: 110 },
    defaultStyle: { fill: '#E0F2FE', stroke: '#0284C7' },
  },
  {
    kind: 'cross',
    category: 'general',
    draw: 'cross',
    size: { width: 120, height: 120 },
    defaultStyle: { fill: '#FEE2E2', stroke: '#DC2626' },
  },
  {
    kind: 'plus',
    category: 'general',
    draw: 'plus',
    size: { width: 120, height: 120 },
    defaultStyle: { fill: '#DCFCE7', stroke: '#16A34A' },
  },
  {
    kind: 'flag',
    category: 'general',
    draw: 'flag',
    size: { width: 120, height: 150 },
    defaultStyle: { fill: '#FEE2E2', stroke: '#DC2626' },
  },
  {
    kind: 'lightning',
    category: 'general',
    draw: 'lightning',
    size: { width: 110, height: 140 },
    defaultStyle: { fill: '#FEF9C3', stroke: '#CA8A04' },
  },
  {
    kind: 'arrow',
    category: 'general',
    draw: 'arrow',
    size: { width: 170, height: 80 },
    defaultStyle: { fill: '#E2E8F0', stroke: '#475569' },
  },
  { kind: 'bracket', category: 'general', draw: 'bracket', size: { width: 90, height: 140 } },
  {
    kind: 'line',
    category: 'general',
    draw: 'line',
    size: { width: 160, height: 40 },
    defaultStyle: { fill: 'transparent', stroke: '#475569' },
  },
  {
    kind: 'arrowLine',
    category: 'general',
    draw: 'line',
    decor: 'arrowHead',
    size: { width: 160, height: 40 },
    defaultStyle: { fill: 'transparent', stroke: '#475569' },
  },
  { kind: 'circle', category: 'general', draw: 'circle', size: { width: 110, height: 110 } },
  {
    kind: 'delay',
    category: 'general',
    draw: 'path',
    size: { width: 150, height: 70 },
    path: delayPath,
  },
  {
    kind: 'heart',
    category: 'general',
    draw: 'path',
    size: { width: 120, height: 110 },
    path: heartPath,
    defaultStyle: { fill: '#FCE7F3', stroke: '#DB2777' },
  },
  {
    kind: 'tag',
    category: 'general',
    draw: 'path',
    size: { width: 140, height: 60 },
    path: tagPath,
  },
  {
    kind: 'arrowLeft',
    category: 'general',
    draw: 'arrowLeft',
    size: { width: 170, height: 80 },
    defaultStyle: ARROW_DEFAULT_STYLE,
  },
  {
    kind: 'arrowUp',
    category: 'general',
    draw: 'arrowUp',
    size: { width: 80, height: 160 },
    defaultStyle: ARROW_DEFAULT_STYLE,
  },
  {
    kind: 'arrowDown',
    category: 'general',
    draw: 'arrowDown',
    size: { width: 80, height: 160 },
    defaultStyle: ARROW_DEFAULT_STYLE,
  },
  {
    kind: 'arrowLeftRight',
    category: 'general',
    draw: 'arrowLeftRight',
    size: { width: 200, height: 80 },
    defaultStyle: ARROW_DEFAULT_STYLE,
  },
  {
    kind: 'arrowUpDown',
    category: 'general',
    draw: 'arrowUpDown',
    size: { width: 80, height: 180 },
    defaultStyle: ARROW_DEFAULT_STYLE,
  },
  {
    kind: 'arrowRotateLeft',
    category: 'general',
    draw: 'arrowRotateLeft',
    size: { width: 120, height: 120 },
    defaultStyle: ARROW_DEFAULT_STYLE,
  },
  {
    kind: 'arrowRotateRight',
    category: 'general',
    draw: 'arrowRotateRight',
    size: { width: 120, height: 120 },
    defaultStyle: ARROW_DEFAULT_STYLE,
  },
  {
    kind: 'arrowTurnLeft',
    category: 'general',
    draw: 'arrowTurnLeft',
    size: { width: 150, height: 120 },
    defaultStyle: ARROW_DEFAULT_STYLE,
  },
  {
    kind: 'arrowTurnRight',
    category: 'general',
    draw: 'arrowTurnRight',
    size: { width: 150, height: 120 },
    defaultStyle: ARROW_DEFAULT_STYLE,
  },
];

/**
 * Outline-aware connection anchors for flowchart shapes.
 *
 * Historically the 8 edge anchors sat at fixed percentages of the bounding box (25% / 50% / 75% along each side),
 * which only matches rectangular shapes; for diamonds, ellipses, polygons, paths, etc. edges then ended in empty space
 * outside the outline ("open" connectors). This module derives the real outline of a shape from the same shape catalog
 * and shape parameters used by the renderer, then projects each nominal anchor onto that outline.
 *
 * Convention: pure functions (no DOM / React), safe for unit tests and the logic layer.
 */

import type { FlowNodeStyle, ShapeKind } from './types';
import { paramGetterFor, shapeDefOf, type ParamGetter, type ShapeDef } from './shapes';
import { blockArrowPoints, rotateArrowPoints, turnArrowPoints } from './shapes/arrowGeometry';

export type AnchorSide = 't' | 'b' | 'l' | 'r';

export interface AnchorPoint {
  x: number;
  y: number;
}

/** The 8 free anchors (kept in sync with HANDLES in ShapeNode): nominal bounding-box position + outward side */
export const HANDLE_NOMINAL: Record<string, { fx: number; fy: number; side: AnchorSide }> = {
  't-l': { fx: 0.25, fy: 0, side: 't' },
  t: { fx: 0.5, fy: 0, side: 't' },
  't-r': { fx: 0.75, fy: 0, side: 't' },
  'b-l': { fx: 0.25, fy: 1, side: 'b' },
  b: { fx: 0.5, fy: 1, side: 'b' },
  'b-r': { fx: 0.75, fy: 1, side: 'b' },
  l: { fx: 0, fy: 0.5, side: 'l' },
  r: { fx: 1, fy: 0.5, side: 'r' },
};

/** All anchor ids in stable order */
export const HANDLE_IDS = ['t-l', 't', 't-r', 'b-l', 'b', 'b-r', 'l', 'r'] as const;

/** Side an anchor id belongs to (undefined for unknown ids) */
export function handleSideOf(handleId: string): AnchorSide | undefined {
  return HANDLE_NOMINAL[handleId]?.side;
}

/* --------------------------- Outline representation --------------------------- */

interface Pt {
  x: number;
  y: number;
}

interface SubPath {
  pts: Pt[];
  closed: boolean;
}

interface ShapeGeometry {
  subpaths: SubPath[];
  /** Closed contours (filled regions), used for point-in-shape / ray exit */
  closed: SubPath[];
}

/* --------------------------- Geometry helpers --------------------------- */

function polygon(points: ReadonlyArray<readonly [number, number]>): SubPath {
  return { pts: points.map(([x, y]) => ({ x, y })), closed: true };
}

function roundedRect(w: number, h: number, radius: number): SubPath {
  const r = Math.max(0, Math.min(radius, Math.abs(w) / 2, Math.abs(h) / 2));
  if (r <= 0.01) {
    return polygon([
      [0, 0],
      [w, 0],
      [w, h],
      [0, h],
    ]);
  }
  const pts: Pt[] = [];
  const steps = 8;
  const corner = (cx: number, cy: number, start: number) => {
    for (let i = 1; i <= steps; i += 1) {
      const a = start + (Math.PI / 2) * (i / steps);
      pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
  };
  pts.push({ x: r, y: 0 }, { x: w - r, y: 0 });
  corner(w - r, r, -Math.PI / 2);
  pts.push({ x: w, y: h - r });
  corner(w - r, h - r, 0);
  pts.push({ x: r, y: h });
  corner(r, h - r, Math.PI / 2);
  pts.push({ x: 0, y: r });
  corner(r, r, Math.PI);
  return { pts, closed: true };
}

function ellipse(w: number, h: number, segments = 64): SubPath {
  const cx = w / 2;
  const cy = h / 2;
  const rx = w / 2;
  const ry = h / 2;
  const pts: Pt[] = [];
  for (let i = 0; i < segments; i += 1) {
    const a = (i / segments) * Math.PI * 2;
    pts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
  }
  return { pts, closed: true };
}

function regularPolygon(sides: number, w: number, h: number, rotDeg = -90): SubPath {
  const cx = w / 2;
  const cy = h / 2;
  const rx = w / 2 - 1;
  const ry = h / 2 - 1;
  const rot = (rotDeg * Math.PI) / 180;
  const pts: Pt[] = [];
  for (let i = 0; i < sides; i += 1) {
    const a = rot + (i * 2 * Math.PI) / sides;
    pts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
  }
  return { pts, closed: true };
}

function starPolygon(points: number, w: number, h: number, inner: number): SubPath {
  const cx = w / 2;
  const cy = h / 2;
  const rx = w / 2 - 1;
  const ry = h / 2 - 1;
  const rot = -Math.PI / 2;
  const pts: Pt[] = [];
  for (let i = 0; i < points * 2; i += 1) {
    const r = i % 2 === 0 ? 1 : inner;
    const a = rot + (i * Math.PI) / points;
    pts.push({ x: cx + rx * r * Math.cos(a), y: cy + ry * r * Math.sin(a) });
  }
  return { pts, closed: true };
}

function plusPoints(w: number, h: number, ratio: number): Array<[number, number]> {
  const wx = w * ratio;
  const hy = h * ratio;
  return [
    [wx, 0],
    [w - wx, 0],
    [w - wx, hy],
    [w, hy],
    [w, h - hy],
    [w - wx, h - hy],
    [w - wx, h],
    [wx, h],
    [wx, h - hy],
    [0, h - hy],
    [0, hy],
    [wx, hy],
  ];
}

/* --------------------------- SVG path parsing --------------------------- */

function tokenizePath(d: string): string[] {
  return d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? [];
}

function sampleCubic(out: Pt[], p0: Pt, p1: Pt, p2: Pt, p3: Pt, steps = 20): void {
  for (let i = 1; i <= steps; i += 1) {
    if (i === steps) {
      out.push({ x: p3.x, y: p3.y });
      break;
    }
    const t = i / steps;
    const mt = 1 - t;
    const a = mt * mt * mt;
    const b = 3 * mt * mt * t;
    const c = 3 * mt * t * t;
    const e = t * t * t;
    out.push({
      x: a * p0.x + b * p1.x + c * p2.x + e * p3.x,
      y: a * p0.y + b * p1.y + c * p2.y + e * p3.y,
    });
  }
}

function sampleQuad(out: Pt[], p0: Pt, p1: Pt, p2: Pt, steps = 16): void {
  for (let i = 1; i <= steps; i += 1) {
    if (i === steps) {
      out.push({ x: p2.x, y: p2.y });
      break;
    }
    const t = i / steps;
    const mt = 1 - t;
    out.push({
      x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
      y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
    });
  }
}

/** SVG elliptical arc endpoint parameterization → sampled points */
function sampleArc(
  out: Pt[],
  from: Pt,
  rxIn: number,
  ryIn: number,
  phiDeg: number,
  largeArc: boolean,
  sweep: boolean,
  to: Pt,
): void {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9 || (from.x === to.x && from.y === to.y)) {
    out.push({ x: to.x, y: to.y });
    return;
  }
  const phi = (phiDeg * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (from.x - to.x) / 2;
  const dy = (from.y - to.y) / 2;
  const x1p = cos * dx + sin * dy;
  const y1p = -sin * dx + cos * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }
  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const x1p2 = x1p * x1p;
  const y1p2 = y1p * y1p;
  const numerator = rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2;
  const denominator = rx2 * y1p2 + ry2 * x1p2;
  const coef =
    (largeArc === sweep ? -1 : 1) * Math.sqrt(Math.max(0, numerator / (denominator || 1)));
  const cxp = coef * ((rx * y1p) / ry);
  const cyp = coef * (-(ry * x1p) / rx);
  const cx = cos * cxp - sin * cyp + (from.x + to.x) / 2;
  const cy = sin * cxp + cos * cyp + (from.y + to.y) / 2;
  const angleBetween = (ux: number, uy: number, vx: number, vy: number): number => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1;
    let a = Math.acos(Math.max(-1, Math.min(1, dot / len)));
    if (ux * vy - uy * vx < 0) a = -a;
    return a;
  };
  const sx1 = (x1p - cxp) / rx;
  const sy1 = (y1p - cyp) / ry;
  const sx2 = (-x1p - cxp) / rx;
  const sy2 = (-y1p - cyp) / ry;
  const theta1 = angleBetween(1, 0, sx1, sy1);
  let dTheta = angleBetween(sx1, sy1, sx2, sy2);
  if (!sweep && dTheta > 0) dTheta -= Math.PI * 2;
  else if (sweep && dTheta < 0) dTheta += Math.PI * 2;
  const steps = Math.max(6, Math.ceil(Math.abs(dTheta) / (Math.PI / 24)));
  for (let i = 1; i <= steps; i += 1) {
    if (i === steps) {
      out.push({ x: to.x, y: to.y });
      break;
    }
    const theta = theta1 + (dTheta * i) / steps;
    const ex = rx * Math.cos(theta);
    const ey = ry * Math.sin(theta);
    out.push({ x: cos * ex - sin * ey + cx, y: sin * ex + cos * ey + cy });
  }
}

/** Parse an SVG path (all commands used by the shape catalog) into one or more polylines */
function parsePath(d: string): SubPath[] {
  const tokens = tokenizePath(d);
  const result: SubPath[] = [];
  let current: SubPath | null = null;
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let command = '';
  let prevKind: 'none' | 'cubic' | 'quad' = 'none';
  let prevCtrl: Pt | null = null;
  let idx = 0;
  const isLetter = (s: string) => /^[a-zA-Z]$/.test(s);
  const read = (count: number): number[] | null => {
    if (idx + count > tokens.length) return null;
    const vals: number[] = [];
    for (let k = 0; k < count; k += 1) {
      if (isLetter(tokens[idx + k])) return null;
      vals.push(Number(tokens[idx + k]));
    }
    idx += count;
    return vals;
  };
  const ensureSub = () => {
    if (!current) {
      current = { pts: [{ x: cx, y: cy }], closed: false };
      result.push(current);
    }
    return current;
  };

  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (isLetter(tok)) {
      command = tok;
      idx += 1;
      if (command === 'Z' || command === 'z') {
        if (current) current.closed = true;
        cx = sx;
        cy = sy;
        current = null;
        prevKind = 'none';
        prevCtrl = null;
        continue;
      }
    } else {
      if (!command || command === 'Z' || command === 'z') {
        idx += 1;
        continue;
      }
      // Implicit repeated command; additional coordinate pairs after moveto are lineto
      if (command === 'M') command = 'L';
      else if (command === 'm') command = 'l';
    }
    const rel = command === command.toLowerCase();
    const upper = command.toUpperCase();
    switch (upper) {
      case 'M': {
        const v = read(2);
        if (!v) {
          idx = tokens.length;
          break;
        }
        const x = rel ? cx + v[0] : v[0];
        const y = rel ? cy + v[1] : v[1];
        current = { pts: [{ x, y }], closed: false };
        result.push(current);
        cx = x;
        cy = y;
        sx = x;
        sy = y;
        prevKind = 'none';
        prevCtrl = null;
        break;
      }
      case 'L': {
        const v = read(2);
        if (!v) {
          idx = tokens.length;
          break;
        }
        const x = rel ? cx + v[0] : v[0];
        const y = rel ? cy + v[1] : v[1];
        ensureSub().pts.push({ x, y });
        cx = x;
        cy = y;
        prevKind = 'none';
        prevCtrl = null;
        break;
      }
      case 'H': {
        const v = read(1);
        if (!v) {
          idx = tokens.length;
          break;
        }
        const x = rel ? cx + v[0] : v[0];
        ensureSub().pts.push({ x, y: cy });
        cx = x;
        prevKind = 'none';
        prevCtrl = null;
        break;
      }
      case 'V': {
        const v = read(1);
        if (!v) {
          idx = tokens.length;
          break;
        }
        const y = rel ? cy + v[0] : v[0];
        ensureSub().pts.push({ x: cx, y });
        cy = y;
        prevKind = 'none';
        prevCtrl = null;
        break;
      }
      case 'C': {
        const v = read(6);
        if (!v) {
          idx = tokens.length;
          break;
        }
        const c1 = { x: rel ? cx + v[0] : v[0], y: rel ? cy + v[1] : v[1] };
        const c2 = { x: rel ? cx + v[2] : v[2], y: rel ? cy + v[3] : v[3] };
        const end = { x: rel ? cx + v[4] : v[4], y: rel ? cy + v[5] : v[5] };
        sampleCubic(ensureSub().pts, { x: cx, y: cy }, c1, c2, end);
        cx = end.x;
        cy = end.y;
        prevKind = 'cubic';
        prevCtrl = c2;
        break;
      }
      case 'S': {
        const v = read(4);
        if (!v) {
          idx = tokens.length;
          break;
        }
        const c1: Pt =
          prevKind === 'cubic' && prevCtrl
            ? { x: 2 * cx - prevCtrl.x, y: 2 * cy - prevCtrl.y }
            : { x: cx, y: cy };
        const c2 = { x: rel ? cx + v[0] : v[0], y: rel ? cy + v[1] : v[1] };
        const end = { x: rel ? cx + v[2] : v[2], y: rel ? cy + v[3] : v[3] };
        sampleCubic(ensureSub().pts, { x: cx, y: cy }, c1, c2, end);
        cx = end.x;
        cy = end.y;
        prevKind = 'cubic';
        prevCtrl = c2;
        break;
      }
      case 'Q': {
        const v = read(4);
        if (!v) {
          idx = tokens.length;
          break;
        }
        const c1 = { x: rel ? cx + v[0] : v[0], y: rel ? cy + v[1] : v[1] };
        const end = { x: rel ? cx + v[2] : v[2], y: rel ? cy + v[3] : v[3] };
        sampleQuad(ensureSub().pts, { x: cx, y: cy }, c1, end);
        cx = end.x;
        cy = end.y;
        prevKind = 'quad';
        prevCtrl = c1;
        break;
      }
      case 'T': {
        const v = read(2);
        if (!v) {
          idx = tokens.length;
          break;
        }
        const c1: Pt =
          prevKind === 'quad' && prevCtrl
            ? { x: 2 * cx - prevCtrl.x, y: 2 * cy - prevCtrl.y }
            : { x: cx, y: cy };
        const end = { x: rel ? cx + v[0] : v[0], y: rel ? cy + v[1] : v[1] };
        sampleQuad(ensureSub().pts, { x: cx, y: cy }, c1, end);
        cx = end.x;
        cy = end.y;
        prevKind = 'quad';
        prevCtrl = c1;
        break;
      }
      case 'A': {
        const v = read(7);
        if (!v) {
          idx = tokens.length;
          break;
        }
        const end = { x: rel ? cx + v[5] : v[5], y: rel ? cy + v[6] : v[6] };
        sampleArc(ensureSub().pts, { x: cx, y: cy }, v[0], v[1], v[2], v[3] !== 0, v[4] !== 0, end);
        cx = end.x;
        cy = end.y;
        prevKind = 'none';
        prevCtrl = null;
        break;
      }
      default:
        idx += 1;
        break;
    }
  }

  // Subpaths whose end coincides with their start (e.g. two-arc circles without Z) count as closed
  for (const sub of result) {
    if (sub.closed || sub.pts.length < 3) continue;
    const first = sub.pts[0];
    const last = sub.pts[sub.pts.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) < 0.01) sub.closed = true;
  }
  return result;
}

/* --------------------------- Outline per draw type --------------------------- */

function buildSubpaths(
  def: ShapeDef,
  w: number,
  h: number,
  style?: Partial<FlowNodeStyle>,
): SubPath[] {
  const p: ParamGetter = paramGetterFor(def, style, w, h);
  switch (def.draw) {
    case 'text':
      return [roundedRect(w, h, 0)];
    case 'rect':
    case 'roundRect':
      return [roundedRect(w, h, p('cornerRadius'))];
    case 'capsule':
      // <rect rx=h/2 ry=h/2>: a horizontal pill when wider than tall, a full ellipse when taller than wide
      return h / 2 <= w / 2 ? [roundedRect(w, h, h / 2)] : [ellipse(w, h)];
    case 'ellipse':
    case 'circle':
      return [ellipse(w, h)];
    case 'diamond':
      return [
        polygon([
          [w / 2, 0],
          [w, h / 2],
          [w / 2, h],
          [0, h / 2],
        ]),
      ];
    case 'parallelogram': {
      const s = p('skew');
      return [
        polygon([
          [s, 0],
          [w, 0],
          [w - s, h],
          [0, h],
        ]),
      ];
    }
    case 'invParallelogram': {
      const s = p('skew');
      return [
        polygon([
          [0, 0],
          [w - s, 0],
          [w, h],
          [s, h],
        ]),
      ];
    }
    case 'trapezoid': {
      const s = p('inset');
      return [
        polygon([
          [s, 0],
          [w - s, 0],
          [w, h],
          [0, h],
        ]),
      ];
    }
    case 'invTrapezoid': {
      const s = p('inset');
      return [
        polygon([
          [0, 0],
          [w, 0],
          [w - s, h],
          [s, h],
        ]),
      ];
    }
    case 'hexagon': {
      const s = p('inset');
      return [
        polygon([
          [s, 0],
          [w - s, 0],
          [w, h / 2],
          [w - s, h],
          [s, h],
          [0, h / 2],
        ]),
      ];
    }
    case 'cylinder': {
      const ry = p('capHeight');
      return parsePath(
        `M0,${ry} A${w / 2},${ry} 0 0,1 ${w},${ry} V${h - ry} A${w / 2},${ry} 0 0,1 0,${h - ry} Z ` +
          `M0,${ry} A${w / 2},${ry} 0 0,0 ${w},${ry}`,
      );
    }
    case 'document': {
      const wave = p('waveHeight');
      return parsePath(
        `M0,0 H${w} V${h - wave} a${w / 4},${wave} 0 0,1 -${w / 2},0 a${w / 4},${wave} 0 0,1 -${w / 2},0 Z`,
      );
    }
    case 'note': {
      const c = p('foldSize');
      if (c < 0.5)
        return [
          polygon([
            [0, 0],
            [w, 0],
            [w, h],
            [0, h],
          ]),
        ];
      return parsePath(`M0,0 H${w - c} L${w},${c} V${h} H0 Z M${w - c},0 V${c} H${w}`);
    }
    case 'triangle':
      return [
        polygon([
          [w / 2, 1],
          [w - 1, h - 1],
          [1, h - 1],
        ]),
      ];
    case 'star':
      return [starPolygon(5, w, h, p('starInner'))];
    case 'pentagon':
      return [regularPolygon(5, w, h)];
    case 'octagon':
      return [regularPolygon(8, w, h)];
    case 'chevron': {
      const d2 = p('chevronDepth');
      return parsePath(`M0,0 H${w - d2} L${w},${h / 2} L${w - d2},${h} H0 L${d2},${h / 2} Z`);
    }
    case 'card': {
      const r = Math.min(12, w / 2, h / 2);
      const c = p('foldSize');
      return parsePath(
        `M${r},0 H${w - c} L${w},${c} V${h - r} Q${w},${h} ${w - r},${h} H${r} Q0,${h} 0,${h - r} V${r} Q0,0 ${r},0 Z`,
      );
    }
    case 'callout': {
      const r = Math.min(12, w / 2, h / 2);
      const bh = h - p('calloutTail');
      return parsePath(
        `M${r},0 H${w - r} Q${w},0 ${w},${r} V${bh - r} Q${w},${bh} ${w - r},${bh} H${r} Q0,${bh} 0,${bh - r} V${r} Q0,0 ${r},0 Z ` +
          `M${w * 0.28},${bh} L${w * 0.2},${h} L${w * 0.46},${bh} Z`,
      );
    }
    case 'cloud':
      return parsePath(
        `M${w * 0.189},${h} C${w * -0.063},${h} ${w * -0.063},${h * 0.307} ${w * 0.189},${h * 0.307} C${w * 0.161},${h * -0.078} ${w * 0.638},${h * -0.109} ${w * 0.638},${h * 0.261} C${w * 0.891},${h * -0.017} ${w * 1.13},${h * 0.307} ${w * 0.919},${h * 0.476} C${w * 1.144},${h * 0.723} ${w * 0.807},${h} ${w * 0.526},${h * 0.877} C${w * 0.302},${h * 1.062} ${w * 0.021},${h * 0.877} ${w * 0.189},${h} Z`,
      );
    case 'plus':
      return [polygon(plusPoints(w, h, p('plusArm')))];
    case 'cross': {
      const cx = w / 2;
      const cy = h / 2;
      const cos = Math.cos(Math.PI / 4);
      const sin = Math.sin(Math.PI / 4);
      return [
        polygon(
          plusPoints(w, h, p('plusArm')).map(([x, y]) => {
            const dx = x - cx;
            const dy = y - cy;
            return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos] as const;
          }),
        ),
      ];
    }
    case 'flag': {
      const poleX = w * 0.2;
      const poleW = Math.max(3, w * 0.05);
      return parsePath(
        `M${poleX - poleW / 2},0 H${poleX + poleW / 2} V${h} H${poleX - poleW / 2} Z ` +
          `M${poleX + poleW / 2},${h * 0.1} H${w * 0.9} L${w * 0.78},${h * 0.32} L${w * 0.9},${h * 0.54} H${poleX + poleW / 2} Z`,
      );
    }
    case 'lightning':
      return [
        polygon([
          [w * 0.55, 0],
          [w * 0.2, h * 0.55],
          [w * 0.46, h * 0.55],
          [w * 0.34, h],
          [w * 0.84, h * 0.4],
          [w * 0.56, h * 0.4],
        ]),
      ];
    case 'arrow': {
      const hs = w - p('arrowHead');
      return [
        polygon([
          [0, h * 0.35],
          [hs, h * 0.35],
          [hs, h * 0.15],
          [w, h / 2],
          [hs, h * 0.85],
          [hs, h * 0.65],
          [0, h * 0.65],
        ]),
      ];
    }
    case 'arrowLeft':
      return [polygon(blockArrowPoints(w, h, 'left', p('arrowHead')))];
    case 'arrowUp':
      return [polygon(blockArrowPoints(w, h, 'up', p('arrowHead')))];
    case 'arrowDown':
      return [polygon(blockArrowPoints(w, h, 'down', p('arrowHead')))];
    case 'arrowLeftRight':
      return [polygon(blockArrowPoints(w, h, 'leftRight', p('arrowHead')))];
    case 'arrowUpDown':
      return [polygon(blockArrowPoints(w, h, 'upDown', p('arrowHead')))];
    case 'arrowRotateLeft':
      return [polygon(rotateArrowPoints(w, h, 'left'))];
    case 'arrowRotateRight':
      return [polygon(rotateArrowPoints(w, h, 'right'))];
    case 'arrowTurnLeft':
      return [polygon(turnArrowPoints(w, h, 'left'))];
    case 'arrowTurnRight':
      return [polygon(turnArrowPoints(w, h, 'right'))];
    case 'line':
      return [
        {
          pts: [
            { x: 0, y: h / 2 },
            { x: w, y: h / 2 },
          ],
          closed: false,
        },
      ];
    case 'bracket': {
      const t = p('bracketArm');
      return [
        polygon([
          [0, 0],
          [w, 0],
          [w, t],
          [t, t],
          [t, h - t],
          [w, h - t],
          [w, h],
          [0, h],
        ]),
      ];
    }
    case 'bar':
      return [roundedRect(w, h, 2)];
    case 'laneH':
    case 'laneV':
      return [roundedRect(w, h, 10)];
    case 'group':
      return [roundedRect(w, h, 8)];
    case 'path':
    default:
      return parsePath(def.path ? def.path(w, h, p) : `M0,0 H${w} V${h} H0 Z`);
  }
}

/* --------------------------- Cache --------------------------- */

function paramsKey(style: Partial<FlowNodeStyle> | undefined): string {
  if (!style) return '';
  const parts: string[] = [];
  if (style.shapeParams) {
    for (const key of Object.keys(style.shapeParams).sort()) {
      parts.push(`${key}=${style.shapeParams[key]}`);
    }
  }
  if (style.cornerRadius !== undefined) parts.push(`cr=${style.cornerRadius}`);
  if (style.foldSize !== undefined) parts.push(`fs=${style.foldSize}`);
  return parts.join('&');
}

const geometryCache = new Map<string, ShapeGeometry>();
const anchorCache = new Map<string, Record<string, Pt>>();
const CACHE_LIMIT = 600;

function geometryKey(kind: ShapeKind, w: number, h: number, style?: Partial<FlowNodeStyle>) {
  return `${kind}|${w}|${h}|${paramsKey(style)}`;
}

function geometryFor(
  kind: ShapeKind,
  w: number,
  h: number,
  style?: Partial<FlowNodeStyle>,
): ShapeGeometry {
  const key = geometryKey(kind, w, h, style);
  const hit = geometryCache.get(key);
  if (hit) return hit;
  const def = shapeDefOf(kind);
  const subpaths = def ? buildSubpaths(def, w, h, style) : [roundedRect(w, h, 0)];
  const geo: ShapeGeometry = { subpaths, closed: subpaths.filter((s) => s.closed) };
  if (geometryCache.size >= CACHE_LIMIT) geometryCache.clear();
  geometryCache.set(key, geo);
  return geo;
}

/* --------------------------- Point queries --------------------------- */

function pointInPolygon(pts: Pt[], p: Pt): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const a = pts[i];
    const b = pts[j];
    if (a.y > p.y !== b.y > p.y) {
      const x = ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
      if (p.x < x) inside = !inside;
    }
  }
  return inside;
}

/**
 * First intersection of the ray origin → target with the given closed contours.
 * Used for shapes whose center lies inside the filled region: the anchor stays on the outline facing its side.
 */
function rayBoundary(contours: SubPath[], origin: Pt, target: Pt): Pt | null {
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  if (Math.hypot(dx, dy) < 1e-9) return null;
  let best = Infinity;
  for (const contour of contours) {
    const pts = contour.pts;
    for (let i = 0; i < pts.length; i += 1) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const ex = b.x - a.x;
      const ey = b.y - a.y;
      const denom = dx * ey - dy * ex;
      if (Math.abs(denom) < 1e-12) continue;
      const t = ((a.x - origin.x) * ey - (a.y - origin.y) * ex) / denom;
      const u = ((a.x - origin.x) * dy - (a.y - origin.y) * dx) / denom;
      if (t > 1e-7 && u >= -1e-7 && u <= 1 + 1e-7 && t < best) best = t;
    }
  }
  if (!Number.isFinite(best)) return null;
  return { x: origin.x + dx * best, y: origin.y + dy * best };
}

/** Nearest point on the drawn outline (all subpaths), for open shapes and shapes whose center is outside */
function nearestOnOutline(subpaths: SubPath[], target: Pt): Pt | null {
  let best: Pt | null = null;
  let bestDist = Infinity;
  for (const sub of subpaths) {
    const pts = sub.pts;
    if (pts.length === 0) continue;
    if (pts.length === 1) {
      const d = Math.hypot(pts[0].x - target.x, pts[0].y - target.y);
      if (d < bestDist) {
        bestDist = d;
        best = { x: pts[0].x, y: pts[0].y };
      }
      continue;
    }
    const segments = sub.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < segments; i += 1) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const vx = b.x - a.x;
      const vy = b.y - a.y;
      const len2 = vx * vx + vy * vy;
      let t = len2 > 0 ? ((target.x - a.x) * vx + (target.y - a.y) * vy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const px = a.x + vx * t;
      const py = a.y + vy * t;
      const d = Math.hypot(px - target.x, py - target.y);
      if (d < bestDist) {
        bestDist = d;
        best = { x: px, y: py };
      }
    }
  }
  return best;
}

/* --------------------------- Public API --------------------------- */

/**
 * Local coordinates of the 8 free anchors of a shape, projected onto its actual outline.
 * Falls back to the nominal bounding-box positions for unknown kinds or invalid sizes.
 */
export function shapeAnchors(
  kind: ShapeKind,
  w: number,
  h: number,
  style?: Partial<FlowNodeStyle>,
): Record<string, AnchorPoint> {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    const out: Record<string, AnchorPoint> = {};
    for (const id of HANDLE_IDS) {
      const meta = HANDLE_NOMINAL[id];
      out[id] = {
        x: (Number.isFinite(w) ? w : 0) * meta.fx,
        y: (Number.isFinite(h) ? h : 0) * meta.fy,
      };
    }
    return out;
  }
  const key = geometryKey(kind, w, h, style);
  const cached = anchorCache.get(key);
  if (cached) return cached;

  const geo = geometryFor(kind, w, h, style);
  const center: Pt = { x: w / 2, y: h / 2 };
  const centerInside =
    geo.closed.length > 0 && geo.closed.some((c) => pointInPolygon(c.pts, center));
  const out: Record<string, AnchorPoint> = {};
  for (const id of HANDLE_IDS) {
    const meta = HANDLE_NOMINAL[id];
    const nominal: Pt = { x: w * meta.fx, y: h * meta.fy };
    let point: Pt | null = centerInside ? rayBoundary(geo.closed, center, nominal) : null;
    if (!point) point = nearestOnOutline(geo.subpaths, nominal);
    out[id] = point ?? nominal;
  }
  if (anchorCache.size >= CACHE_LIMIT) anchorCache.clear();
  anchorCache.set(key, out);
  return out;
}

/** Local coordinates of a single anchor (null for unknown handle ids) */
export function shapeAnchorPoint(
  kind: ShapeKind,
  w: number,
  h: number,
  handleId: string,
  style?: Partial<FlowNodeStyle>,
): AnchorPoint | null {
  if (!HANDLE_NOMINAL[handleId]) return null;
  return shapeAnchors(kind, w, h, style)[handleId] ?? null;
}

/* --------------------------- Free outline anchors (dynamic) --------------------------- */

/**
 * Dynamic anchor handles are encoded in the edge's `sourceHandle` / `targetHandle` as
 * `outline:<fx>:<fy>` where `fx` / `fy` are the local anchor position normalized to the node size.
 * Normalized fractions keep the anchor on the outline when the shape is resized, and the string travels with
 * documents / clipboard / undo without adding edge fields.
 */
export const OUTLINE_ANCHOR_PREFIX = 'outline:';

const OUTLINE_HANDLE_RE = /^outline:(-?(?:\d+\.?\d*|\.\d+)):(-?(?:\d+\.?\d*|\.\d+))$/;

export function isOutlineAnchorHandle(handleId: string | null | undefined): boolean {
  return typeof handleId === 'string' && handleId.startsWith(OUTLINE_ANCHOR_PREFIX);
}

export function parseOutlineAnchorHandle(handleId: string): { fx: number; fy: number } | null {
  const m = OUTLINE_HANDLE_RE.exec(handleId);
  if (!m) return null;
  const fx = Number(m[1]);
  const fy = Number(m[2]);
  if (!Number.isFinite(fx) || !Number.isFinite(fy)) return null;
  return { fx, fy };
}

/** Encode a local outline point as a dynamic handle id (fractions of the node width / height) */
export function outlineAnchorHandleForPoint(point: AnchorPoint, w: number, h: number): string {
  const fx = w > 0 ? Math.max(0, Math.min(1, point.x / w)) : 0.5;
  const fy = h > 0 ? Math.max(0, Math.min(1, point.y / h)) : 0.5;
  return `${OUTLINE_ANCHOR_PREFIX}${fx.toFixed(5)}:${fy.toFixed(5)}`;
}

/** Side of the bounding box facing a local outline point (outward normal approximation) */
export function outlineSideOfPoint(local: AnchorPoint, w: number, h: number): AnchorSide {
  const nx = w > 0 ? (local.x - w / 2) / (w / 2) : 0;
  const ny = h > 0 ? (local.y - h / 2) / (h / 2) : 0;
  if (Math.abs(nx) >= Math.abs(ny)) return nx >= 0 ? 'r' : 'l';
  return ny >= 0 ? 'b' : 't';
}

/** Nearest point on the shape outline to a local point */
export function shapeOutlinePointAt(
  kind: ShapeKind,
  w: number,
  h: number,
  local: AnchorPoint,
  style?: Partial<FlowNodeStyle>,
): AnchorPoint | null {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  const geo = geometryFor(kind, w, h, style);
  return nearestOnOutline(geo.subpaths, local);
}

/** Whether a local point lies inside the shape's filled region (any closed contour) */
export function shapeOutlineContains(
  kind: ShapeKind,
  w: number,
  h: number,
  local: AnchorPoint,
  style?: Partial<FlowNodeStyle>,
): boolean {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return false;
  const geo = geometryFor(kind, w, h, style);
  if (geo.closed.length === 0) {
    return local.x >= 0 && local.x <= w && local.y >= 0 && local.y <= h;
  }
  return geo.closed.some((c) => pointInPolygon(c.pts, local));
}

/** Local point + side of a dynamic (outline) anchor handle, projected onto the current outline */
export function resolveOutlineAnchor(
  kind: ShapeKind,
  w: number,
  h: number,
  handleId: string,
  style?: Partial<FlowNodeStyle>,
): { point: AnchorPoint; side: AnchorSide } | null {
  const frac = parseOutlineAnchorHandle(handleId);
  if (!frac) return null;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  const nominal: AnchorPoint = { x: frac.fx * w, y: frac.fy * h };
  const geo = geometryFor(kind, w, h, style);
  const point = nearestOnOutline(geo.subpaths, nominal) ?? nominal;
  return { point, side: outlineSideOfPoint(point, w, h) };
}

/**
 * Whether the shape outline reaches all four corners of its bounding box (plain / slightly rounded rectangles).
 * Such shapes already have a selection outline coinciding with the resize handle frame; non-rectangular shapes
 * (ellipse, diamond, capsule, arrows, ...) leave the handle area unframed and need an extra bounding outline.
 */
export function shapeOutlineFillsBox(
  kind: ShapeKind,
  w: number,
  h: number,
  style?: Partial<FlowNodeStyle>,
): boolean {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return false;
  const geo = geometryFor(kind, w, h, style);
  if (geo.closed.length === 0) return false;
  const corners: Pt[] = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
  // Allow small corner rounding (the default rect radius is 4px) so rectangles do not get a second frame
  const tolerance = 5;
  return corners.every((corner) => {
    let best = Infinity;
    for (const sub of geo.closed) {
      const pts = sub.pts;
      if (pts.length < 2) continue;
      const segments = sub.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < segments; i += 1) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const len2 = vx * vx + vy * vy;
        const t =
          len2 > 0
            ? Math.max(0, Math.min(1, ((corner.x - a.x) * vx + (corner.y - a.y) * vy) / len2))
            : 0;
        const dx = corner.x - (a.x + vx * t);
        const dy = corner.y - (a.y + vy * t);
        best = Math.min(best, Math.hypot(dx, dy));
      }
    }
    return best <= tolerance;
  });
}

const outlinePathCache = new Map<string, string>();

/** SVG path data of the shape outline in local coordinates (used for the drag-time outline highlight) */
export function shapeOutlinePath(
  kind: ShapeKind,
  w: number,
  h: number,
  style?: Partial<FlowNodeStyle>,
): string {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return '';
  const key = geometryKey(kind, w, h, style);
  const cached = outlinePathCache.get(key);
  if (cached !== undefined) return cached;
  const geo = geometryFor(kind, w, h, style);
  const fmt = (v: number) => Math.round(v * 100) / 100;
  const parts: string[] = [];
  for (const sub of geo.subpaths) {
    const pts = sub.pts;
    if (pts.length === 0) continue;
    let d = `M${fmt(pts[0].x)} ${fmt(pts[0].y)}`;
    for (let i = 1; i < pts.length; i += 1) d += `L${fmt(pts[i].x)} ${fmt(pts[i].y)}`;
    if (sub.closed) d += 'Z';
    parts.push(d);
  }
  const path = parts.join(' ');
  if (outlinePathCache.size >= CACHE_LIMIT) outlinePathCache.clear();
  outlinePathCache.set(key, path);
  return path;
}

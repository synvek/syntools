/**
 * Shared polygon geometry for arrow / line shapes.
 *
 * Kept free of React so the renderer (`nodes/shapeDraw.tsx`) and the outline anchors
 * (`model/shapeAnchors.ts`) use exactly the same vertices.
 */

export type BlockArrowDir = 'right' | 'left' | 'up' | 'down' | 'leftRight' | 'upDown';

export type PointTuple = [number, number];

/** Block arrow polygon pointing in the given direction; `head` is the arrowhead length along its axis */
export function blockArrowPoints(
  w: number,
  h: number,
  dir: BlockArrowDir,
  head: number,
): PointTuple[] {
  switch (dir) {
    case 'left': {
      const base = Math.max(0, Math.min(w, head));
      return [
        [w, h * 0.35],
        [base, h * 0.35],
        [base, h * 0.15],
        [0, h / 2],
        [base, h * 0.85],
        [base, h * 0.65],
        [w, h * 0.65],
      ];
    }
    case 'up': {
      const base = Math.max(0, Math.min(h, head));
      return [
        [w * 0.35, h],
        [w * 0.35, base],
        [w * 0.15, base],
        [w / 2, 0],
        [w * 0.85, base],
        [w * 0.65, base],
        [w * 0.65, h],
      ];
    }
    case 'down': {
      const base = h - Math.max(0, Math.min(h, head));
      return [
        [w * 0.35, 0],
        [w * 0.35, base],
        [w * 0.15, base],
        [w / 2, h],
        [w * 0.85, base],
        [w * 0.65, base],
        [w * 0.65, 0],
      ];
    }
    case 'leftRight': {
      const len = Math.max(0, Math.min(w / 2, head));
      return [
        [0, h / 2],
        [len, h * 0.15],
        [len, h * 0.35],
        [w - len, h * 0.35],
        [w - len, h * 0.15],
        [w, h / 2],
        [w - len, h * 0.85],
        [w - len, h * 0.65],
        [len, h * 0.65],
        [len, h * 0.85],
      ];
    }
    case 'upDown': {
      const len = Math.max(0, Math.min(h / 2, head));
      return [
        [w / 2, 0],
        [w * 0.85, len],
        [w * 0.65, len],
        [w * 0.65, h - len],
        [w * 0.85, h - len],
        [w / 2, h],
        [w * 0.15, h - len],
        [w * 0.35, h - len],
        [w * 0.35, len],
        [w * 0.15, len],
      ];
    }
    case 'right':
    default: {
      const base = w - Math.max(0, Math.min(w, head));
      return [
        [0, h * 0.35],
        [base, h * 0.35],
        [base, h * 0.15],
        [w, h / 2],
        [base, h * 0.85],
        [base, h * 0.65],
        [0, h * 0.65],
      ];
    }
  }
}

/** L-shaped turn arrow: `left` mirrors the right-turning arrow horizontally */
export function turnArrowPoints(w: number, h: number, dir: 'left' | 'right'): PointTuple[] {
  const t = Math.min(w, h) * 0.22;
  const x0 = w * 0.18;
  const x1 = x0 + t;
  const y0 = h * 0.18;
  const y1 = y0 + t;
  const cy = (y0 + y1) / 2;
  const headLen = Math.min(w * 0.34, h * 0.45);
  const headBase = w - headLen;
  const headHalf = Math.max(t * 0.9, h * 0.12);
  const pts: PointTuple[] = [
    [x0, h],
    [x0, y0],
    [headBase, y0],
    [headBase, cy - headHalf],
    [w, cy],
    [headBase, cy + headHalf],
    [headBase, y1],
    [x1, y1],
    [x1, h],
  ];
  return dir === 'left' ? pts.map(([x, y]) => [w - x, y]) : pts;
}

/**
 * Circular rotation arrow (filled band + arrowhead). `right` turns clockwise and `left` mirrors it.
 * Angles are screen-space degrees (0 = right, increasing clockwise); the 270° arc ends at the top
 * with the arrowhead pointing right (or left when mirrored).
 */
export function rotateArrowPoints(w: number, h: number, dir: 'left' | 'right'): PointTuple[] {
  const cx = w / 2;
  const cy = h / 2;
  const m = Math.min(w, h);
  const outerR = m * 0.4;
  const innerR = outerR * 0.58;
  const band = outerR - innerR;
  const startDeg = 0;
  const endDeg = 270;
  const steps = 32;
  const pts: PointTuple[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const a = ((startDeg + ((endDeg - startDeg) * i) / steps) * Math.PI) / 180;
    pts.push([cx + outerR * Math.cos(a), cy + outerR * Math.sin(a)]);
  }
  const aEnd = (endDeg * Math.PI) / 180;
  const headOut = outerR + band * 0.35;
  const headIn = innerR - band * 0.35;
  const midR = (outerR + innerR) / 2;
  const tipLen = band * 1.5;
  pts.push([cx + headOut * Math.cos(aEnd), cy + headOut * Math.sin(aEnd)]);
  pts.push([cx + midR * Math.cos(aEnd) + tipLen, cy + midR * Math.sin(aEnd)]);
  pts.push([cx + headIn * Math.cos(aEnd), cy + headIn * Math.sin(aEnd)]);
  for (let i = steps; i >= 0; i -= 1) {
    const a = ((startDeg + ((endDeg - startDeg) * i) / steps) * Math.PI) / 180;
    pts.push([cx + innerR * Math.cos(a), cy + innerR * Math.sin(a)]);
  }
  return dir === 'left' ? pts.map(([x, y]) => [w - x, y]) : pts;
}

/** Line-with-arrowhead symbol: arrowhead triangle at the right end of the connector line */
export function lineArrowHeadPoints(w: number, h: number): PointTuple[] {
  const len = Math.min(w * 0.36, h * 0.9);
  const half = Math.min(h / 2, Math.max(4, h * 0.28));
  return [
    [w, h / 2],
    [w - len, h / 2 - half],
    [w - len, h / 2 + half],
  ];
}

import { describe, expect, it } from 'vitest';
import { HANDLE_IDS, shapeAnchorPoint, shapeAnchors, type AnchorPoint } from './shapeAnchors';
import { SHAPE_DEFS } from './shapes';
import { anchorOf, type HierarchyNode } from '../core';
import type { FlowNodeStyle, ShapeKind } from './types';

function expectOnPolyline(point: AnchorPoint, vertices: Array<[number, number]>, tolerance = 0.75) {
  let best = Infinity;
  for (let i = 0; i < vertices.length; i += 1) {
    const [ax, ay] = vertices[i];
    const [bx, by] = vertices[(i + 1) % vertices.length];
    const vx = bx - ax;
    const vy = by - ay;
    const len2 = vx * vx + vy * vy;
    const t =
      len2 > 0 ? Math.max(0, Math.min(1, ((point.x - ax) * vx + (point.y - ay) * vy) / len2)) : 0;
    best = Math.min(best, Math.hypot(point.x - (ax + vx * t), point.y - (ay + vy * t)));
  }
  expect(best).toBeLessThanOrEqual(tolerance);
}

describe('shapeAnchors', () => {
  it('rect keeps the nominal bounding-box anchor positions', () => {
    const w = 150;
    const h = 64;
    const anchors = shapeAnchors('rect', w, h);
    expect(anchors['t-l']).toEqual({ x: w * 0.25, y: 0 });
    expect(anchors.t).toEqual({ x: w * 0.5, y: 0 });
    expect(anchors['t-r']).toEqual({ x: w * 0.75, y: 0 });
    expect(anchors['b-l']).toEqual({ x: w * 0.25, y: h });
    expect(anchors.b).toEqual({ x: w * 0.5, y: h });
    expect(anchors['b-r']).toEqual({ x: w * 0.75, y: h });
    expect(anchors.l).toEqual({ x: 0, y: h * 0.5 });
    expect(anchors.r).toEqual({ x: w, y: h * 0.5 });
  });

  it('diamond projects every anchor onto the diamond edges (not the bounding box)', () => {
    const w = 140;
    const h = 90;
    const anchors = shapeAnchors('decision', w, h);
    for (const id of HANDLE_IDS) {
      const p = anchors[id];
      const norm = Math.abs(p.x - w / 2) / (w / 2) + Math.abs(p.y - h / 2) / (h / 2);
      expect(norm).toBeCloseTo(1, 5);
    }
    expect(anchors.t.x).toBeCloseTo(w / 2);
    expect(anchors.t.y).toBeCloseTo(0);
    expect(anchors.b.x).toBeCloseTo(w / 2);
    expect(anchors.b.y).toBeCloseTo(h);
    expect(anchors.l.x).toBeCloseTo(0);
    expect(anchors.l.y).toBeCloseTo(h / 2);
    expect(anchors.r.x).toBeCloseTo(w);
    expect(anchors.r.y).toBeCloseTo(h / 2);
    // Corner-near anchors move noticeably inward from the old bbox positions
    expect(anchors['t-l'].x).toBeCloseTo(w / 3, 5);
    expect(anchors['t-l'].y).toBeCloseTo(h / 6, 5);
    expect(anchors['b-r'].x).toBeCloseTo((w * 2) / 3, 5);
    expect(anchors['b-r'].y).toBeCloseTo((h * 5) / 6, 5);
    expect(Math.abs(anchors['t-l'].x - w * 0.25)).toBeGreaterThan(5);
    expect(Math.abs(anchors['t-l'].y - 0)).toBeGreaterThan(5);
  });

  it('ellipse keeps all anchors on the elliptical outline', () => {
    const w = 120;
    const h = 80;
    const anchors = shapeAnchors('ellipse', w, h);
    for (const id of HANDLE_IDS) {
      const p = anchors[id];
      const e = ((p.x - w / 2) / (w / 2)) ** 2 + ((p.y - h / 2) / (h / 2)) ** 2;
      expect(e).toBeCloseTo(1, 2);
    }
    expect(anchors['t-l'].y).toBeGreaterThan(0);
    expect(anchors['t-l'].x).toBeGreaterThan(w * 0.25);
  });

  it('polygons (hexagon, triangle, parallelogram, trapezoid, star, plus) stay on their outline', () => {
    const w = 170;
    const h = 64;
    const inset = w * 0.16;
    const skew = h * 0.25;
    const check = (kind: ShapeKind, vertices: Array<[number, number]>) => {
      const anchors = shapeAnchors(kind, w, h);
      for (const id of HANDLE_IDS) expectOnPolyline(anchors[id], vertices);
    };
    check('preparation', [
      [inset, 0],
      [w - inset, 0],
      [w, h / 2],
      [w - inset, h],
      [inset, h],
      [0, h / 2],
    ]);
    check('triangle', [
      [w / 2, 1],
      [w - 1, h - 1],
      [1, h - 1],
    ]);
    check('data', [
      [skew, 0],
      [w, 0],
      [w - skew, h],
      [0, h],
    ]);
    check('manualInput', [
      [inset, 0],
      [w - inset, 0],
      [w, h],
      [0, h],
    ]);
    // Star (5 outer, 5 inner vertices)
    const starVerts: Array<[number, number]> = [];
    for (let i = 0; i < 10; i += 1) {
      const r = i % 2 === 0 ? 1 : 0.44;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      starVerts.push([
        w / 2 + (w / 2 - 1) * r * Math.cos(a),
        h / 2 + (h / 2 - 1) * r * Math.sin(a),
      ]);
    }
    check('star', starVerts);
    const wx = w * 0.34;
    const hy = h * 0.34;
    check('plus', [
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
    ]);
  });

  it('capsule and rounded rectangles follow their rounded outline', () => {
    const w = 130;
    const h = 56;
    const r = h / 2;
    const anchors = shapeAnchors('startEnd', w, h);
    expect(anchors.l.x).toBeCloseTo(0, 5);
    expect(anchors.l.y).toBeCloseTo(h / 2, 5);
    expect(anchors.r.x).toBeCloseTo(w, 5);
    expect(anchors.r.y).toBeCloseTo(h / 2, 5);
    expect(anchors.t.x).toBeCloseTo(w / 2);
    expect(anchors.t.y).toBeCloseTo(0);
    expect(anchors['t-l'].y).toBeCloseTo(0);
    // With rx=28, the top-left anchor at 25% (32.5px) still sits on the straight top edge
    expect(anchors['t-l'].x).toBeCloseTo(w * 0.25);
    expect(r).toBeGreaterThan(0);

    // A square with the maximum corner radius becomes a circle: corner-near anchors move inward
    const round = shapeAnchors('roundRect', 100, 100, { shapeParams: { cornerRadius: 50 } });
    for (const id of HANDLE_IDS) {
      const p = round[id];
      expect(Math.hypot(p.x - 50, p.y - 50)).toBeCloseTo(50, 0);
    }
    expect(round['t-l'].y).toBeGreaterThan(5);
  });

  it('path shapes are parsed and anchored on their drawn outline', () => {
    // Off-page connector: pentagon (roof height = h * 0.45)
    const w = 96;
    const h = 76;
    const roof = h * 0.45;
    const off = shapeAnchors('offPageConnector', w, h);
    const pentagon: Array<[number, number]> = [
      [0, h],
      [0, roof],
      [w / 2, 0],
      [w, roof],
      [w, h],
    ];
    for (const id of HANDLE_IDS) expectOnPolyline(off[id], pentagon);
    expect(off.t.x).toBeCloseTo(w / 2);
    expect(off.t.y).toBeCloseTo(0);
    expect(off['t-l'].y).toBeGreaterThan(0);

    // Loop limit: rectangle with a clipped bottom-left corner
    const notch = h * 0.3;
    const loop = shapeAnchors('loopLimit', 170, 64);
    const loopShape: Array<[number, number]> = [
      [0, 0],
      [170, 0],
      [170, 64],
      [notch, 64],
      [0, 64 - notch],
    ];
    for (const id of HANDLE_IDS) expectOnPolyline(loop[id], loopShape);
    expect(loop['b-l'].y).toBeLessThanOrEqual(64);

    // Activity send-signal: pentagon with a point on the right
    const send = shapeAnchors('umlSendSignal', 120, 60);
    const sendShape: Array<[number, number]> = [
      [0, 0],
      [84, 0],
      [120, 30],
      [84, 60],
      [0, 60],
    ];
    for (const id of HANDLE_IDS) expectOnPolyline(send[id], sendShape);

    // Package: tab + body rectangle (tabHeight defaults to h * 0.32)
    const pkg = shapeAnchors('umlPackage', 150, 90);
    const tab = 90 * 0.32;
    expect(pkg.r.x).toBeCloseTo(150);
    expect(pkg.r.y).toBeCloseTo(90 / 2);
    // Top center is on the body top edge (the tab only occupies the left 45%)
    expect(pkg.t.x).toBeCloseTo(75);
    expect(pkg.t.y).toBeCloseTo(tab);

    // Cloud / cylinder / document (arcs & curves) produce finite in-bounds anchors
    const curved: ShapeKind[] = [
      'cloud',
      'database',
      'document',
      'card',
      'callout',
      'chevron',
      'umlArtifact',
    ];
    for (const kind of curved) {
      const def = SHAPE_DEFS[kind];
      const a = shapeAnchors(kind, def.size.width, def.size.height);
      for (const id of HANDLE_IDS) {
        const p = a[id];
        expect(Number.isFinite(p.x)).toBe(true);
        expect(Number.isFinite(p.y)).toBe(true);
        expect(p.x).toBeGreaterThanOrEqual(-0.01);
        expect(p.x).toBeLessThanOrEqual(def.size.width + 0.01);
        expect(p.y).toBeGreaterThanOrEqual(-0.01);
        expect(p.y).toBeLessThanOrEqual(def.size.height + 0.01);
      }
    }
  });

  it('open shapes (actor, lifeline) still attach to a drawn stroke', () => {
    const actor = shapeAnchors('umlActor', 60, 100);
    for (const id of HANDLE_IDS) {
      const p = actor[id];
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(60);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(100);
    }
    // Bottom anchor touches a leg or the vertical center line, not an empty bbox corner
    expect(actor.b.x).toBeGreaterThan(0);

    const life = shapeAnchors('umlLifeline', 120, 160);
    // Top anchors sit on the header box top edge (20%~80% width)
    expect(life.t.x).toBeCloseTo(60);
    expect(life.t.y).toBeCloseTo(0);
    expect(life.l.x).toBeGreaterThan(0);
    expect(life.l.x).toBeLessThan(60);
  });

  it('adjustable parameters change the projected anchors', () => {
    const w = 150;
    const h = 64;
    const base = shapeAnchors('data', w, h);
    const skewed = shapeAnchors('data', w, h, { shapeParams: { skew: 60 } });
    expect(skewed.l.x).toBeCloseTo(30, 5);
    expect(skewed.l.y).toBeCloseTo(h / 2, 5);
    expect(skewed.l.x).toBeGreaterThan(base.l.x + 10);
  });

  it('all catalog shapes produce finite, in-bounds anchors with distinct positions', () => {
    for (const def of Object.values(SHAPE_DEFS)) {
      const { width, height } = def.size;
      const anchors = shapeAnchors(def.kind, width, height);
      const keys = new Set<string>();
      for (const id of HANDLE_IDS) {
        const p = anchors[id];
        expect(p, `${def.kind}.${id}`).toBeTruthy();
        expect(Number.isFinite(p.x), `${def.kind}.${id}.x`).toBe(true);
        expect(Number.isFinite(p.y), `${def.kind}.${id}.y`).toBe(true);
        expect(p.x, `${def.kind}.${id}.x`).toBeGreaterThanOrEqual(-0.01);
        expect(p.x, `${def.kind}.${id}.x`).toBeLessThanOrEqual(width + 0.01);
        expect(p.y, `${def.kind}.${id}.y`).toBeGreaterThanOrEqual(-0.01);
        expect(p.y, `${def.kind}.${id}.y`).toBeLessThanOrEqual(height + 0.01);
        keys.add(`${p.x.toFixed(1)},${p.y.toFixed(1)}`);
      }
      // Open shapes (stick figure, open bracket, lifeline...) may collapse some anchors onto the same stroke point,
      // so only require that anchors are not all identical.
      expect(keys.size, `${def.kind} distinct anchors`).toBeGreaterThanOrEqual(3);
    }
  });

  it('unknown handles fall back safely', () => {
    expect(shapeAnchorPoint('rect', 100, 60, 'unknown')).toBeNull();
    const anchors = shapeAnchors('rect', 100, 60);
    expect(anchors.b).toEqual({ x: 50, y: 60 });
    expect(shapeAnchors('rect', 0, 0).t).toEqual({ x: 0, y: 0 });
  });
});

describe('core.anchorOf uses outline anchors', () => {
  type TestNode = HierarchyNode & { data: { kind: ShapeKind; style?: Partial<FlowNodeStyle> } };
  const makeNode = (
    id: string,
    kind: ShapeKind,
    x: number,
    y: number,
    width: number,
    height: number,
    style?: Partial<FlowNodeStyle>,
  ): TestNode => ({
    id,
    position: { x, y },
    width,
    height,
    data: { kind, style },
  });

  it('resolves diamond anchors on the diamond outline in absolute coordinates', () => {
    const w = 140;
    const h = 90;
    const node = makeNode('a', 'decision', 100, 50, w, h);
    const byId = new Map([['a', node]]);
    const tl = anchorOf(node, byId, 't-l', undefined);
    expect(tl.side).toBe('t');
    // Old bbox position was (100 + 35, 50); now it sits on the upper-left edge
    expect(tl.point.x).toBeCloseTo(100 + w / 3, 4);
    expect(tl.point.y).toBeCloseTo(50 + h / 6, 4);
    const r = anchorOf(node, byId, 'r', undefined);
    expect(r.point.x).toBeCloseTo(100 + w, 4);
    expect(r.point.y).toBeCloseTo(50 + h / 2, 4);
  });

  it('uses outline side anchors when the edge has no handle id', () => {
    const w = 140;
    const h = 90;
    const diamond = makeNode('d', 'decision', 0, 0, w, h);
    const ellipse = makeNode('e', 'ellipse', 300, 0, 120, 80);
    const byId = new Map([
      ['d', diamond],
      ['e', ellipse],
    ]);
    const result = anchorOf(diamond, byId, null, ellipse);
    expect(result.side).toBe('r');
    expect(result.point.x).toBeCloseTo(w, 4);
    expect(result.point.y).toBeCloseTo(h / 2, 4);
  });

  it('respects shape parameters when resolving anchors', () => {
    const w = 150;
    const h = 64;
    const node = makeNode('p', 'data', 20, 30, w, h, { shapeParams: { skew: 60 } });
    const byId = new Map([['p', node]]);
    const l = anchorOf(node, byId, 'l', undefined);
    expect(l.point.x).toBeCloseTo(20 + 30, 4);
    expect(l.point.y).toBeCloseTo(30 + h / 2, 4);
  });
});

import { describe, expect, it } from 'vitest';
import { isOutlineAnchorHandle, outlineAnchorHandleForPoint } from './shapeAnchors';
import { OUTLINE_SNAP_DISTANCE, outlineSnapAt, resolveConnectionTarget } from './outlineSnap';
import { anchorOf, type HierarchyNode } from '../core';
import type { FlowNodeStyle, ShapeKind } from './types';

type TestNode = HierarchyNode & { hidden?: boolean };

function node(
  id: string,
  kind: ShapeKind,
  x: number,
  y: number,
  width: number,
  height: number,
  extra?: { parentId?: string; hidden?: boolean; style?: Partial<FlowNodeStyle> },
): TestNode {
  return {
    id,
    position: { x, y },
    width,
    height,
    parentId: extra?.parentId,
    hidden: extra?.hidden,
    data: { kind, style: extra?.style },
  };
}

function ellipseError(
  x: number,
  y: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): number {
  return ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
}

describe('outlineSnapAt', () => {
  const source = node('src', 'rect', 0, 0, 100, 60);
  const ellipse = node('target', 'ellipse', 300, 0, 260, 160);
  const nodes = [source, ellipse];
  const byId = new Map(nodes.map((n) => [n.id, n] as const));

  it('snaps a pointer inside a shape to the nearest point on its outline', () => {
    // Pointer inside the ellipse, far from the bbox corners
    const snap = outlineSnapAt({ x: 300 + 220, y: 30 }, nodes, byId, {
      excludeNodeIds: ['src'],
    })!;
    expect(snap).toBeTruthy();
    expect(snap.nodeId).toBe('target');
    expect(snap.inside).toBe(true);
    expect(isOutlineAnchorHandle(snap.handleId)).toBe(true);
    // Snapped point is on the ellipse outline and equals the stored handle's resolved point
    const local = { x: snap.point.x - 300, y: snap.point.y };
    expect(ellipseError(local.x, local.y, 130, 80, 130, 80)).toBeCloseTo(1, 2);
    expect(snap.localPoint.x).toBeCloseTo(local.x, 4);
    expect(snap.distance).toBeGreaterThan(0);
    const resolved = anchorOf(ellipse, byId, snap.handleId, undefined);
    expect(resolved.point.x).toBeCloseTo(snap.point.x, 1);
    expect(resolved.point.y).toBeCloseTo(snap.point.y, 1);
  });

  it('snaps just outside the outline within the threshold and ignores far pointers', () => {
    // 10px right of the ellipse's right vertex (x = 560)
    const near = outlineSnapAt({ x: 570, y: 80 }, nodes, byId, { excludeNodeIds: ['src'] })!;
    expect(near).toBeTruthy();
    expect(near.nodeId).toBe('target');
    expect(near.inside).toBe(false);
    expect(near.point.x).toBeCloseTo(560, 0);
    expect(near.point.y).toBeCloseTo(80, 0);
    expect(near.distance).toBeLessThan(OUTLINE_SNAP_DISTANCE);

    // Beyond the threshold and outside the bounding box: no target
    expect(outlineSnapAt({ x: 590, y: 80 }, nodes, byId, { excludeNodeIds: ['src'] })).toBeNull();
  });

  it('keeps bounding-box drops on non-rect shapes and reports them as outline points', () => {
    const diamond = node('d', 'decision', 0, 0, 140, 90);
    const map = new Map([['d', diamond] as const]);
    // Top-left corner of the diamond bbox is outside the diamond fill but inside its box
    const snap = outlineSnapAt({ x: 5, y: 5 }, [diamond], map)!;
    expect(snap).toBeTruthy();
    expect(snap.inside).toBe(false);
    const norm = Math.abs(snap.point.x - 70) / 70 + Math.abs(snap.point.y - 45) / 45;
    expect(norm).toBeCloseTo(1, 3);
  });

  it('excludes hidden nodes, containers and the excluded source node', () => {
    expect(outlineSnapAt({ x: 50, y: 30 }, [source], byId, { excludeNodeIds: ['src'] })).toBeNull();
    const lane = node('lane', 'swimlane', 0, 0, 400, 200);
    expect(outlineSnapAt({ x: 50, y: 30 }, [lane], new Map([['lane', lane]]))).toBeNull();
    const hidden = node('h', 'rect', 0, 0, 100, 60, { hidden: true });
    expect(outlineSnapAt({ x: 50, y: 30 }, [hidden], new Map([['h', hidden]]))).toBeNull();
  });

  it('prefers a point truly inside a filled shape over a bounding-box-only hit', () => {
    const diamond = node('diamond', 'decision', 0, 0, 140, 90);
    const boxOnly = node('boxOnly', 'ellipse', 0, 0, 140, 90);
    const pointer = { x: 5, y: 5 };
    const tie = outlineSnapAt(
      pointer,
      [diamond, boxOnly],
      new Map([
        ['diamond', diamond],
        ['boxOnly', boxOnly],
      ]),
    )!;
    expect(tie).toBeTruthy();
    expect(tie.inside).toBe(false);
    // Add a large rect covering the point: it contains the pointer in its fill, so it wins over box-only shapes
    const covering = node('covering', 'rect', -10, -10, 100, 100);
    const withFill = outlineSnapAt(
      pointer,
      [diamond, boxOnly, covering],
      new Map([
        ['diamond', diamond],
        ['boxOnly', boxOnly],
        ['covering', covering],
      ]),
    )!;
    expect(withFill.nodeId).toBe('covering');
    expect(withFill.inside).toBe(true);
  });

  it('uses child absolute coordinates', () => {
    const parent = node('p', 'group', 100, 200, 400, 300);
    const child = node('c', 'rect', 20, 30, 100, 60, { parentId: 'p' });
    const map = new Map([
      ['p', parent],
      ['c', child],
    ]);
    // Child absolute bbox = (120, 230) 100x60
    expect(outlineSnapAt({ x: 50, y: 50 }, [parent, child], map)).toBeNull();
    const snap = outlineSnapAt({ x: 170, y: 260 }, [parent, child], map)!;
    expect(snap.nodeId).toBe('c');
    expect(snap.inside).toBe(true);
    expect(snap.point.x).toBeGreaterThanOrEqual(120);
    expect(snap.point.x).toBeLessThanOrEqual(220);
    expect(snap.point.y).toBeGreaterThanOrEqual(230);
    expect(snap.point.y).toBeLessThanOrEqual(290);
  });
});

describe('resolveConnectionTarget', () => {
  const from = node('from', 'rect', 0, 0, 100, 60);
  const target = node('to', 'ellipse', 300, 0, 260, 160);
  const nodes = [from, target];
  const byId = new Map(nodes.map((n) => [n.id, n] as const));

  it('uses the nearest outline point when no handle is snapped', () => {
    const result = resolveConnectionTarget({
      pointer: { x: 520, y: 30 },
      toPoint: { x: 520, y: 30 },
      toHandle: null,
      fromNodeId: 'from',
      nodes,
      byId,
    });
    expect(result.snap).toBeTruthy();
    expect(result.highlightNodeId).toBe('to');
    expect(result.side).toBeTruthy();
    expect(result.snapPoint).toEqual(result.point);
    expect(result.point).not.toEqual({ x: 520, y: 30 });
  });

  it('prefers the native anchor snap and still highlights the target outline', () => {
    const fixed = resolveConnectionTarget({
      pointer: { x: 510, y: 50 },
      toPoint: { x: 560, y: 80 },
      toHandle: { nodeId: 'to', id: 'r' },
      fromNodeId: 'from',
      nodes,
      byId,
    });
    expect(fixed.snap).toBeNull();
    expect(fixed.point).toEqual({ x: 560, y: 80 });
    expect(fixed.highlightNodeId).toBe('to');
    expect(fixed.snapPoint).toBeNull();

    const dynamicHandle = outlineAnchorHandleForPoint({ x: 130, y: 0 }, 260, 160);
    const dynamic = resolveConnectionTarget({
      pointer: { x: 430, y: 10 },
      toPoint: { x: 430, y: 0 },
      toHandle: { nodeId: 'to', id: dynamicHandle },
      fromNodeId: 'from',
      nodes,
      byId,
    });
    expect(dynamic.snap).toBeNull();
    expect(dynamic.highlightNodeId).toBe('to');
    expect(dynamic.snapPoint).toEqual({ x: 430, y: 0 });
  });

  it('does not highlight the source node when snapping to itself or containers', () => {
    const self = resolveConnectionTarget({
      pointer: { x: 50, y: 30 },
      toPoint: { x: 50, y: 30 },
      toHandle: { nodeId: 'from', id: 't' },
      fromNodeId: 'from',
      nodes,
      byId,
    });
    expect(self.highlightNodeId).toBeNull();
    expect(self.snapPoint).toBeNull();

    const lane = node('lane', 'swimlane', 0, 0, 500, 300);
    const container = resolveConnectionTarget({
      pointer: { x: 250, y: 150 },
      toPoint: { x: 250, y: 150 },
      toHandle: { nodeId: 'lane', id: 't' },
      fromNodeId: 'from',
      nodes: [from, lane],
      byId: new Map([
        ['from', from],
        ['lane', lane],
      ]),
    });
    expect(container.highlightNodeId).toBeNull();
  });

  it('falls back to the raw pointer when nothing is targeted', () => {
    const result = resolveConnectionTarget({
      pointer: { x: 200, y: 400 },
      toPoint: { x: 200, y: 400 },
      toHandle: null,
      fromNodeId: 'from',
      nodes,
      byId,
    });
    expect(result.snap).toBeNull();
    expect(result.point).toEqual({ x: 200, y: 400 });
    expect(result.highlightNodeId).toBeNull();
    expect(result.snapPoint).toBeNull();
  });
});

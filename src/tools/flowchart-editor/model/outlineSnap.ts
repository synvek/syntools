/**
 * Drag-time outline snapping for free connectors.
 *
 * While dragging a connection (or a reconnect endpoint), the 8 fixed anchors snap through React Flow's native
 * connection radius. Once the pointer is farther than that from every anchor but still on / near a target shape,
 * the line snaps to the nearest point on the shape's real outline (a dynamic "outline" anchor). This module is pure
 * (no DOM / React) so preview line, overlay highlight and drop handling all share the exact same target.
 */

import { absoluteRectOf, type HierarchyNode } from '../core';
import { isContainerKind } from './types';
import {
  isOutlineAnchorHandle,
  outlineAnchorHandleForPoint,
  outlineSideOfPoint,
  shapeOutlineContains,
  shapeOutlinePointAt,
  type AnchorPoint,
  type AnchorSide,
} from './shapeAnchors';

/** Distance (canvas units) from a shape outline within which it still counts as a drop target */
export const OUTLINE_SNAP_DISTANCE = 12;

export type OutlineSnapNode = HierarchyNode & { hidden?: boolean };

export interface OutlineSnapOptions {
  /** Nodes that cannot be targets (the source node / the kept end of a reconnect) */
  excludeNodeIds?: ReadonlySet<string> | readonly string[];
  /** Extra tolerance around the outline in canvas units (defaults to OUTLINE_SNAP_DISTANCE) */
  threshold?: number;
}

export interface OutlineSnap {
  nodeId: string;
  /** Absolute canvas coordinates of the nearest outline point */
  point: AnchorPoint;
  /** Nearest outline point in the node's local coordinates */
  localPoint: AnchorPoint;
  /** Dynamic handle id encoding the local point */
  handleId: string;
  side: AnchorSide;
  distance: number;
  inside: boolean;
}

function toIdSet(ids?: ReadonlySet<string> | readonly string[]): Set<string> | null {
  if (!ids) return null;
  return ids instanceof Set ? ids : new Set(ids);
}

/** Quick reject: distance from a point to a rectangle (0 when inside) */
function pointRectDistance(
  p: AnchorPoint,
  rect: { x: number; y: number; width: number; height: number },
) {
  const dx =
    p.x < rect.x ? rect.x - p.x : p.x > rect.x + rect.width ? p.x - (rect.x + rect.width) : 0;
  const dy =
    p.y < rect.y ? rect.y - p.y : p.y > rect.y + rect.height ? p.y - (rect.y + rect.height) : 0;
  return Math.hypot(dx, dy);
}

/**
 * Find the shape a free connection drop at `pointer` (absolute canvas coordinates) should attach to,
 * and the nearest point on its outline.
 *
 * - Pointer inside a shape's bounding box counts (keeps the old "drop anywhere on the shape" behavior);
 * - Outside the box, the outline must be within `threshold` canvas units;
 * - When several shapes qualify, a point truly inside a filled contour wins over only-in-bounding-box,
 *   which wins over near-outline; ties are broken by the nearest outline distance.
 */
export function outlineSnapAt<T extends OutlineSnapNode>(
  pointer: AnchorPoint,
  nodes: readonly T[],
  byId: Map<string, T>,
  options?: OutlineSnapOptions,
): OutlineSnap | null {
  const threshold = options?.threshold ?? OUTLINE_SNAP_DISTANCE;
  const excluded = toIdSet(options?.excludeNodeIds);
  let best: OutlineSnap | null = null;
  let bestScore = Infinity;

  for (const node of nodes) {
    if (excluded?.has(node.id)) continue;
    if (node.hidden === true) continue;
    if (isContainerKind(node.data.kind)) continue;
    const rect = absoluteRectOf(node, byId);
    if (!(rect.width > 0) || !(rect.height > 0)) continue;
    if (pointRectDistance(pointer, rect) > threshold) continue;

    const localPointer = { x: pointer.x - rect.x, y: pointer.y - rect.y };
    const inBox =
      localPointer.x >= 0 &&
      localPointer.x <= rect.width &&
      localPointer.y >= 0 &&
      localPointer.y <= rect.height;
    const localPoint = shapeOutlinePointAt(
      node.data.kind,
      rect.width,
      rect.height,
      localPointer,
      node.data.style,
    );
    if (!localPoint) continue;
    const distance = Math.hypot(localPoint.x - localPointer.x, localPoint.y - localPointer.y);
    if (!inBox && distance > threshold) continue;

    const inside = shapeOutlineContains(
      node.data.kind,
      rect.width,
      rect.height,
      localPointer,
      node.data.style,
    );
    const score = inside ? 0 : inBox ? 1 : 2;
    if (score > bestScore) continue;
    if (score === bestScore && best && distance >= best.distance) continue;

    bestScore = score;
    best = {
      nodeId: node.id,
      point: { x: rect.x + localPoint.x, y: rect.y + localPoint.y },
      localPoint,
      handleId: outlineAnchorHandleForPoint(localPoint, rect.width, rect.height),
      side: outlineSideOfPoint(localPoint, rect.width, rect.height),
      distance,
      inside,
    };
  }

  return best;
}

export interface ConnectionTargetInput<T extends OutlineSnapNode> {
  /** Pointer position in canvas coordinates (only used when no native handle is snapped) */
  pointer: AnchorPoint;
  /** Target point React Flow computed for the connection line (pointer or snapped handle center) */
  toPoint: AnchorPoint;
  toHandle: { nodeId: string; id: string | null } | null;
  fromNodeId: string | null;
  nodes: readonly T[];
  byId: Map<string, T>;
  threshold?: number;
}

export interface ConnectionTarget {
  /** Dynamic outline snap (null when a native handle is snapped or no shape is targeted) */
  snap: OutlineSnap | null;
  /** End point of the preview line (canvas coordinates) */
  point: AnchorPoint;
  /** Outward side of the snapped outline point (null when using the native connection target) */
  side: AnchorSide | null;
  /** Shape whose outline should be highlighted */
  highlightNodeId: string | null;
  /** Marker to draw at the snapped point (native fixed anchors already show their own dot) */
  snapPoint: AnchorPoint | null;
}

/**
 * Shared resolution for the connection line preview and the outline highlight overlay:
 * native handle snap (React Flow) takes precedence; otherwise fall back to the nearest outline point.
 */
export function resolveConnectionTarget<T extends OutlineSnapNode>(
  input: ConnectionTargetInput<T>,
): ConnectionTarget {
  const { pointer, toPoint, toHandle, fromNodeId, nodes, byId, threshold } = input;

  if (toHandle) {
    const node = byId.get(toHandle.nodeId);
    const highlightable =
      Boolean(node) &&
      toHandle.nodeId !== fromNodeId &&
      node !== undefined &&
      !isContainerKind(node.data.kind) &&
      node.hidden !== true;
    const outlineHandle = isOutlineAnchorHandle(toHandle.id);
    return {
      snap: null,
      point: toPoint,
      side: null,
      highlightNodeId: highlightable ? toHandle.nodeId : null,
      snapPoint: highlightable && outlineHandle ? toPoint : null,
    };
  }

  const snap = outlineSnapAt(pointer, nodes, byId, {
    excludeNodeIds: fromNodeId ? [fromNodeId] : undefined,
    threshold,
  });
  if (!snap) {
    return {
      snap: null,
      point: toPoint,
      side: null,
      highlightNodeId: null,
      snapPoint: null,
    };
  }
  return {
    snap,
    point: snap.point,
    side: snap.side,
    highlightNodeId: snap.nodeId,
    snapPoint: snap.point,
  };
}

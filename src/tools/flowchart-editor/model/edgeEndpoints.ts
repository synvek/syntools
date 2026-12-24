/**
 * Edge endpoint resolution: an edge end is either attached to a node (node id + optional handle)
 * or detached/free at a fixed canvas point (`sourcePoint` / `targetPoint`).
 *
 * Pure geometry shared by canvas rendering, hit-testing, routing, thumbnails and exports, so attached
 * and free endpoints behave consistently everywhere.
 */

import { anchorOf, type HierarchyNode } from '../core';
import type { AnchorSide } from './shapeAnchors';
import type { Waypoint } from './types';

export interface EndpointPoint {
  x: number;
  y: number;
}

/** Minimal edge shape accepted by the resolver */
export interface EdgeEndpointSource {
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  sourcePoint?: EndpointPoint;
  targetPoint?: EndpointPoint;
}

export interface ResolvedEndpoint<T> {
  /** Attached node; undefined when this end is detached */
  node?: T;
  /** Absolute canvas coordinate of the endpoint */
  point: EndpointPoint;
  /** Direction the line leaves/enters the endpoint (used for routing and React Flow handle positions) */
  side: AnchorSide;
}

export interface ResolvedEndpoints<T> {
  source: ResolvedEndpoint<T>;
  target: ResolvedEndpoint<T>;
}

/** Side of `from` facing `to` (for a detached endpoint) */
export function sideBetween(from: EndpointPoint, to: EndpointPoint): AnchorSide {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'r' : 'l';
  return dy >= 0 ? 'b' : 't';
}

/**
 * Resolve both endpoints of an edge.
 * Returns null when an attached id cannot be found and no detached point is available (dangling legacy data).
 */
export function resolveEdgeEndpoints<T extends HierarchyNode>(
  edge: EdgeEndpointSource,
  byId: Map<string, T>,
): ResolvedEndpoints<T> | null {
  const sourceNode = edge.source ? byId.get(edge.source) : undefined;
  const targetNode = edge.target ? byId.get(edge.target) : undefined;
  const sourceFree = !edge.source && edge.sourcePoint !== undefined;
  const targetFree = !edge.target && edge.targetPoint !== undefined;
  if (!sourceNode && !sourceFree) return null;
  if (!targetNode && !targetFree) return null;

  if (sourceNode && targetNode) {
    const source = anchorOf(sourceNode, byId, edge.sourceHandle, targetNode);
    const target = anchorOf(targetNode, byId, edge.targetHandle, sourceNode);
    return {
      source: { node: sourceNode, point: source.point, side: source.side },
      target: { node: targetNode, point: target.point, side: target.side },
    };
  }
  if (sourceNode) {
    const targetPoint = edge.targetPoint as EndpointPoint;
    const source = anchorOf(sourceNode, byId, edge.sourceHandle, undefined, targetPoint);
    return {
      source: { node: sourceNode, point: source.point, side: source.side },
      target: {
        point: { ...targetPoint },
        side: sideBetween(targetPoint, source.point),
      },
    };
  }
  if (targetNode) {
    const sourcePoint = edge.sourcePoint as EndpointPoint;
    const target = anchorOf(targetNode, byId, edge.targetHandle, undefined, sourcePoint);
    return {
      source: {
        point: { ...sourcePoint },
        side: sideBetween(sourcePoint, target.point),
      },
      target: { node: targetNode, point: target.point, side: target.side },
    };
  }
  const sourcePoint = edge.sourcePoint as EndpointPoint;
  const targetPoint = edge.targetPoint as EndpointPoint;
  return {
    source: { point: { ...sourcePoint }, side: sideBetween(sourcePoint, targetPoint) },
    target: { point: { ...targetPoint }, side: sideBetween(targetPoint, sourcePoint) },
  };
}

/** Resolve an in-memory React Flow edge (detached points live in `data.sourcePoint` / `data.targetPoint`) */
export function resolveFlowEdgeEndpoints<T extends HierarchyNode>(
  edge: {
    source: string;
    target: string;
    sourceHandle?: string | null;
    targetHandle?: string | null;
    data?: unknown;
  },
  byId: Map<string, T>,
): ResolvedEndpoints<T> | null {
  const data = edge.data as { sourcePoint?: Waypoint; targetPoint?: Waypoint } | undefined;
  return resolveEdgeEndpoints(
    {
      source: edge.source,
      target: edge.target,
      sourceHandle: edge.sourceHandle,
      targetHandle: edge.targetHandle,
      sourcePoint: data?.sourcePoint,
      targetPoint: data?.targetPoint,
    },
    byId,
  );
}

/** Resolve a persisted edge record (detached points live at top level) */
export function resolveEdgeRecEndpoints<T extends HierarchyNode>(
  edge: {
    source: string;
    target: string;
    sourceHandle?: string | null;
    targetHandle?: string | null;
    sourcePoint?: Waypoint;
    targetPoint?: Waypoint;
  },
  byId: Map<string, T>,
): ResolvedEndpoints<T> | null {
  return resolveEdgeEndpoints(edge, byId);
}

/* ------------------------------ Virtual endpoint nodes ------------------------------ */

/** Prefix for the invisible helper nodes React Flow uses to render detached endpoints */
export const FREE_ENDPOINT_PREFIX = '__free_endpoint__';

export function freeEndpointNodeId(edgeId: string, end: 'source' | 'target'): string {
  return `${FREE_ENDPOINT_PREFIX}${edgeId}__${end}`;
}

export function isFreeEndpointNodeId(id: string): boolean {
  return id.startsWith(FREE_ENDPOINT_PREFIX);
}

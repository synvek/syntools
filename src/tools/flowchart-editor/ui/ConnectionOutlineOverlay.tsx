import { useMemo } from 'react';
import { useConnection, useViewport } from '@xyflow/react';
import { useFlowStore } from '../store';
import { absoluteRectOf } from '../core';
import { resolveConnectionTarget } from '../model/outlineSnap';
import { shapeOutlinePath } from '../model/shapeAnchors';
import { isContainerKind } from '../model/types';

/**
 * Drag-time target outline highlight: while a connection / reconnect drag is in progress, highlights the outline
 * of the targeted shape (above the node layer) and marks the snapped outline point when no fixed anchor is used.
 */
export function ConnectionOutlineOverlay() {
  const connection = useConnection();
  const { x: vx, y: vy, zoom } = useViewport();
  const nodes = useFlowStore((s) => s.nodes);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n] as const)), [nodes]);

  if (!connection.inProgress) return null;
  const to = connection.to;
  const target = resolveConnectionTarget({
    pointer: to,
    toPoint: to,
    toHandle: connection.toHandle
      ? { nodeId: connection.toHandle.nodeId, id: connection.toHandle.id ?? null }
      : null,
    fromNodeId: connection.fromNode?.id ?? null,
    nodes,
    byId,
  });
  const highlightNode = target.highlightNodeId ? byId.get(target.highlightNodeId) : undefined;
  if (!highlightNode || isContainerKind(highlightNode.data.kind)) return null;

  const rect = absoluteRectOf(highlightNode, byId);
  const outline = shapeOutlinePath(
    highlightNode.data.kind,
    rect.width,
    rect.height,
    highlightNode.data.style,
  );
  if (!outline) return null;

  return (
    <svg
      className="pointer-events-none absolute inset-0 z-30 h-full w-full overflow-visible"
      aria-hidden="true"
    >
      <g transform={`translate(${vx} ${vy}) scale(${zoom})`}>
        <g
          data-testid="flowchart-outline-highlight"
          data-node-id={highlightNode.id}
          transform={`translate(${rect.x} ${rect.y})`}
        >
          <path
            d={outline}
            fill="none"
            stroke="#3B82F6"
            strokeOpacity={0.16}
            strokeWidth={5 / zoom}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d={outline}
            fill="none"
            stroke="#3B82F6"
            strokeWidth={1.25 / zoom}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
        {target.snapPoint ? (
          <g transform={`translate(${target.snapPoint.x} ${target.snapPoint.y})`}>
            <circle
              data-testid="flowchart-outline-snap-point"
              r={4 / zoom}
              fill="#3B82F6"
              stroke="#ffffff"
              strokeWidth={1.5 / zoom}
            />
          </g>
        ) : null}
      </g>
    </svg>
  );
}

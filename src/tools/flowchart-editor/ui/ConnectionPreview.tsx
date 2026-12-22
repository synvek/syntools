import { useMemo } from 'react';
import {
  ConnectionLineType,
  getBezierPath,
  getSmoothStepPath,
  getStraightPath,
  Position,
  type ConnectionLineComponentProps,
} from '@xyflow/react';
import { useFlowStore } from '../store';
import { resolveConnectionTarget } from '../model/outlineSnap';
import type { AnchorSide } from '../model/shapeAnchors';

function positionOfSide(side: AnchorSide): Position {
  switch (side) {
    case 't':
      return Position.Top;
    case 'b':
      return Position.Bottom;
    case 'l':
      return Position.Left;
    default:
      return Position.Right;
  }
}

/**
 * Preview line while dragging a new connection / reconnecting an endpoint.
 *
 * It follows React Flow's native anchor snapping, and when no anchor is within range it snaps the end of the line
 * to the nearest point on the targeted shape's outline (the outline highlight + snap dot are drawn by
 * `ConnectionOutlineOverlay`).
 */
export function ConnectionPreview(props: ConnectionLineComponentProps) {
  const {
    connectionLineStyle,
    connectionLineType,
    fromX,
    fromY,
    fromPosition,
    toX,
    toY,
    toPosition,
    toHandle,
    fromNode,
  } = props;
  const nodes = useFlowStore((s) => s.nodes);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n] as const)), [nodes]);
  const target = resolveConnectionTarget({
    pointer: { x: toX, y: toY },
    toPoint: { x: toX, y: toY },
    toHandle: toHandle ? { nodeId: toHandle.nodeId, id: toHandle.id ?? null } : null,
    fromNodeId: fromNode?.id ?? null,
    nodes,
    byId,
  });
  const targetX = target.point.x;
  const targetY = target.point.y;
  const targetPosition = target.side ? positionOfSide(target.side) : toPosition;
  const params = {
    sourceX: fromX,
    sourceY: fromY,
    sourcePosition: fromPosition,
    targetX,
    targetY,
    targetPosition,
  };

  let path: string;
  if (connectionLineType === ConnectionLineType.Straight) {
    [path] = getStraightPath({ sourceX: fromX, sourceY: fromY, targetX, targetY });
  } else if (connectionLineType === ConnectionLineType.Step) {
    [path] = getSmoothStepPath({ ...params, borderRadius: 0 });
  } else if (connectionLineType === ConnectionLineType.SmoothStep) {
    [path] = getSmoothStepPath(params);
  } else if (connectionLineType === ConnectionLineType.Bezier) {
    [path] = getBezierPath(params);
  } else {
    [path] = getStraightPath({ sourceX: fromX, sourceY: fromY, targetX, targetY });
  }

  return (
    <path
      d={path}
      fill="none"
      className="react-flow__connection-path"
      style={connectionLineStyle}
    />
  );
}

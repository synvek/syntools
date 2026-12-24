import { Handle, Position } from '@xyflow/react';

/**
 * Invisible helper node placed at a detached edge endpoint (free end).
 *
 * React Flow only renders an edge when both ends resolve to nodes, so each detached endpoint gets one of these
 * zero-size nodes with a single handle. The edge itself draws its path from the endpoint coordinates stored in
 * edge data; this node merely satisfies rendering, hit-testing and reconnect-drag plumbing.
 */
export function FreeEndpointNode() {
  return (
    <div className="pointer-events-none h-px w-px opacity-0" aria-hidden="true">
      <Handle
        type="source"
        position={Position.Top}
        isConnectable={false}
        style={{
          left: 0,
          top: 0,
          transform: 'none',
          width: 1,
          height: 1,
          minWidth: 0,
          minHeight: 0,
          border: 'none',
          background: 'transparent',
          pointerEvents: 'none',
        }}
      />
    </div>
  );
}

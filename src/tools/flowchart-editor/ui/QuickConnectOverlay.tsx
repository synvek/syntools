import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useReactFlow } from '@xyflow/react';
import { useFlowStore } from '../store';
import { useQuickConnect } from '../quickConnect';
import { absolutePositionOf } from '../core';
import { shapeDefOf, shapesOfCategory, shapeSize } from '../model/shapes';
import type { FlowEdgeStyle, ShapeKind } from '../model/types';
import { ShapeGlyph } from './ShapeGlyph';

/** Estimated popup size, used to keep it inside the bounds */
const PICKER_W = 228;
const PICKER_H = 268;

/** Drag preview path: follows the current default line type (straight / step / smoothstep / bezier) */
function previewPath(
  type: FlowEdgeStyle['type'],
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): string {
  switch (type) {
    case 'straight':
      return `M ${x1} ${y1} L ${x2} ${y2}`;
    case 'bezier': {
      const dx = Math.max(30, Math.abs(x2 - x1) * 0.5);
      return `M ${x1} ${y1} C ${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2} ${y2}`;
    }
    case 'step': {
      const mx = (x1 + x2) / 2;
      return `M ${x1} ${y1} L ${mx} ${y1} L ${mx} ${y2} L ${x2} ${y2}`;
    }
    case 'smoothstep':
    default: {
      const mx = (x1 + x2) / 2;
      const sy = y2 >= y1 ? 1 : -1;
      const r = Math.max(0, Math.min(10, Math.abs(mx - x1), Math.abs(y2 - y1) / 2));
      return [
        `M ${x1} ${y1}`,
        `L ${mx - r} ${y1}`,
        `Q ${mx} ${y1} ${mx} ${y1 + sy * r}`,
        `L ${mx} ${y2 - sy * r}`,
        `Q ${mx} ${y2} ${mx + r} ${y2}`,
        `L ${x2} ${y2}`,
      ].join(' ');
    }
  }
}

/**
 * Hover quick-connect: hold and drag an arrow to draw a preview line (line type follows the toolbar); on release a connected node
 * and edge are created immediately and the shape picker opens (filtered to the source shape's category) — picking replaces the new node's type.
 */
export function QuickConnectOverlay() {
  const { t } = useTranslation();
  const { screenToFlowPosition } = useReactFlow();
  const rootRef = useRef<HTMLDivElement>(null);
  const draft = useQuickConnect((s) => s.draft);
  const picker = useQuickConnect((s) => s.picker);
  const closePicker = useQuickConnect((s) => s.closePicker);
  const nodes = useFlowStore((s) => s.nodes);
  const defaultEdge = useFlowStore((s) => s.defaultEdge);
  const edgeType = defaultEdge.type;

  const active = draft !== null;
  const pickerSource = picker ? nodes.find((n) => n.id === picker.sourceId) : undefined;
  const category = pickerSource ? shapeDefOf(pickerSource.data.kind)?.category : undefined;
  const shapes = category ? shapesOfCategory(category) : [];

  // While dragging: track the global pointer; on release create the node + edge immediately and open the picker
  useEffect(() => {
    if (!active) return;
    const onMove = (ev: PointerEvent) => useQuickConnect.getState().move(ev.clientX, ev.clientY);
    const onUp = (ev: PointerEvent) => {
      const st = useQuickConnect.getState();
      const d = st.draft;
      const root = rootRef.current;
      if (!d || !root) {
        st.cancel();
        return;
      }
      const rect = root.getBoundingClientRect();
      const all = useFlowStore.getState().nodes;
      const src = all.find((n) => n.id === d.sourceId);
      if (!src) {
        st.cancel();
        return;
      }
      const size = shapeSize(src.data.kind);
      let centerX: number;
      let centerY: number;
      if (d.moved) {
        const fp = screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
        centerX = fp.x;
        centerY = fp.y;
      } else {
        // Not dragged (a click on the arrow): place it outside the source shape in that direction
        const byId = new Map(all.map((n) => [n.id, n] as const));
        const abs = absolutePositionOf(src, byId);
        const gap = 48;
        const off = {
          up: { x: 0, y: -(size.height + gap) },
          down: { x: 0, y: size.height + gap },
          left: { x: -(size.width + gap), y: 0 },
          right: { x: size.width + gap, y: 0 },
        }[d.dir];
        centerX = abs.x + off.x + size.width / 2;
        centerY = abs.y + off.y + size.height / 2;
      }
      // Create the connected node and edge immediately (same type by default; the picker replaces the type afterwards)
      const nodeId = useFlowStore.getState().spawnConnectedNode(d.sourceId, {
        x: Math.round((centerX - size.width / 2) / 10) * 10,
        y: Math.round((centerY - size.height / 2) / 10) * 10,
      });
      if (!nodeId) {
        st.cancel();
        return;
      }
      const px = Math.min(
        Math.max(ev.clientX - rect.left, 8),
        Math.max(8, rect.width - PICKER_W - 8),
      );
      const py = Math.min(
        Math.max(ev.clientY - rect.top, 8),
        Math.max(8, rect.height - PICKER_H - 8),
      );
      st.openPicker({ sourceId: d.sourceId, nodeId, x: px, y: py });
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') useQuickConnect.getState().cancel();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('keydown', onKey);
    };
  }, [active, screenToFlowPosition]);

  const pick = (kind: ShapeKind) => {
    if (picker) useFlowStore.getState().changeNodeKind(picker.nodeId, kind);
    closePicker();
  };

  const rect = rootRef.current?.getBoundingClientRect();

  return (
    <div ref={rootRef} className="pointer-events-none absolute inset-0 z-40">
      {draft && rect ? (
        <svg className="absolute inset-0 h-full w-full">
          <path
            d={previewPath(
              edgeType,
              draft.startX - rect.left,
              draft.startY - rect.top,
              draft.curX - rect.left,
              draft.curY - rect.top,
            )}
            fill="none"
            stroke="#3B82F6"
            strokeWidth={1.5}
            strokeDasharray="5 4"
            strokeLinecap="round"
          />
          <circle cx={draft.curX - rect.left} cy={draft.curY - rect.top} r={3.5} fill="#3B82F6" />
        </svg>
      ) : null}

      {picker && category ? (
        <>
          <div
            className="pointer-events-auto absolute inset-0"
            onPointerDown={() => closePicker()}
          />
          <div
            data-testid="quick-picker"
            className="pointer-events-auto absolute w-[228px] rounded-xl border border-gray-200 bg-white/95 p-2 shadow-xl backdrop-blur dark:border-gray-700 dark:bg-gray-900/95"
            style={{ left: picker.x, top: picker.y }}
          >
            <div className="mb-1.5 px-0.5 text-[11px] font-semibold text-gray-500 dark:text-gray-400">
              {t(`tools.flowchart.cat_${category}`)}
            </div>
            <div className="grid max-h-56 grid-cols-5 gap-1.5 overflow-y-auto p-0.5">
              {shapes.map((def) => (
                <button
                  key={def.kind}
                  type="button"
                  title={t(`tools.flowchart.shape_${def.kind}`)}
                  onClick={() => pick(def.kind)}
                  className="flex cursor-pointer items-center justify-center rounded-lg border border-gray-200 bg-white p-1 transition-all hover:-translate-y-0.5 hover:border-blue-400 hover:shadow-sm dark:border-gray-700 dark:bg-gray-800/60"
                >
                  <ShapeGlyph def={def} className="h-6 w-6" />
                </button>
              ))}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

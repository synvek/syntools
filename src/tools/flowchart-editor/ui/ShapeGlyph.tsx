import type { FlowNodeStyle } from '../model/types';
import type { ShapeDef } from '../model/shapes';
import { drawDecor, drawShape } from '../nodes/shapeDraw';

/**
 * Shapes whose default internal spacing collapses at thumbnail size (the gap between internal edges becomes
 * narrower than the stroke, so lines visually merge). Thumbnails widen those gaps only; the canvas geometry
 * and the user-adjustable parameters stay untouched.
 */
function glyphStyleFor(def: ShapeDef, w: number, h: number): Partial<FlowNodeStyle> | undefined {
  switch (def.kind) {
    case 'flag':
      return { shapeParams: { flagPole: w * 0.16 } };
    case 'swimlane':
      return { shapeParams: { laneHeader: w * 0.24 } };
    case 'swimlaneV':
      return { shapeParams: { laneHeader: h * 0.24 } };
    case 'umlActiveClass':
      return { shapeParams: { activeClassInset: w * 0.15 } };
    default:
      return undefined;
  }
}

/**
 * Shape thumbnail: reuses the canvas drawing logic (`drawShape`) so previews match what gets drawn.
 * The sidebar shape library, the quick-connect picker and the right-click "change shape" menu all share this one implementation.
 *
 * Stroke widths are expressed relative to the longer side of the shape `viewBox` (the factor an SVG with
 * `preserveAspectRatio="meet"` in a square box scales by), so every shape renders with the same visual line
 * weight regardless of its native size or aspect ratio. Colors come from `flowchart.css` and follow the theme.
 */
export function ShapeGlyph({
  def,
  className = 'h-7 w-7',
}: {
  def: ShapeDef;
  /** Size class (defaults to the shape library's) */
  className?: string;
}) {
  const w = def.size.width;
  const h = def.size.height;
  const outlineStroke = Math.max(w, h) / 18;
  const glyphStyle = glyphStyleFor(def, w, h);
  // UML fork/join is a solid filled bar on the canvas; keep its thumbnail solid instead of the outline palette
  const solid = def.kind === 'umlForkJoin';
  // Text is a transparent rectangle on the canvas; thumbnails show a bold T so the entry stays recognizable
  if (def.kind === 'text') {
    return (
      <svg
        viewBox="0 0 24 24"
        className={`flow-shape-glyph overflow-visible ${className}`}
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
      >
        <g className="flow-shape-glyph__decor" strokeWidth={0}>
          <path d="M4 4 H20 V8 H14 V21 H10 V8 H4 Z" />
        </g>
      </svg>
    );
  }
  // Notes keep their paper palette in thumbnails, matching the default node style on the canvas instead of the shared blue outline
  const notePalette =
    def.kind === 'note' ? 'note' : def.kind === 'umlNote' ? 'uml-note' : undefined;
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className={`flow-shape-glyph${notePalette ? ` flow-shape-glyph--${notePalette}` : ''} overflow-visible ${className}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      <g
        className={`flow-shape-glyph__shape${solid ? ' flow-shape-glyph__shape--solid' : ''}`}
        strokeWidth={outlineStroke}
      >
        {drawShape(def, w, h, glyphStyle)}
      </g>
      {/* Overlay the internal decorations as on the canvas (separators, history H, event circles, etc.) to make thumbnails more recognizable */}
      <g className="flow-shape-glyph__decor" strokeWidth={outlineStroke * 0.8}>
        {drawDecor(def, w, h, glyphStyle, outlineStroke * 1.5)}
      </g>
    </svg>
  );
}

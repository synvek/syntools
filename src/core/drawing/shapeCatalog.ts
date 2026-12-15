import { SHAPE_DEFS, type ShapeGroup } from './shapeDefs';

/**
 * Shape library catalogue shared by the three editors' insert panels.
 *
 * Geometry and adjustment handles live in `shapeDefs.ts`; this module only derives the list and
 * grouping the panel renders. `labelKey` resolves under each tool's i18n namespace via the shared
 * label table in `shapeLabels.ts`.
 */
export interface ShapePreset {
  /** DrawingML preset geometry name, sharing values with import/export */
  prst: string;
  /** i18n key suffix (under the host tool namespace) */
  labelKey: string;
  /** Panel section */
  group: ShapeGroup;
}

export const SHAPE_PRESETS: ShapePreset[] = SHAPE_DEFS.map((def) => ({
  prst: def.prst,
  labelKey: def.labelKey,
  group: def.group,
}));

export const SHAPE_GROUPS: { id: ShapeGroup; labelKey: string }[] = [
  { id: 'basic', labelKey: 'shapeGroupBasic' },
  { id: 'arrow', labelKey: 'shapeGroupArrow' },
  { id: 'star', labelKey: 'shapeGroupStar' },
  { id: 'flowchart', labelKey: 'shapeGroupFlowchart' },
  { id: 'callout', labelKey: 'shapeGroupCallout' },
  { id: 'math', labelKey: 'shapeGroupMath' },
];

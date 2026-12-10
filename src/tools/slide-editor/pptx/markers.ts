/**
 * Element markers for the pptxgen channel (M2-1).
 *
 * The default export channel goes through pptxgenjs, which writes each element as a `p:sp` / `p:pic`
 * we cannot address afterwards — the only stable handle it lets us set is `p:cNvPr/@name`
 * (`objectName`, see `pptxgen.cjs:5400/5521/5170`). So the channel writes `syn:<elementId>` there,
 * post-processing uses it to find the node whose paint must be replaced (`paintPatch`), and this
 * module's `restoreElementNames` puts the user-visible name back before the package ships.
 *
 * Names have to survive, because our own importer reads `p:cNvPr/@name` into `element.name`: an
 * unnamed element is exported with `name=""`, which `nameOf()` in import.ts turns back into
 * "no name" — the same state the model was in.
 */
import type { SlideDoc, SlideElement } from '../model/types';
import { escapeXml } from './templates';

/** Prefix that marks a `p:cNvPr/@name` as "this is element <id>", not a user name */
export const ELEMENT_MARKER_PREFIX = 'syn:';

export function elementMarker(id: string): string {
  return `${ELEMENT_MARKER_PREFIX}${id}`;
}

/**
 * Marker suffix for the text box the pptxgen channel draws *on top of* a shape.
 *
 * pptxgenjs shapes cannot carry rich paragraphs, so a shape with text becomes two objects: the shape
 * itself (marker `syn:<id>`) and a separate text box. Without its own marker the text box would be
 * anonymous ("Text 3") and post-processing could not address its `p:txBody`; the suffix keeps the
 * ownership visible while `elementDisplayNames` maps it back to the same user name.
 */
export const TEXT_BOX_MARKER_SUFFIX = '#text';

export function textBoxMarker(id: string): string {
  return `${elementMarker(id)}${TEXT_BOX_MARKER_SUFFIX}`;
}

/** `undefined` when `name` is a real name (or missing) instead of a marker */
export function elementIdFromMarker(name: string | undefined): string | undefined {
  if (!name || !name.startsWith(ELEMENT_MARKER_PREFIX)) return undefined;
  return name.slice(ELEMENT_MARKER_PREFIX.length) || undefined;
}

/** Marker value → the element id it belongs to (`syn:<id>#text` → `<id>`) */
export function markerOwnerId(marker: string): string {
  return marker.endsWith(TEXT_BOX_MARKER_SUFFIX)
    ? marker.slice(0, -TEXT_BOX_MARKER_SUFFIX.length)
    : marker;
}

/**
 * Display name per element id, groups included. An element without a name maps to `''` so the
 * restore step can tell "known element with no name" from "unknown id".
 */
export function elementDisplayNames(doc: SlideDoc): Map<string, string> {
  const names = new Map<string, string>();
  const walk = (elements: SlideElement[]): void => {
    for (const element of elements) {
      names.set(element.id, element.name ?? '');
      // 形状的叠加文本框是同一元素的两个对象，导出后共用元素名
      names.set(`${element.id}${TEXT_BOX_MARKER_SUFFIX}`, element.name ?? '');
      if (element.type === 'group') walk(element.children);
    }
  };
  for (const slide of doc.slides) walk(slide.elements ?? []);
  return names;
}

const MARKER_ATTRIBUTE = new RegExp(`name="${ELEMENT_MARKER_PREFIX}([^"]*)"`, 'g');

/**
 * Rewrite `name="syn:<id>"` back to the model's display name.
 *
 * Unknown ids keep their marker on purpose: a marker in the final file means post-processing saw a
 * shape it could not attribute, and that is worth being visible rather than silently blanked.
 */
export function restoreElementNames(xml: string, names: Map<string, string>): string {
  return xml.replace(MARKER_ATTRIBUTE, (match, id: string) =>
    names.has(id) ? `name="${escapeXml(names.get(id) as string)}"` : match,
  );
}

/** `true` when the package still contains a marker (used by tests and by the export guard) */
export function containsElementMarker(xml: string): boolean {
  return xml.includes(`name="${ELEMENT_MARKER_PREFIX}`);
}

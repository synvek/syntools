/**
 * Tool ids that ship a hand-written guide (features, how-to steps, FAQ) in `toolGuides.ts`.
 *
 * Kept in its own tiny module so the runtime head sync (`core/seo/meta.ts`) and `ToolPage` can
 * check whether a tool has a guide without pulling the guide copy into the first-load bundle.
 */
export const TOOL_GUIDE_IDS = ['photo-restore', 'image-ocr'] as const;

export type ToolGuideId = (typeof TOOL_GUIDE_IDS)[number];

export function hasToolGuide(id: string | undefined): id is ToolGuideId {
  return Boolean(id) && (TOOL_GUIDE_IDS as readonly string[]).includes(id as string);
}

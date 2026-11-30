import { normalizeBackground } from '../core';
import { normalizeAnimationSteps, normalizeTransition } from './animation';
import { SCHEMA_VERSION } from './factory';
import { mediaKind } from './media';
import { normalizeSections } from './sections';
import type {
  Slide,
  SlideBackground,
  SlideDoc,
  SlideElement,
  SlideLayout,
  SlideMaster,
} from './types';

/**
 * Document schema migration.
 *
 * What changed in v2 vs v1:
 * - slide/layout/master backgrounds went from a "solid color string" to `Fill` (gradient support);
 * - chart / formula / icon elements were added (v1 data simply has none, no conversion needed);
 * - run-level extras (letter spacing/baseline/highlight/hyperlink) and element-level hyperlink/shadow, all optional.
 *
 * What changed in v3 vs v2:
 * - document-level `comments` threads (P1-2); older documents simply have none.
 *
 * What changed in v5 vs v4:
 * - document-level `sections` (P2-S6). Boundaries are re-anchored on read, so a draft written before a
 *   slide was deleted cannot point at a missing slide.
 *
 * What changed in v6 vs v5:
 * - `MediaAsset.kind` (M2-1)：音视频素材要和图片区分。旧文档按 `mime` 前缀回填一次，
 *   读取侧仍统一走 `mediaKind()`，所以这个字段只是缓存、不是唯一判据。
 *
 * Migration is **idempotent**: re-running it on normalized data changes nothing.
 * `.sld` project files and localStorage drafts share this entry point, so the read paths stay consistent.
 */

export const CURRENT_SCHEMA_VERSION = SCHEMA_VERSION;

/** Background normalization on read: old string → SolidFill, invalid values dropped */
function migrateBackground(bg: SlideBackground | undefined): SlideBackground | undefined {
  if (bg === undefined || bg === null) return undefined;
  if (typeof bg !== 'string') return bg;
  // Discard invalid colors (e.g. 'transparent' written by older versions) and fall back to master inheritance
  return normalizeBackground(bg) ?? undefined;
}

/** Element-level migration: v1→v2 only needs to keep group children recursively consistent for now */
function migrateElement(element: SlideElement): SlideElement {
  if (element.type === 'group' && Array.isArray(element.children)) {
    return { ...element, children: element.children.map(migrateElement) };
  }
  return element;
}

function migrateElements(elements: SlideElement[] | undefined): SlideElement[] {
  if (!Array.isArray(elements)) return [];
  return elements.map(migrateElement);
}

function migrateSlide(slide: Slide): Slide {
  // v4：动画/切换是纯可选字段；这里把 null、非法效果、越界时长一并清掉，
  // 免得播放层拿到 `duration: NaN` 后 tween 永远不结束。
  const transition = normalizeTransition(slide.transition);
  const animations = normalizeAnimationSteps(slide.animations);
  return {
    ...slide,
    background: migrateBackground(slide.background),
    elements: migrateElements(slide.elements),
    ...(transition ? { transition } : { transition: undefined }),
    ...(animations.length > 0 ? { animations } : { animations: undefined }),
  };
}

function migrateLayout(layout: SlideLayout): SlideLayout {
  return {
    ...layout,
    background: migrateBackground(layout.background),
    elements: migrateElements(layout.elements),
  };
}

function migrateMaster(master: SlideMaster): SlideMaster {
  return {
    ...master,
    background: migrateBackground(master.background),
    elements: migrateElements(master.elements),
  };
}

/** v6：给没有 `kind` 的素材按 MIME 回填一次（音视频与图片的分支全靠它） */
function migrateMedia(media: SlideDoc['media']): SlideDoc['media'] {
  const output: SlideDoc['media'] = {};
  for (const [id, asset] of Object.entries(media)) {
    output[id] = asset.kind ? asset : { ...asset, kind: mediaKind(asset) };
  }
  return output;
}

/**
 * Upgrade a SlideDoc from any historical version to the current schema.
 *
 * Minimal defenses against corrupt data: fill in empty containers when slides / masters / layouts / media
 * are missing, so the render layer can't crash on undefined (localStorage may hold half-written JSON).
 */
export function migrateDoc(input: SlideDoc): SlideDoc {
  if (!input || typeof input !== 'object') return input;
  if (input.schemaVersion === CURRENT_SCHEMA_VERSION) return input;

  const slides = Array.isArray(input.slides) ? input.slides.map(migrateSlide) : [];
  return {
    ...input,
    width: input.width || 1280,
    height: input.height || 720,
    masters: Array.isArray(input.masters) ? input.masters.map(migrateMaster) : [],
    layouts: Array.isArray(input.layouts) ? input.layouts.map(migrateLayout) : [],
    slides,
    media: input.media && typeof input.media === 'object' ? migrateMedia(input.media) : {},
    comments: Array.isArray(input.comments) ? input.comments : [],
    // Boundaries are re-anchored against the migrated slide list (dropped when their slide is gone)
    sections: normalizeSections(input.sections, slides),
    version: input.version || 1,
    schemaVersion: CURRENT_SCHEMA_VERSION,
  };
}

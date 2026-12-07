import { normalizeBackground } from '../core';
import type { MediaAsset, SlideBackground, SlideElement } from '../model/types';
import { extensionForMime } from '../model/media';

/**
 * Media relationship injection for the pptxgen channel (M3-4).
 *
 * pptxgenjs only embeds media for elements it draws itself (`addImage`). A shape or text box with a
 * picture fill (`fill.type === 'image'`) is painted afterwards by `paintPatch`, so its
 * `a:blip@r:embed` needs a relationship that nothing else creates. Three parts have to stay in sync
 * or PowerPoint reports a repair / shows an empty frame:
 *
 * 1. `ppt/media/imageN.ext` — the bytes;
 * 2. `ppt/slides/_rels/slideN.xml.rels` — `rId` → media;
 * 3. `[Content_Types].xml` — a `Default` entry for the extension.
 */

const IMAGE_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';

/** A media part added by the injection */
export interface InjectedMedia {
  /** Package path, e.g. `ppt/media/image3.png` */
  path: string;
  bytes: Uint8Array;
  mime: string;
}

export interface PictureFillMediaPlan {
  /** mediaId → `rId`, handed to `fillXml` */
  relMap: Map<string, string>;
  media: InjectedMedia[];
  /** `<Relationship .../>` entries to append before `</Relationships>` */
  relationships: string;
  /** Extensions that may still need a `Default` in `[Content_Types].xml` */
  extensions: { ext: string; mime: string }[];
  /** mediaIds whose bytes are missing from `doc.media` (the caller records a loss for them) */
  missing: string[];
}

/**
 * Picture-fill media ids referenced by a slide, group children and the page background included.
 *
 * A picture background is a `p:bgPr/a:blipFill` on the slide part, so its media needs exactly the
 * same treatment as a shape's picture fill — otherwise `fillXml` degrades it to `a:noFill` and the
 * page turns white on export.
 */
export function pictureFillMediaIds(
  elements: SlideElement[],
  background?: SlideBackground,
): string[] {
  const ids: string[] = [];
  const walk = (list: SlideElement[]): void => {
    for (const element of list) {
      if (element.type === 'group') {
        walk(element.children);
        continue;
      }
      if (element.type !== 'shape' && element.type !== 'text') continue;
      const fill = element.fill;
      if (fill?.type === 'image') ids.push(fill.mediaId);
    }
  };
  walk(elements);
  const pageFill = normalizeBackground(background);
  if (pageFill?.type === 'image') ids.push(pageFill.mediaId);
  return ids;
}

/** `image12` out of `image12.png`; anything else (e.g. `media1.mp4`) does not count */
function imageNumber(name: string): number {
  const match = /^image(\d+)\.[a-z0-9]+$/i.exec(name);
  return match ? Number(match[1]) : 0;
}

/**
 * Allocate `rId`s and package names for picture fills without touching the zip.
 *
 * New relationships continue after the highest `rId` already in the slide, and media names continue
 * after the highest `imageN` in the package — pptxgenjs' own pictures keep working untouched.
 */
export function planPictureFillMedia(options: {
  mediaIds: string[];
  media: Record<string, MediaAsset>;
  /** The slide's current `.rels` content (may be empty) */
  relsXml: string;
  /** Existing `ppt/media/` file names, without the directory */
  mediaPartNames: string[];
}): PictureFillMediaPlan {
  const { mediaIds, media, relsXml } = options;

  const usedRelIds = [...relsXml.matchAll(/Id="rId(\d+)"/g)].map((match) => Number(match[1]));
  let nextRelId = (usedRelIds.length > 0 ? Math.max(...usedRelIds) : 0) + 1;

  const usedNames = new Set(options.mediaPartNames);
  let nextImage = options.mediaPartNames.reduce((max, name) => Math.max(max, imageNumber(name)), 0);

  const relMap = new Map<string, string>();
  const injected: InjectedMedia[] = [];
  const relationships: string[] = [];
  const extensions: { ext: string; mime: string }[] = [];
  const missing: string[] = [];

  for (const mediaId of new Set(mediaIds)) {
    const asset = media[mediaId];
    if (!asset?.bytes) {
      missing.push(mediaId);
      continue;
    }
    const ext = extensionForMime(asset.mime);
    let name = '';
    do {
      nextImage += 1;
      name = `image${nextImage}.${ext}`;
    } while (usedNames.has(name));
    usedNames.add(name);

    const rId = `rId${nextRelId}`;
    nextRelId += 1;
    relMap.set(mediaId, rId);
    injected.push({ path: `ppt/media/${name}`, bytes: asset.bytes, mime: asset.mime });
    relationships.push(
      `<Relationship Id="${rId}" Type="${IMAGE_REL_TYPE}" Target="../media/${name}"/>`,
    );
    if (!extensions.some((item) => item.ext === ext)) extensions.push({ ext, mime: asset.mime });
  }

  return {
    relMap,
    media: injected,
    relationships: relationships.join(''),
    extensions,
    missing,
  };
}

/** Add missing `<Default Extension="…"/>` entries; returns the input when nothing is missing */
export function withMediaContentTypes(
  xml: string,
  extensions: { ext: string; mime: string }[],
): string {
  const additions = extensions
    .filter((item) => !new RegExp(`<Default[^>]*Extension="${item.ext}"`, 'i').test(xml))
    .map((item) => `<Default Extension="${item.ext}" ContentType="${item.mime}"/>`)
    .join('');
  return additions ? xml.replace('</Types>', `${additions}</Types>`) : xml;
}

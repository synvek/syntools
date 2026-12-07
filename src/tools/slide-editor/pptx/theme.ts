import { createDefaultTheme } from '../model/factory';
import type { SlideTheme, ThemeFonts } from '../model/types';
import { resolveColorNode, type Palette } from './color';
import {
  attr,
  childOf,
  childrenOf,
  findFirst,
  localNameOf,
  numAttr,
  parseXml,
  relAttr,
  type XmlNode,
} from './xml';

/**
 * theme1.xml parsing: color scheme (clrScheme), font scheme (fontScheme), format scheme (fmtScheme).
 * Any parse failure falls back to the built-in default theme so import never breaks.
 */

const SCHEME_KEYS = [
  'dk1',
  'lt1',
  'dk2',
  'lt2',
  'accent1',
  'accent2',
  'accent3',
  'accent4',
  'accent5',
  'accent6',
  'hlink',
  'folHlink',
];

export function parseClrScheme(node: XmlNode | undefined, into: Palette): Palette {
  for (const entry of childrenOf(node)) {
    const key = localNameOf(entry);
    if (!SCHEME_KEYS.includes(key)) continue;
    const resolved = resolveColorNode(entry, into);
    if (resolved) into[key] = resolved.color;
  }
  return into;
}

function parseFonts(node: XmlNode | undefined): ThemeFonts {
  const pick = (tag: string) => attr(childOf(node, tag), 'typeface');
  return {
    latin: pick('latin') ?? 'Arial',
    ea: pick('ea'),
    cs: pick('cs'),
  };
}

export function parseTheme(text: string): SlideTheme {
  const fallback = createDefaultTheme();
  const root = parseXml(text);
  const themeNode = childrenOf(root[0]).find((node) => localNameOf(node) === 'theme') ?? root[0];
  const elements = childOf(themeNode, 'themeElements');
  const palette = parseClrScheme(childOf(elements, 'clrScheme'), { ...fallback.colors });
  const fontSchemeNode = childOf(elements, 'fontScheme');
  return {
    name: attr(themeNode, 'name') ?? fallback.name,
    colors: palette,
    majorFont: parseFonts(childOf(fontSchemeNode, 'majorFont')),
    minorFont: parseFonts(childOf(fontSchemeNode, 'minorFont')),
  };
}

/**
 * Representative colour of `p:bg` — used for `p:bgRef` (Background Styles), which carries a colour
 * instead of a fill element. Full fills (gradients / pictures) are parsed by the importer.
 */
export function parseBackgroundColor(
  node: XmlNode | undefined,
  palette: Palette,
): string | undefined {
  const fill = childOf(node, 'bgPr') ?? childOf(node, 'bgRef') ?? childOf(node, 'bg');
  const target = fill ?? node;
  // `p:bgRef` (PowerPoint's "Background Styles") carries its color directly instead of a solidFill
  const bgRef = localNameOf(target) === 'bgRef' ? target : findFirst(target, 'bgRef');
  const clr = findFirst(target, 'solidFill') ?? findFirst(target, 'gradFill');
  const colorNode = clr ?? bgRef;
  if (!colorNode) return undefined;
  const stop = findFirst(colorNode, 'gs');
  return resolveColorNode(stop ?? colorNode, palette)?.color;
}

/** Rel id of the image backfill inside p:bg (blipFill/blip r:embed) */
export function parseBackgroundBlip(node: XmlNode | undefined): string | undefined {
  const blip = findFirst(node, 'blip');
  return blip ? (relAttr(blip, 'embed') ?? relAttr(blip, 'link')) : undefined;
}

/** Color group definition: <a:fills><a:blipFill><a:blip r:embed="rId2"/></a:blipFill>... */
export function parseFillOverrideRef(node: XmlNode | undefined): string | undefined {
  const blip = findFirst(node, 'blip');
  return blip ? relAttr(blip, 'embed') : undefined;
}

/** Read the "placeholder → scheme color" mapping from clrMap */
export function parseClrMap(node: XmlNode | undefined): Palette {
  if (!node) return {};
  const map: Palette = {};
  for (const key of Object.keys(node[':@'] ?? {})) {
    const schemeKey = (node[':@'][key] as string | undefined)?.replace('@_', '');
    if (!schemeKey) continue;
    map[key.replace('@_', '')] = schemeKey;
  }
  return map;
}

/**
 * ECMA-376 default slot for each alias: `<p:clrMap>` may only be absent in broken packages, and
 * PowerPoint then falls back to exactly this mapping.
 */
const DEFAULT_CLR_MAP: Palette = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' };

/**
 * Expand `bg1/tx1/bg2/tx2` into the concrete theme slots named by `p:clrMap`.
 *
 * Those four names are *aliases*, not palette entries: `<a:schemeClr val="bg1"/>` means "whatever
 * the master mapped bg1 to" (normally lt1). Without this expansion `resolveColorNode` finds no
 * `bg1` entry and falls back to `phClr`, which is black — a dark master background on every slide
 * that carries no `p:bg` of its own, even though PowerPoint paints it white.
 */
export function applyClrMap(colors: Palette, mapping: Palette | undefined): Palette {
  const aliases = { ...DEFAULT_CLR_MAP, ...(mapping ?? {}) };
  const palette: Palette = { ...colors };
  for (const [alias, target] of Object.entries(aliases)) {
    const color = colors[target];
    // A clrMap pointing at a slot the theme doesn't define leaves the alias unset on purpose:
    // schemeClr then degrades to phClr instead of inventing a color.
    if (color) palette[alias] = color;
  }
  return palette;
}

/** Size multiplier in attributes like <a:latin> (common as sz in txPr) */
export function readFontSize(node: XmlNode | undefined): number | undefined {
  const raw = numAttr(node, 'sz');
  return raw === undefined ? undefined : raw / 100;
}

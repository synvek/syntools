import {
  applyColorTransform,
  EMU_PER_PX,
  emuToPx,
  normalizeHex,
} from '../../../core/drawing/geometry';
import { attr, childOf, childrenOf, localNameOf, numAttr, relAttr, type XmlNode } from './xml';
import type { SoftEdgeStyle } from '../model/types';

/**
 * DrawingML color parsing (ECMA-376 §20.1.2.3):
 * six value kinds — srgbClr / schemeClr / prstClr / sysClr / scrgbClr / hslClr —
 * plus lumMod / lumOff / shade / tint / alpha corrections.
 * schemeClr needs the theme palette; unresolved colors degrade gracefully and never throw.
 */

export type Palette = Record<string, string>;

export interface ResolvedColor {
  color: string;
  alpha?: number;
}

const PRESET_COLORS: Record<string, string> = {
  aliceBlue: '#F0F8FF',
  antiqueWhite: '#FAEBD7',
  aqua: '#00FFFF',
  aquamarine: '#7FFFD4',
  azure: '#F0FFFF',
  beige: '#F5F5DC',
  bisque: '#FFE4C4',
  black: '#000000',
  blanchedAlmond: '#FFEBCD',
  blue: '#0000FF',
  blueViolet: '#8A2BE2',
  brown: '#A52A2A',
  burlyWood: '#DEB887',
  cadetBlue: '#5F9EA0',
  chartreuse: '#7FFF00',
  chocolate: '#D2691E',
  coral: '#FF7F50',
  cornflowerBlue: '#6495ED',
  cornsilk: '#FFF8DC',
  crimson: '#DC143C',
  cyan: '#00FFFF',
  darkBlue: '#00008B',
  darkCyan: '#008B8B',
  darkGray: '#A9A9A9',
  darkGreen: '#006400',
  darkKhaki: '#BDB76B',
  darkMagenta: '#8B008B',
  darkOliveGreen: '#556B2F',
  darkOrange: '#FF8C00',
  darkOrchid: '#9932CC',
  darkRed: '#8B0000',
  darkSalmon: '#E9967A',
  darkSeaGreen: '#8FBC8F',
  darkSlateBlue: '#483D8B',
  darkSlateGray: '#2F4F4F',
  darkTurquoise: '#00CED1',
  darkViolet: '#9400D3',
  deepPink: '#FF1493',
  deepSkyBlue: '#00BFFF',
  dimGray: '#696969',
  dodgerBlue: '#1E90FF',
  firebrick: '#B22222',
  floralWhite: '#FFFAF0',
  forestGreen: '#228B22',
  fuchsia: '#FF00FF',
  gainsboro: '#DCDCDC',
  ghostWhite: '#F8F8FF',
  gold: '#FFD700',
  goldenrod: '#DAA520',
  gray: '#808080',
  green: '#008000',
  greenYellow: '#ADFF2F',
  honeydew: '#F0FFF0',
  hotPink: '#FF69B4',
  indianRed: '#CD5C5C',
  indigo: '#4B0082',
  ivory: '#FFFFF0',
  khaki: '#F0E68C',
  lavender: '#E6E6FA',
  lavenderBlush: '#FFF0F5',
  lawnGreen: '#7CFC00',
  lemonChiffon: '#FFFACD',
  lightBlue: '#ADD8E6',
  lightCoral: '#F08080',
  lightCyan: '#E0FFFF',
  lightGoldenrodYellow: '#FAFAD2',
  lightGray: '#D3D3D3',
  lightGreen: '#90EE90',
  lightPink: '#FFB6C1',
  lightSalmon: '#FFA07A',
  lightSeaGreen: '#20B2AA',
  lightSkyBlue: '#87CEFA',
  lightSlateGray: '#778899',
  lightSteelBlue: '#B0C4DE',
  lightYellow: '#FFFFE0',
  lime: '#00FF00',
  limeGreen: '#32CD32',
  linen: '#FAF0E6',
  magenta: '#FF00FF',
  maroon: '#800000',
  mediumAquamarine: '#66CDAA',
  mediumBlue: '#0000CD',
  mediumOrchid: '#BA55D3',
  mediumPurple: '#9370DB',
  mediumSeaGreen: '#3CB371',
  mediumSlateBlue: '#7B68EE',
  mediumSpringGreen: '#00FA9A',
  mediumTurquoise: '#48D1CC',
  mediumVioletRed: '#C71585',
  midnightBlue: '#191970',
  mintCream: '#F5FFFA',
  mistyRose: '#FFE4E1',
  moccasin: '#FFE4B5',
  navajoWhite: '#FFDEAD',
  navy: '#000080',
  oldLace: '#FDF5E6',
  olive: '#808000',
  oliveDrab: '#6B8E23',
  orange: '#FFA500',
  orangeRed: '#FF4500',
  orchid: '#DA70D6',
  paleGoldenrod: '#EEE8AA',
  paleGreen: '#98FB98',
  paleTurquoise: '#AFEEEE',
  paleVioletRed: '#DB7093',
  papayaWhip: '#FFEFD5',
  peachPuff: '#FFDAB9',
  peru: '#CD853F',
  pink: '#FFC0CB',
  plum: '#DDA0DD',
  powderBlue: '#B0E0E6',
  purple: '#800080',
  red: '#FF0000',
  rosyBrown: '#BC8F8F',
  royalBlue: '#4169E1',
  saddleBrown: '#8B4513',
  salmon: '#FA8072',
  sandyBrown: '#F4A460',
  seaGreen: '#2E8B57',
  seaShell: '#FFF5EE',
  sienna: '#A0522D',
  silver: '#C0C0C0',
  skyBlue: '#87CEEB',
  slateBlue: '#6A5ACD',
  slateGray: '#708090',
  snow: '#FFFAFA',
  springGreen: '#00FF7F',
  steelBlue: '#4682B4',
  tan: '#D2B48C',
  teal: '#008080',
  thistle: '#D8BFD8',
  tomato: '#FF6347',
  turquoise: '#40E0D0',
  violet: '#EE82EE',
  wheat: '#F5DEB3',
  white: '#FFFFFF',
  whiteSmoke: '#F5F5F5',
  yellow: '#FFFF00',
  yellowGreen: '#9ACD32',
};

const ALPHA_SCALE = 100000;

/** Read the lumMod/lumOff/shade/tint/alpha correction parameters */
function readTransform(node: XmlNode) {
  return {
    lumMod: numAttr(childOf(node, 'lumMod'), 'val'),
    lumOff: numAttr(childOf(node, 'lumOff'), 'val'),
    shade: numAttr(childOf(node, 'shade'), 'val'),
    tint: numAttr(childOf(node, 'tint'), 'val'),
    alphaRaw: numAttr(childOf(node, 'alpha'), 'val'),
  };
}

function hexFromScrgb(node: XmlNode): string | null {
  const to255 = (raw: string | undefined) => {
    const value = Number(raw ?? '');
    if (!Number.isFinite(value)) return 0;
    return Math.round(Math.min(1, Math.max(0, value / 100000)) * 255);
  };
  const [r, g, b] = [attr(node, 'r'), attr(node, 'g'), attr(node, 'b')];
  const toHex = (n: number) => n.toString(16).padStart(2, '0');
  return normalizeHex(`#${toHex(to255(r))}${toHex(to255(g))}${toHex(to255(b))}`);
}

/** HSL → RGB (DrawingML hslClr, units of 1/60000 degree / permille) */
function hexFromHsl(node: XmlNode): string | null {
  const hue = numAttr(node, 'hue') ?? 0;
  const sat = (numAttr(node, 'sat') ?? 0) / 100000;
  const lum = (numAttr(node, 'lum') ?? 0) / 100000;
  const h = ((hue / 60000) % 360) / 360;
  const c = (1 - Math.abs(2 * lum - 1)) * sat;
  const hp = h * 6;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let rgb: [number, number, number];
  if (hp < 1) rgb = [c, x, 0];
  else if (hp < 2) rgb = [x, c, 0];
  else if (hp < 3) rgb = [0, c, x];
  else if (hp < 4) rgb = [0, x, c];
  else if (hp < 5) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  const m = lum - c / 2;
  const toHex = (n: number) =>
    Math.round((n + m) * 255)
      .toString(16)
      .padStart(2, '0');
  return normalizeHex(`#${rgb.map(toHex).join('')}`);
}

/** Parse any "color container" node (srgbClr / schemeClr / …) into RGB + alpha */
export function resolveColorNode(
  node: XmlNode | undefined,
  palette: Palette,
): ResolvedColor | undefined {
  if (!node) return undefined;
  for (const childItem of childrenOf(node)) {
    const kind = localNameOf(childItem);
    const transform = readTransform(childItem);
    let base: string | undefined | null;
    if (kind === 'srgbClr') base = normalizeHex(attr(childItem, 'val'));
    else if (kind === 'schemeClr') {
      const key = attr(childItem, 'val') ?? 'dk1';
      base = palette[key] ?? palette.phClr ?? undefined;
    } else if (kind === 'sysClr') {
      base = normalizeHex(attr(childItem, 'lastClr')) ?? normalizeHex('#000000');
    } else if (kind === 'prstClr') {
      base = PRESET_COLORS[attr(childItem, 'val') ?? ''] ?? undefined;
    } else if (kind === 'scrgbClr') base = hexFromScrgb(childItem);
    else if (kind === 'hslClr') base = hexFromHsl(childItem);
    if (base) {
      const color = applyColorTransform(base, transform);
      const alpha =
        transform.alphaRaw === undefined
          ? undefined
          : Math.min(1, transform.alphaRaw / ALPHA_SCALE);
      return { color, alpha };
    }
  }
  return undefined;
}

/** Parse a fill node (solidFill / gradFill / noFill / blipFill) */
export interface ParsedFill {
  type: 'none' | 'solid' | 'gradient' | 'pattern' | 'image';
  color?: string;
  alpha?: number;
  stops?: { offset: number; color: string }[];
  angle?: number;
  /** Pattern fill (P2-S4): preset id plus the two inks */
  pattern?: { prst: string; fgColor: string; bgColor: string };
  /** Picture fill (S4.2): the blip relationship has to be resolved by the importer (async media read) */
  blip?: { rId: string; mode: 'stretch' | 'tile'; scale?: number; alpha?: number };
}

export function parseShapeFill(node: XmlNode | undefined, palette: Palette): ParsedFill {
  if (!node) return { type: 'none' };
  for (const childItem of childrenOf(node)) {
    const kind = localNameOf(childItem);
    if (kind === 'noFill') return { type: 'none' };
    if (kind === 'blipFill') {
      const blip = childOf(childItem, 'blip');
      const rId = relAttr(blip, 'embed') ?? relAttr(blip, 'link');
      if (!rId) return { type: 'none' };
      // a:tile sx/sy are thousandths of a percent: 100000 = 100%
      const tile = childOf(childItem, 'tile');
      const scale = numAttr(tile, 'sx');
      const alphaAmt = numAttr(childOf(blip, 'alphaModFix'), 'amt');
      return {
        type: 'image',
        blip: {
          rId,
          mode: tile ? 'tile' : 'stretch',
          scale: tile ? Math.max(1, Math.round((scale ?? 100000) / 1000)) : undefined,
          alpha: alphaAmt === undefined ? undefined : Math.min(1, Math.max(0, alphaAmt / 100000)),
        },
      };
    }
    if (kind === 'pattFill') {
      const prst = attr(childItem, 'prst');
      if (!prst) return { type: 'none' };
      const fg = resolveColorNode(childOf(childItem, 'fgClr'), palette);
      const bg = resolveColorNode(childOf(childItem, 'bgClr'), palette);
      return {
        type: 'pattern',
        pattern: {
          prst,
          fgColor: fg?.color ?? '#000000',
          bgColor: bg?.color ?? '#FFFFFF',
        },
      };
    }
    if (kind === 'solidFill') {
      const resolved = resolveColorNode(childItem, palette);
      if (resolved) return { type: 'solid', color: resolved.color, alpha: resolved.alpha };
      return { type: 'none' };
    }
    if (kind === 'gradFill') {
      const stops: { offset: number; color: string }[] = [];
      // The stops sit in `a:gsLst`, not directly under `a:gradFill` — reading the direct children
      // found no `a:gs` at all and the whole fill degraded to "none" (blank shape in PowerPoint files)
      for (const stopNode of childrenOf(childOf(childItem, 'gsLst'))) {
        if (localNameOf(stopNode) !== 'gs') continue;
        const pos = numAttr(stopNode, 'pos') ?? 0;
        const resolved = resolveColorNode(stopNode, palette);
        if (resolved)
          stops.push({ offset: Math.min(1, Math.max(0, pos / 100000)), color: resolved.color });
      }
      const lin = childOf(childItem, 'lin');
      const angle = numAttr(lin, 'ang');
      if (stops.length >= 2) {
        return { type: 'gradient', stops, angle: angle === undefined ? undefined : angle / 60000 };
      }
      if (stops.length === 1) return { type: 'solid', ...stops[0] };
    }
  }
  return { type: 'none' };
}

/** Parse `a:effectLst/a:outerShdw` (the only effect the model carries) */
export interface ParsedShadow {
  color: string;
  blur: number;
  offsetX: number;
  offsetY: number;
  opacity?: number;
}

/** Outer glow parsed from `a:glow` */
export interface ParsedGlow {
  color: string;
  /** Halo radius in canvas px */
  radius: number;
  /** 0~1 */
  opacity?: number;
}

export function parseShadow(spPr: XmlNode | undefined, palette: Palette): ParsedShadow | undefined {
  const effect = childOf(spPr, 'effectLst');
  const shadow = effect ? childOf(effect, 'outerShdw') : undefined;
  if (!shadow) return undefined;

  const resolved = resolveColorNode(shadow, palette);
  // `dist` + `dir` are polar; the model stores the cartesian offset the writer derives them from.
  // `a:outerShdw@dir` is a ST_PositiveFixedAngle: clockwise from the 3 o'clock position, so 45°
  // (2700000) is PowerPoint's "Offset Bottom Right" preset → +x / +y.
  const distPx = (numAttr(shadow, 'dist') ?? 0) / EMU_PER_PX;
  const radians = ((numAttr(shadow, 'dir') ?? 0) / 60000) * (Math.PI / 180);
  return {
    color: resolved?.color ?? '#000000',
    blur: emuToPx(numAttr(shadow, 'blurRad') ?? 0),
    offsetX: Math.round(distPx * Math.cos(radians)),
    offsetY: Math.round(distPx * Math.sin(radians)),
    opacity: resolved?.alpha,
  };
}

/**
 * Parse `a:effectLst/a:glow` (P2-S3). `rad` is EMU; the model stores canvas px like the shadow does.
 */
export function parseGlow(spPr: XmlNode | undefined, palette: Palette): ParsedGlow | undefined {
  const effect = childOf(spPr, 'effectLst');
  const glow = effect ? childOf(effect, 'glow') : undefined;
  if (!glow) return undefined;
  const resolved = resolveColorNode(glow, palette);
  const radius = emuToPx(numAttr(glow, 'rad') ?? 0);
  // A zero-radius glow renders as nothing; keeping it would export a meaningless a:glow
  if (radius <= 0) return undefined;
  return {
    color: resolved?.color ?? '#000000',
    radius,
    opacity: resolved?.alpha,
  };
}

/**
 * Parse `a:effectLst/a:innerShdw` (P2-S3.3). Same polar encoding as `a:outerShdw`; a shadow with
 * neither blur nor offset paints nothing in our renderer, so it is dropped on import instead of
 * being round-tripped forever (same rule as `a:glow rad=0` / `a:softEdge rad=0`).
 */
export function parseInnerShadow(
  spPr: XmlNode | undefined,
  palette: Palette,
): ParsedShadow | undefined {
  const effect = childOf(spPr, 'effectLst');
  const inner = effect ? childOf(effect, 'innerShdw') : undefined;
  if (!inner) return undefined;
  const resolved = resolveColorNode(inner, palette);
  const distPx = (numAttr(inner, 'dist') ?? 0) / EMU_PER_PX;
  const radians = ((numAttr(inner, 'dir') ?? 0) / 60000) * (Math.PI / 180);
  const blur = emuToPx(numAttr(inner, 'blurRad') ?? 0);
  const offsetX = Math.round(distPx * Math.cos(radians));
  const offsetY = Math.round(distPx * Math.sin(radians));
  if (blur <= 0 && offsetX === 0 && offsetY === 0) return undefined;
  return {
    color: resolved?.color ?? '#000000',
    blur,
    offsetX,
    offsetY,
    opacity: resolved?.alpha,
  };
}

/**
 * Parse `a:effectLst/a:softEdge` (P2-S3.2). The element carries only `rad`; a zero radius is the
 * untouched silhouette, so it is dropped instead of being round-tripped forever.
 */
export function parseSoftEdge(spPr: XmlNode | undefined): SoftEdgeStyle | undefined {
  const effect = childOf(spPr, 'effectLst');
  const softEdge = effect ? childOf(effect, 'softEdge') : undefined;
  if (!softEdge) return undefined;
  const radius = emuToPx(numAttr(softEdge, 'rad') ?? 0);
  if (radius <= 0) return undefined;
  return { radius };
}

/** Parse a stroke node (a:ln) */
export interface ParsedStroke {
  color: string;
  width: number;
  dash?: number[];
}

export function parseStroke(node: XmlNode | undefined, palette: Palette): ParsedStroke | undefined {
  if (!node) return undefined;
  // DrawingML stroke widths are in EMU (12700 EMU = 1pt); convert them to canvas px (96dpi)
  const widthEmu = numAttr(node, 'w') ?? 12700;
  const widthPx = (widthEmu / 12700) * (96 / 72);
  const fill = childrenNamedFirst(node, ['solidFill', 'gradFill', 'noFill']);
  if (!fill || localNameOf(fill) === 'noFill') return undefined;
  const resolved = resolveColorNode(fill, palette);
  const dashNode = childrenOf(node).find((item) => localNameOf(item) === 'prstDash');
  const dashKey = dashNode ? attr(dashNode, 'val') : undefined;
  return {
    color: resolved?.color ?? '#000000',
    width: Math.max(0.5, Math.round(widthPx * 100) / 100),
    dash: dashKey ? DASH_PATTERNS[dashKey] : undefined,
  };
}

function childrenNamedFirst(node: XmlNode, tags: string[]): XmlNode | undefined {
  return childrenOf(node).find((item) => tags.includes(localNameOf(item)));
}

const DASH_PATTERNS: Record<string, number[]> = {
  dash: [8, 4],
  dashDot: [8, 4, 2, 4],
  dot: [2, 3],
  lgDash: [16, 6],
  lgDashDot: [16, 6, 2, 6],
  lgDashDotDot: [16, 6, 2, 6, 2, 6],
  sysDash: [4, 3],
  sysDashDot: [4, 3, 2, 3],
  sysDot: [2, 2],
};

/**
 * Inverse of DASH_PATTERNS: a model dash array → `a:prstDash/@val`.
 *
 * The model only keeps the numeric pattern, so an exact match recovers the original preset name and
 * anything else falls back to "dash" (still dashed, which is what the canvas shows).
 */
export function dashPresetName(dash: number[] | undefined): string | undefined {
  if (!dash || dash.length === 0) return undefined;
  const key = dash.join(',');
  for (const [name, pattern] of Object.entries(DASH_PATTERNS)) {
    if (pattern.join(',') === key) return name;
  }
  return 'dash';
}

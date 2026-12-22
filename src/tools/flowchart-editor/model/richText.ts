/**
 * Node label rich-text helpers.
 *
 * `FlowNodeStyle` keeps the whole-node base typography (font size / family, bold, italic, underline,
 * strike, text color) for backward compatibility; a node edited in place additionally stores
 * `data.textRuns` for per-character formatting. Runs hold their effective style (base + overrides),
 * matching the shared rich-text model used by the other shape editors.
 */

import {
  applyStyleToAllRuns,
  cleanStyle,
  mergeRichTextStyle,
  normalizeRichTextRuns,
  runsFromText,
  styleOfRun,
  type RichTextRun,
  type RichTextStyle,
} from '@/core/richText/runs';
import type { FlowNodeData, FlowNodeStyle } from './types';

/** Base rich-text style of a node label, derived from the node style */
export function nodeLabelBaseStyle(style: FlowNodeStyle): RichTextStyle {
  const base: RichTextStyle = {
    bold: style.bold === true,
    italic: style.italic === true,
    underline: style.underline === true,
    strike: style.strike === true,
    size: style.fontSize,
    color: style.textColor ?? style.stroke,
  };
  if (style.fontFamily) base.font = style.fontFamily;
  return base;
}

/** Materialize the node label runs: stored rich runs, otherwise one run of the legacy plain label */
export function nodeLabelRuns(
  data: Pick<FlowNodeData, 'label' | 'style' | 'textRuns'>,
): RichTextRun[] {
  if (data.textRuns && data.textRuns.length > 0) return normalizeRichTextRuns(data.textRuns);
  return runsFromText(data.label ?? '', nodeLabelBaseStyle(data.style));
}

/** Whether any run differs from the base style (i.e. the runs must be persisted) */
export function hasRichLabelStyle(runs: readonly RichTextRun[], base: RichTextStyle): boolean {
  if (!runs.some((run) => run.text.length > 0)) return false;
  return runs.some((run) => !stylesEqual(styleOfRun(run), base));
}

export function stylesEqual(a: RichTextStyle, b: RichTextStyle): boolean {
  return JSON.stringify(cleanStyle(a)) === JSON.stringify(cleanStyle(b));
}

/** Clone runs for persistence / copy so nodes never share mutable run arrays */
export function cloneTextRuns(runs: readonly RichTextRun[] | undefined): RichTextRun[] | undefined {
  if (!runs || runs.length === 0) return undefined;
  return runs.map((run) => ({ ...run }));
}

/** Map a rich-text style patch to the node style fields that represent the whole-node base style */
export function nodeStylePatchFromRich(patch: RichTextStyle): Partial<FlowNodeStyle> {
  const out: Partial<FlowNodeStyle> = {};
  if (patch.bold !== undefined) out.bold = patch.bold;
  if (patch.italic !== undefined) out.italic = patch.italic;
  if (patch.underline !== undefined) out.underline = patch.underline;
  if (patch.strike !== undefined) out.strike = patch.strike;
  if (patch.size !== undefined) out.fontSize = patch.size;
  if (patch.color !== undefined) out.textColor = patch.color;
  if (patch.font !== undefined) out.fontFamily = patch.font;
  return out;
}

/**
 * Apply a base-style patch to node data; when the node already carries rich runs, the same patch is
 * applied to every run as well so per-character formatting is preserved and base changes stay in sync.
 */
export function applyNodeStylePatch(
  data: FlowNodeData,
  stylePatch: Partial<FlowNodeStyle>,
): FlowNodeData {
  const style: FlowNodeStyle = { ...data.style, ...stylePatch };
  let textRuns = data.textRuns;
  if (textRuns && textRuns.length > 0) {
    const has = (key: keyof FlowNodeStyle) => Object.prototype.hasOwnProperty.call(stylePatch, key);
    const richPatch: RichTextStyle = {};
    let touched = false;
    if (has('bold')) {
      richPatch.bold = style.bold === true;
      touched = true;
    }
    if (has('italic')) {
      richPatch.italic = style.italic === true;
      touched = true;
    }
    if (has('underline')) {
      richPatch.underline = style.underline === true;
      touched = true;
    }
    if (has('strike')) {
      richPatch.strike = style.strike === true;
      touched = true;
    }
    if (has('fontSize') && style.fontSize !== undefined) {
      richPatch.size = style.fontSize;
      touched = true;
    }
    if (has('fontFamily') && style.fontFamily !== undefined) {
      richPatch.font = style.fontFamily;
      touched = true;
    }
    if (has('textColor') || has('stroke')) {
      richPatch.color = style.textColor ?? style.stroke;
      touched = true;
    }
    if (touched) textRuns = applyStyleToAllRuns(textRuns, richPatch);
    if (has('fontFamily') && style.fontFamily === undefined) {
      // The shared patch helper only merges defined values, so remove the font override explicitly
      textRuns = textRuns.map((run) => {
        const { font: _font, ...rest } = run;
        void _font;
        return rest;
      });
    }
  }
  return textRuns ? { ...data, style, textRuns } : { ...data, style };
}

/** CSS for one run, emitting only properties that differ from the container base (keeps inheritance intact) */
export function richRunStyle(
  base: RichTextStyle,
  run: RichTextRun,
  sizeScale = 1,
): Record<string, string | number> {
  const eff = mergeRichTextStyle(base, styleOfRun(run));
  const css: Record<string, string | number> = {};
  if (eff.bold !== base.bold) css.fontWeight = eff.bold ? 700 : 400;
  if (eff.italic !== base.italic) css.fontStyle = eff.italic ? 'italic' : 'normal';
  const decorationOf = (style: RichTextStyle) =>
    [style.underline ? 'underline' : '', style.strike ? 'line-through' : '']
      .filter(Boolean)
      .join(' ');
  const decoration = decorationOf(eff);
  // Always emit the effective decoration on the run: ancestor decorations propagate and cannot be
  // cancelled by a descendant `none`, so partial un-underline needs the span itself to own it.
  if (decoration || decorationOf(base)) css.textDecoration = decoration || 'none';
  if (eff.size !== undefined && eff.size !== base.size) css.fontSize = `${eff.size * sizeScale}px`;
  if (eff.color !== base.color && eff.color) css.color = eff.color;
  if (eff.font !== base.font && eff.font) css.fontFamily = eff.font;
  if (eff.highlight) css.backgroundColor = eff.highlight;
  if (eff.baseline !== undefined && eff.baseline !== 0) {
    css.verticalAlign = eff.baseline > 0 ? 'super' : 'sub';
  }
  if (eff.spacing !== undefined) css.letterSpacing = `${eff.spacing * sizeScale}px`;
  return css;
}

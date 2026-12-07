import type { RunStyle, TextRun } from '../model/types';
import { childOf, childrenOf, collect, localNameOf, tagOf, textOf, type XmlNode } from './xml';

/**
 * OMML（PowerPoint 公式）→ 文本 run。
 *
 * 画布没有公式排版引擎：`p:txBody` 里的公式是一个 `mc:AlternateContent`，Choice 里是
 * `a14:m` / `m:oMath`，Fallback 里是给老阅读器的降级文本。整段跳过会让公式彻底消失，
 * 所以这里把它摊平成普通 run —— 上下标用 `a:baseline` 表达，分式退化成 "分子/分母"，
 * 数学字母平面（U+1D400–U+1D7FF）还原成 ASCII，避免缺字形时出现豆腐块。
 *
 * 纯函数 + 一个样式回调（字体/颜色/链接由调用方按主题解析），便于单测。
 */

/** DrawingML 的 baseline 单位是 0.1%，30000 = 相对基线上移 30% 字号 */
export const MATH_SUP_BASELINE = 30000;
export const MATH_SUB_BASELINE = -25000;

/** 数学字母数字（U+1D400–U+1D7FF）→ 普通字母 / 数字 */
export function plainMathAlphabet(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x1d400 && code <= 0x1d6ff) {
      const offset = (code - 0x1d400) % 52;
      out += String.fromCharCode(offset < 26 ? 65 + offset : 97 + (offset - 26));
      continue;
    }
    if (code >= 0x1d7ce && code <= 0x1d7ff) {
      out += String.fromCharCode(48 + ((code - 0x1d7ce) % 10));
      continue;
    }
    out += char;
  }
  return out;
}

export type MathStyleResolver = (rPr: XmlNode | undefined) => RunStyle | undefined;

/** `m:oMath` / `m:oMathPara` 等节点 → 文本 run（按文档顺序摊平） */
export function ommlRuns(node: XmlNode | undefined, styleOf: MathStyleResolver): TextRun[] {
  if (!node) return [];
  const runs: TextRun[] = [];
  for (const child of childrenOf(node)) {
    const kind = localNameOf(child);
    if (kind === 'r') {
      const text = plainMathAlphabet(textOf(childOf(child, 't')));
      if (!text) continue;
      // m:r 里可能同时有 m:rPr（数学样式）和 a:rPr（字体/字号/颜色），只认后者
      const rPr = childrenOf(child).find((item) => tagOf(item) === 'a:rPr');
      runs.push({ text, style: styleOf(rPr) });
      continue;
    }
    if (kind === 'sSup' || kind === 'sSub') {
      runs.push(...ommlRuns(childOf(child, 'e'), styleOf));
      const script = childOf(child, kind === 'sSup' ? 'sup' : 'sub');
      const baseline = kind === 'sSup' ? MATH_SUP_BASELINE : MATH_SUB_BASELINE;
      for (const run of ommlRuns(script, styleOf)) {
        runs.push({ text: run.text, style: { ...run.style, baseline } });
      }
      continue;
    }
    if (kind === 'f') {
      // 没有真正的版面：分子/分母之间补一个斜杠，至少读得懂
      runs.push(...ommlRuns(childOf(child, 'num'), styleOf));
      runs.push({ text: '/' });
      runs.push(...ommlRuns(childOf(child, 'den'), styleOf));
      continue;
    }
    // 纯属性节点（m:rPr / m:ctrlPr / m:sSupPr / m:fPr …）没有文字
    if (kind === 'rPr' || kind === 'ctrlPr' || /Pr$/.test(kind)) continue;
    // m:oMath / m:oMathPara / m:e 等容器：继续向下找文字
    runs.push(...ommlRuns(child, styleOf));
  }
  return runs;
}

/** `mc:AlternateContent` 包着的公式：优先 OMML，取不到再退回 Fallback 的普通 run */
export function mathRunsOf(node: XmlNode, styleOf: MathStyleResolver): TextRun[] {
  const choice = childOf(node, 'Choice');
  const fromMath = ommlRuns(choice ? childOf(choice, 'm') : undefined, styleOf);
  if (fromMath.length > 0) return fromMath;
  const fallback = childOf(node, 'Fallback');
  if (!fallback) return [];
  return collect(fallback, 'r')
    .filter((runNode) => tagOf(runNode) === 'a:r')
    .map((runNode) => ({
      text: textOf(childOf(runNode, 't')),
      style: styleOf(childOf(runNode, 'rPr')),
    }))
    .filter((run) => run.text.length > 0);
}

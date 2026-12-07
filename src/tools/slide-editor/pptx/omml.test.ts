import { describe, expect, it } from 'vitest';
import { MATH_SUP_BASELINE, mathRunsOf, ommlRuns, plainMathAlphabet } from './omml';
import { parseXml, type XmlNode } from './xml';

/**
 * 样本 `pptx-04-table-chart` 第 8 页的公式：E = mc²（m:oMath + m:sSup）。
 * 整段公式在 `p:txBody` 里是 `mc:AlternateContent`，以前被直接跳过 → 页面上什么都没有。
 */
const EQUATION = `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"><mc:Choice Requires="a14"><a14:m><m:oMathPara><m:oMath><m:r><a:rPr><a:latin typeface="Cambria Math"/></a:rPr><m:t>𝐸</m:t></m:r><m:r><a:rPr><a:latin typeface="Cambria Math"/></a:rPr><m:t> = </m:t></m:r><m:r><a:rPr><a:latin typeface="Cambria Math"/></a:rPr><m:t>𝑚𝑐</m:t></m:r><m:sSup><m:sSupPr><m:ctrlPr><a:rPr i="1"><a:latin typeface="Cambria Math"/></a:rPr></m:ctrlPr></m:sSupPr><m:e/><m:sup><m:r><m:rPr><m:sty val="p"/></m:rPr><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath></m:oMathPara></a14:m></mc:Choice><mc:Fallback><a:r><a:rPr lang="en-US"/><a:t>E = mc²</a:t></a:r></mc:Fallback></mc:AlternateContent>`;

const FALLBACK_ONLY = `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><mc:Choice Requires="a14"/><mc:Fallback><a:r><a:rPr lang="en-US"/><a:t>E = mc²</a:t></a:r></mc:Fallback></mc:AlternateContent>`;

const root = (xml: string): XmlNode => parseXml(xml)[0] as XmlNode;
const styleOf = (rPr: XmlNode | undefined) =>
  rPr ? { font: 'Cambria Math', italic: true } : undefined;

describe('OMML 公式 → 文本 run', () => {
  it('样本公式摊平成 E / = / mc / 2，上标带 baseline', () => {
    const runs = mathRunsOf(root(EQUATION), styleOf);
    expect(runs.map((run) => run.text)).toEqual(['E', ' = ', 'mc', '2']);
    expect(runs[3]!.style?.baseline).toBe(MATH_SUP_BASELINE);
    // 数学字母平面还原成 ASCII，缺字形也不会是豆腐块
    expect(runs.map((run) => run.text).join('')).toBe('E = mc2');
    // 字体/颜色来自 a:rPr；m:rPr 只是数学样式，不能被当成 run 属性
    expect(runs[0]!.style?.font).toBe('Cambria Math');
  });

  it('没有 OMML 时退回 mc:Fallback 的普通 run', () => {
    const runs = mathRunsOf(root(FALLBACK_ONLY), styleOf);
    expect(runs.map((run) => run.text)).toEqual(['E = mc²']);
  });

  it('分式降级成 "分子/分母"', () => {
    const xml =
      '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath>';
    expect(
      ommlRuns(root(xml), styleOf)
        .map((run) => run.text)
        .join(''),
    ).toBe('1/2');
  });

  it('数学字母 / 数字映射到 ASCII', () => {
    expect(plainMathAlphabet('𝐸𝑚𝑐')).toBe('Emc');
    expect(plainMathAlphabet('𝟏𝟐𝟑')).toBe('123');
    expect(plainMathAlphabet('E = mc²')).toBe('E = mc²');
  });
});

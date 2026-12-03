import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TextBody } from '../model/types';
import { baselineOffset, fitTextBody, layoutTextBody, letterSpacingPx } from './textLayout';

/**
 * jsdom 没有 2d 上下文（`getContext` 会打印 "Not implemented"），这里给一个按字号估算宽度的假
 * 上下文，让测试走真正的 measureText 路径，而不是无 canvas 的兜底分支。
 */
beforeAll(() => {
  const context = {
    font: '18px Arial',
    measureText(text: string) {
      const size = Number(/(\d+(?:\.\d+)?)px/.exec(this.font)?.[1] ?? 18);
      return { width: text.length * size * 0.5 } as TextMetrics;
    },
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => context as unknown as CanvasRenderingContext2D,
  );
});

afterAll(() => {
  vi.restoreAllMocks();
});

/**
 * 文本排版回归（M2-9 样本 pptx-01-text 的 4 个问题里，排版层占了 3 个）。
 *
 * jsdom 没有 2d 上下文，这里走的是 `layoutTextBody` 的无 canvas 兜底路径：行数、硬换行、
 * baseline 偏移与 autofit 策略都与实测路径共用同一套判定，因此可以稳定断言。
 */

const box = { width: 400, height: 200 };

describe('文本排版：a:br 硬换行', () => {
  it('同一个段落里的 \\n 要拆成两行，而不是并成一行', () => {
    const body: TextBody = {
      paragraphs: [{ runs: [{ text: 'first line' }, { text: '\n' }, { text: 'second line' }] }],
    };

    const layout = layoutTextBody(body, box);
    expect(layout.lines).toHaveLength(2);
    expect(layout.lines[0].segments.map((segment) => segment.text).join('')).toBe('first line');
    expect(layout.lines[1].segments.map((segment) => segment.text).join('')).toBe('second line');
  });

  it('连续两个换行要保留一个空行（空行也占一行高度）', () => {
    const body: TextBody = {
      paragraphs: [{ runs: [{ text: 'a' }, { text: '\n' }, { text: '\n' }, { text: 'b' }] }],
    };

    const layout = layoutTextBody(body, box);
    expect(layout.lines).toHaveLength(3);
    expect(layout.lines[1].segments.every((segment) => segment.text.trim() === '')).toBe(true);
    expect(layout.lines[1].height).toBeGreaterThan(0);
  });
});

describe('文本排版：a:baseline 上下标', () => {
  it('baseline=30000 让 run 上移 30% 字号像素', () => {
    const body: TextBody = {
      paragraphs: [
        {
          runs: [
            { text: 'E = mc', style: { size: 20 } },
            { text: '2', style: { size: 20, baseline: 30000 } },
          ],
        },
      ],
    };

    const [base, superscript] = layoutTextBody(body, box).lines[0].segments;
    expect(base.y - superscript.y).toBeCloseTo(6, 5);
    expect(baselineOffset({ size: 20, baseline: 30000 })).toBeCloseTo(-6, 5);
    // 负值（下标）方向相反
    expect(baselineOffset({ size: 20, baseline: -25000 })).toBeCloseTo(5, 5);
  });
});

describe('文本排版：a:spc 字距', () => {
  it('字距按 pt→px 计入每个字符，和 Konva letterSpacing 的算法一致', () => {
    const layout = layoutTextBody(
      { paragraphs: [{ runs: [{ text: 'abcd', style: { size: 20, spacing: 7.5 } }] }] },
      { width: 400, height: 100 },
    );

    // 假上下文每字符 0.5em = 10px；spc=7.5pt = 10px，4 个字符各加一次
    expect(letterSpacingPx({ spacing: 7.5 })).toBeCloseTo(10, 5);
    expect(layout.lines[0].segments[0].width).toBeCloseTo(80, 3);
  });

  it('字距参与折行：加宽后提前换行', () => {
    const body = (spacing?: number): TextBody => ({
      paragraphs: [{ runs: [{ text: 'abcd abcd', style: { size: 20, spacing } }] }],
    });
    const box = { width: 120, height: 200 };

    expect(layoutTextBody(body(), box).lines).toHaveLength(1);
    expect(layoutTextBody(body(7.5), box).lines.length).toBeGreaterThan(1);
  });
});

describe('文本排版：normAutofit 的 fontScale / lnSpcReduction', () => {
  it('fontScale 作为起始字号，不再从 100 % 重新推算', () => {
    // PowerPoint 已经算好 75 %：20 pt 的 body 显示成 15 pt（20 px）
    const fit = fitTextBody(
      {
        autoFit: 'autofit',
        fontScale: 0.75,
        paragraphs: [{ runs: [{ text: 'abcd', style: { size: 20 } }] }],
      },
      { width: 400, height: 200 },
    );

    expect(fit.layout.lines[0].segments[0].style.size).toBeCloseTo(15, 5);
    expect(fit.squash).toBe(1);
  });

  it('fontScale 放不下时可以继续缩，但不会超过 PowerPoint 给的 scale', () => {
    const body: TextBody = {
      autoFit: 'autofit',
      fontScale: 0.5,
      paragraphs: Array.from({ length: 4 }, () => ({
        runs: [{ text: 'abcd', style: { size: 40 } }],
      })),
    };

    const fit = fitTextBody(body, { width: 400, height: 120 });
    expect(fit.layout.height).toBeLessThanOrEqual(120);
    // 上限是 40 × 0.5 = 20，二分只会往下收敛
    expect(fit.body.paragraphs[0].runs[0].style?.size ?? 0).toBeLessThanOrEqual(20 + 1e-6);
    expect(fit.body.paragraphs[0].runs[0].style?.size ?? 0).toBeGreaterThan(18);
  });

  it('lnSpcReduction 按比例压缩行高', () => {
    const paragraph = { runs: [{ text: 'abcd', style: { size: 20 } }] };
    const normal = layoutTextBody({ paragraphs: [paragraph] }, { width: 400, height: 200 });
    const reduced = layoutTextBody(
      { paragraphs: [paragraph], lineSpacingReduction: 0.1 },
      { width: 400, height: 200 },
    );

    expect(reduced.lines[0].height).toBeCloseTo(normal.lines[0].height * 0.9, 5);
  });
});

describe('文本排版：autofit 策略', () => {
  const overflowing = (autoFit: TextBody['autoFit']): TextBody => ({
    autoFit,
    paragraphs: Array.from({ length: 3 }, (_, index) => ({
      runs: [{ text: `overflow line ${index}`, style: { size: 40 } }],
    })),
  });
  const tight = { width: 200, height: 60 };

  it('a:noAutofit 不缩放字号，文字允许溢出形状', () => {
    const body = overflowing('none');
    const fit = fitTextBody(body, tight);

    expect(fit.body).toBe(body);
    expect(fit.layout.height).toBeGreaterThan(tight.height);
    expect(fit.squash).toBe(1);
    expect(fit.body.paragraphs[0].runs[0].style?.size).toBe(40);
  });

  it('缺省 autoFit 与 noAutofit 同策略（PowerPoint 文本框默认不缩放）', () => {
    const fit = fitTextBody(overflowing(undefined), tight);
    expect(fit.body.paragraphs[0].runs[0].style?.size).toBe(40);
  });

  it('normAutofit 要缩小字号直到放进形状', () => {
    const fit = fitTextBody(overflowing('autofit'), tight);

    expect(fit.body.paragraphs[0].runs[0].style?.size ?? 40).toBeLessThan(40);
    expect(fit.layout.height).toBeLessThanOrEqual(tight.height);
    expect(fit.squash).toBe(1);
  });
});

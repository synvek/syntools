import { describe, expect, it } from 'vitest';
import {
  applyStyleRange,
  applyStyleToAllRuns,
  normalizeRichTextRuns,
  plainTextOfRuns,
  queryStyleRange,
  replaceRunsText,
  runsFromText,
  runsToHtml,
  spliceRunsText,
  styleFlagsAtOffset,
  type RichTextRun,
} from './runs';

describe('shared rich text runs', () => {
  it('merges adjacent equal styles and drops empty runs', () => {
    const merged = normalizeRichTextRuns([
      { text: 'A', bold: true },
      { text: '', italic: true },
      { text: 'B', bold: true },
      { text: 'C', italic: true },
    ]);
    expect(merged).toEqual([
      { bold: true, text: 'AB' },
      { italic: true, text: 'C' },
    ]);
    expect(normalizeRichTextRuns([])).toEqual([{ text: '' }]);
  });

  it('applies a style only to the selected range and splits runs', () => {
    const runs: RichTextRun[] = [
      { text: 'Hello ', bold: true },
      { text: 'World', italic: true },
    ];
    const next = applyStyleRange(runs, 6, 11, { underline: true, color: '#ff0000' });
    expect(plainTextOfRuns(next)).toBe('Hello World');
    expect(next).toEqual([
      { bold: true, text: 'Hello ' },
      { italic: true, underline: true, color: '#ff0000', text: 'World' },
    ]);
    expect(queryStyleRange(next, 6, 11)).toEqual({
      bold: false,
      italic: true,
      underline: true,
      strike: false,
    });
    expect(styleFlagsAtOffset(next, 1).bold).toBe(true);
  });

  it('formats every run for whole-shape style controls', () => {
    const runs: RichTextRun[] = [
      { text: '红', color: '#ff0000' },
      { text: '绿', italic: true },
    ];
    const next = applyStyleToAllRuns(runs, { bold: true, size: 20 });
    expect(next).toEqual([
      { bold: true, size: 20, color: '#ff0000', text: '红' },
      { bold: true, italic: true, size: 20, text: '绿' },
    ]);
  });

  it('splices text inheriting the adjacent style and maps edited text', () => {
    const runs = runsFromText('abc', { bold: true, size: 16 });
    const spliced = spliceRunsText(runs, 1, 2, 'XY');
    expect(plainTextOfRuns(spliced)).toBe('aXYc');
    expect(spliced.every((run) => run.bold === true && run.size === 16)).toBe(true);

    const styled = replaceRunsText(
      [
        { text: 'AB', bold: true },
        { text: 'CD', italic: true },
      ],
      'ABXCD',
    );
    const x = styled.find((run) => run.text.includes('X'));
    expect(x).toMatchObject({ bold: true });
    expect(styled.find((run) => run.text.includes('CD'))).toMatchObject({ italic: true });
  });

  it('serializes full effective style into data-rt-style and scales CSS visuals', () => {
    const html = runsToHtml(
      [
        { text: 'A', bold: true, color: '#112233' },
        { text: 'B', italic: true },
      ],
      { size: 10, color: '#000000' },
      2,
    );
    expect(html).toContain('font-size:20px');
    expect(html).toContain('font-weight:700');
    expect(html).toContain('&quot;bold&quot;:true');
    expect(html).toContain('&quot;size&quot;:10');
  });
});

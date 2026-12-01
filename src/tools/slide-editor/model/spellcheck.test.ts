import { describe, expect, it } from 'vitest';
import { baseForms, checkWord, findSpellingIssues, isKnownWord, nearestWord } from './spellcheck';
import { SPELL_WORDS } from './spellDictionary';

/** M2-8：本地拼写检查 —— 只标记高置信度的错误 */

describe('isKnownWord', () => {
  it('直接命中原形与词尾变形', () => {
    expect(isKnownWord('present')).toBe(true);
    expect(isKnownWord('presentations')).toBe(true);
    expect(isKnownWord('running')).toBe(true);
    expect(isKnownWord('stopped')).toBe(true);
    expect(isKnownWord('studies')).toBe(true);
    expect(isKnownWord('quickly')).toBe(true);
    expect(isKnownWord("slide's")).toBe(true);
  });

  it('短词一律视为通过（拼错也不影响阅读）', () => {
    expect(isKnownWord('an')).toBe(true);
    expect(isKnownWord('to')).toBe(true);
    expect(isKnownWord('x')).toBe(true);
  });

  it('词典里确实有常用办公词', () => {
    for (const word of ['slide', 'presentation', 'office', 'powerpoint', 'table', 'image']) {
      expect(SPELL_WORDS.has(word)).toBe(true);
    }
  });
});

describe('baseForms', () => {
  it('覆盖复数 / 过去式 / 进行时 / 比较级', () => {
    expect(baseForms('boxes')).toContain('box');
    expect(baseForms('created')).toContain('create');
    expect(baseForms('making')).toContain('make');
    expect(baseForms('bigger')).toContain('big');
    expect(baseForms('hardest')).toContain('hard');
  });
});

describe('nearestWord', () => {
  it('找出只差一个字符的词', () => {
    expect(nearestWord('teh')).toBe('the');
    expect(nearestWord('recieve')).toBe('receive');
    expect(nearestWord('presntation')).toBe('presentation');
    expect(nearestWord('tabel')).toBe('table');
  });

  it('差两个以上字符时返回 undefined（宁可漏报也不误报）', () => {
    expect(nearestWord('qwertyuiop')).toBeUndefined();
  });
});

describe('checkWord', () => {
  it('正确词与专有名词/缩写/驼峰不标记', () => {
    expect(checkWord('presentation')).toBeUndefined();
    expect(checkWord('API')).toBeUndefined();
    expect(checkWord('createDoc')).toBeUndefined();
    expect(checkWord('Deepseek')).toBeUndefined();
  });

  it('只标记能给出建议的词', () => {
    expect(checkWord('teh')).toBe('the');
    // 完全不认识、也没有近似词：不标记
    expect(checkWord('zzzzqqq')).toBeUndefined();
  });
});

describe('findSpellingIssues', () => {
  it('返回词、位置与建议', () => {
    const text = 'This is teh important slide';
    const issues = findSpellingIssues(text);
    expect(issues).toHaveLength(1);
    expect(issues[0].word).toBe('teh');
    expect(issues[0].suggestion).toBe('the');
    expect(text.slice(issues[0].start, issues[0].end)).toBe('teh');
  });

  it('跳过 URL、邮箱、路径与文件名', () => {
    const text = 'see https://exmple.com/teh and mail me@teh.com or open teh.png';
    expect(findSpellingIssues(text)).toEqual([]);
  });

  it('中文与数字不参与', () => {
    expect(findSpellingIssues('第一页 2026 03 abc')).toEqual([]);
  });

  it('空文本返回空数组', () => {
    expect(findSpellingIssues('')).toEqual([]);
  });

  it('多个错词按出现顺序返回', () => {
    const issues = findSpellingIssues('teh tabel recieve');
    expect(issues.map((issue) => issue.word)).toEqual(['teh', 'tabel', 'recieve']);
  });
});

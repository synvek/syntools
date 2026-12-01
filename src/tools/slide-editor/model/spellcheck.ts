import { SPELL_WORDS } from './spellDictionary';

/**
 * M2-8：拼写检查（纯逻辑）。
 *
 * 三条原则：
 * 1. **只标记不改写** —— 返回的是位置与建议，写回文本永远由用户决定；
 * 2. **宁缺勿滥** —— 不认识的词只有在词典里找到"编辑距离 1"的近似词时才标记。
 *    否则专有名词（Deepseek / PowerPoint）、代码标识符、缩写会被大面积误报；
 * 3. **同步执行、成本可控** —— 词典按首字母与长度索引，最坏情况也只是几百次比较。
 */

/** 短于此长度的词不检查（`an` / `to` 这类拼错也读得懂，且误报率高） */
const MIN_WORD_LENGTH = 3;

/** 拉丁词（允许撇号与连字符）；中文、数字、符号不参与 */
const WORD_PATTERN = /[A-Za-z][A-Za-z'’-]*/g;

/** 按首字母 + 长度分桶，避免每次都在整本词典里扫 */
const BY_INITIAL = new Map<string, string[]>();
for (const word of SPELL_WORDS) {
  const initial = word[0];
  const bucket = BY_INITIAL.get(initial);
  if (bucket) bucket.push(word);
  else BY_INITIAL.set(initial, [word]);
}

export interface SpellIssue {
  /** 原文里的词（保留原始大小写） */
  word: string;
  /** 在传入文本中的字符区间 `[start, end)` */
  start: number;
  end: number;
  /** 词典里最接近的正确写法 */
  suggestion: string;
}

/** 去掉所有格与撇号，只留字母部分 */
function stripWord(word: string): string {
  return word.replace(/['’]s?$/i, '').replace(/['’]/g, '');
}

/**
 * 词形还原：词典只收原形，这里补上常见屈折变化。
 * 返回的候选都只是"再查一次"，不做语法判断。
 */
export function baseForms(word: string): string[] {
  const forms: string[] = [];
  const push = (value: string) => {
    if (value.length >= 2 && value !== word) forms.push(value);
  };

  if (word.endsWith('ies')) push(`${word.slice(0, -3)}y`);
  if (word.endsWith('ied')) push(`${word.slice(0, -3)}y`);
  if (word.endsWith('es')) push(word.slice(0, -2));
  if (word.endsWith('s') && !word.endsWith('ss')) push(word.slice(0, -1));
  if (word.endsWith('ed')) {
    push(word.slice(0, -2));
    push(word.slice(0, -1));
  }
  if (word.endsWith('ing')) {
    push(word.slice(0, -3));
    push(`${word.slice(0, -3)}e`);
  }
  if (word.endsWith('ly')) push(word.slice(0, -2));
  if (word.endsWith('est')) push(word.slice(0, -3));
  if (word.endsWith('er')) {
    push(word.slice(0, -2));
    push(word.slice(0, -1));
  }
  // running → run、stopped → stop：去掉双写辅音
  const doubled = /([b-df-hj-np-tv-z])\1(ed|ing|er|est)$/.exec(word);
  if (doubled) push(word.slice(0, -doubled[0].length) + doubled[1]);

  return forms;
}

export function isKnownWord(word: string): boolean {
  const lower = stripWord(word).toLowerCase();
  if (lower.length < MIN_WORD_LENGTH) return true;
  if (SPELL_WORDS.has(lower)) return true;
  return baseForms(lower).some((form) => SPELL_WORDS.has(form));
}

/**
 * 编辑距离 ≤ 1 的判定（替换 / 插入 / 删除 / 相邻换位），`max = 1` 时提前退出。
 * 返回距离，或用 `-1` 表示超出上限。
 */
function distanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;

  let i = 0;
  let j = 0;
  let edited = false;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    if (edited) return false;
    edited = true;
    if (a.length > b.length) i += 1;
    else if (a.length < b.length) j += 1;
    else {
      // 等长：可能是一次替换，也可能是相邻换位（recieve → receive）
      if (a[i] === b[j + 1] && a[i + 1] === b[j]) {
        i += 2;
        j += 2;
        continue;
      }
      i += 1;
      j += 1;
    }
  }
  return true;
}

/** 词典里与之仅有 1 个字符差别的词（找不到就返回 undefined） */
export function nearestWord(word: string): string | undefined {
  const lower = word.toLowerCase();
  const bucket = BY_INITIAL.get(lower[0]);
  if (!bucket) return undefined;
  let best: string | undefined;
  for (const candidate of bucket) {
    if (Math.abs(candidate.length - lower.length) > 1) continue;
    if (!distanceAtMostOne(lower, candidate)) continue;
    // 几个候选都只差一个字符时，取长度最接近的，结果更稳定
    if (!best || Math.abs(candidate.length - lower.length) < Math.abs(best.length - lower.length)) {
      best = candidate;
    }
  }
  return best;
}

/** 该词是否该被标记；返回建议写法 = 标记 */
export function checkWord(word: string): string | undefined {
  const clean = stripWord(word);
  if (clean.length < MIN_WORD_LENGTH) return undefined;
  // 全大写缩写（API / PDF）与驼峰标识符（createDoc）不是拼写错误
  if (clean === clean.toUpperCase() && clean.length <= 4) return undefined;
  if (/[a-z][A-Z]/.test(clean)) return undefined;
  if (isKnownWord(clean)) return undefined;
  return nearestWord(clean);
}

/**
 * 是否处在 URL / 邮箱 / 路径 / 文件名里（这些不该被当成拼写错误）。
 *
 * 只看紧邻字符，不做整句扫描：`https://a.com/teh` 里 `teh` 前是 `/`，
 * `teh.png` 里 `teh` 后是 `.` 且再往后是字母（扩展名），都跳过。
 * 句末的 `slide.` 不跳过 —— 句号后面不是字母。
 */
function insideToken(text: string, index: number, end: number): boolean {
  const prev = index > 0 ? text[index - 1] : '';
  const next = text[end] ?? '';
  if (/[@/_.\-:#]/.test(prev)) return true;
  if (next === '@' || next === '/' || next === '_' || next === '#') return true;
  if (next === '.' && /[A-Za-z]/.test(text[end + 1] ?? '')) return true;
  return false;
}

/** 扫一段文本，返回所有可疑词的位置（按出现顺序） */
export function findSpellingIssues(text: string): SpellIssue[] {
  const issues: SpellIssue[] = [];
  if (!text) return issues;

  for (const match of text.matchAll(WORD_PATTERN)) {
    const raw = match[0];
    const start = match.index ?? 0;
    if (insideToken(text, start, start + raw.length)) continue;
    const suggestion = checkWord(raw);
    if (!suggestion) continue;
    const word = stripWord(raw);
    issues.push({ word, start, end: start + word.length, suggestion });
  }
  return issues;
}

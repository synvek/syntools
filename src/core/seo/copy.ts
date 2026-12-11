import type { Lang } from '@/core/i18n/types';

/**
 * **Runtime** copy for search engines: site title, description, one-liners for static pages.
 *
 * Why this is split from `sections.ts`:
 * `scripts/prerender.ts` needs readable body copy for no-JS environments (section headings plus items),
 * but `core/seo/meta.ts` in the browser only needs title and description. In one module,
 * every visitor would download crawler-only body text — 195 KB of first-load budget is too much to spend.
 *
 * Both tables cover en and zh only: those two have their own URLs, the other 7 get no SEO paths.
 */

/** Languages with SEO copy (one-to-one with `ROUTED_LANGS`) */
export type SeoLang = 'en' | 'zh';

export const SEO_LANGS: readonly SeoLang[] = ['en', 'zh'];

/** Site name: reused for the `<title>` suffix, og:site_name and the JSON-LD publisher */
export const SITE_NAME: Record<SeoLang, string> = {
  en: 'SynTools',
  zh: 'SynTools',
};

/** Title separator: " - " with spaces in both languages, matching existing pages */
const TITLE_SEP = ' - ';

/**
 * Site-level `<title>` (home page and fallback).
 *
 * Deliberately just the name plus one positioning line: titles get cut near 60 characters,
 * and keyword stuffing cuts the brand name too.
 */
export const SITE_TITLE: Record<SeoLang, string> = {
  en: `SynTools${TITLE_SEP}Online Toolkit`,
  zh: `SynTools${TITLE_SEP}在线工具集`,
};

/** Site-level one-line description (home page and fallback) */
export const SITE_DESCRIPTION: Record<SeoLang, string> = {
  en: 'SynTools is a free online toolkit: JSON formatting, Base64/URL encoding, regex testing, text diff, timestamps, UUID and password generation, hashing, QR codes, colour and base conversion, Markdown preview, image compression, in-browser PDF editing (text, annotations, page operations, Word export), PDF merge/split/encrypt, and Word/Excel/PPT editing — all processed on the client, so files never leave the browser.',
  zh: 'SynTools 是免费的在线工具集：JSON 格式化、Base64/URL 编解码、正则测试、文本对比、时间戳转换、UUID/密码生成、哈希计算、二维码、颜色与进制转换、Markdown 预览、图片压缩、PDF 在线编辑（改文字、批注、页面整理、导出 Word）、PDF 合并拆分加密、Word/Excel/PPT 在线编辑等，纯前端处理，数据不离开浏览器。',
};

/** Suffix for tool page descriptions (turns a tool blurb into a full page description) */
export const TOOL_DESCRIPTION_SUFFIX: Record<SeoLang, string> = {
  en: 'Processed entirely on the client; data never leaves your browser.',
  zh: '纯前端处理，数据不离开浏览器。',
};

/**
 * Suffix for tools that talk to our own backend (`ToolMeta.mode === 'server'`, i.e. PLUS builds).
 *
 * It cannot reuse the client-only sentence above: for these tools one same-origin request is the
 * whole feature, and a meta description that says "data never leaves your browser" next to a page
 * that calls `/api/ip-info` is a checkable lie — search snippets and answer engines would repeat it.
 */
export const SERVER_TOOL_DESCRIPTION_SUFFIX: Record<SeoLang, string> = {
  en: 'Looked up through our own same-origin edge endpoint; no third-party IP database, nothing stored.',
  zh: '由本站同源边缘接口查询，不调用第三方 IP 库，也不保存记录。',
};

/**
 * Pick the description suffix for a tool.
 *
 * Shared by the prerender plugin and the runtime head sync (`core/seo/meta.ts`), so the static
 * HTML and the SPA never disagree about whether a tool is client-only.
 */
export function toolDescriptionSuffix(
  mode: 'client' | 'server' | undefined,
  lang: SeoLang,
): string {
  return (mode === 'server' ? SERVER_TOOL_DESCRIPTION_SUFFIX : TOOL_DESCRIPTION_SUFFIX)[lang];
}

export interface PageSeo {
  /** Page-level title without the site name */
  title: string;
  /** meta description */
  description: string;
}

/** UI language → SEO language (zh-TW shares the Simplified copy: Traditional readers do better with it than with English) */
export function seoLangOf(lang: Lang): SeoLang {
  return lang === 'zh' || lang === 'zh-TW' ? 'zh' : 'en';
}

/** Build the full `<title>`; returns the site title when no page title is given */
export function pageTitle(title: string | null | undefined, lang: SeoLang): string {
  if (!title) return SITE_TITLE[lang];
  return `${title}${TITLE_SEP}${SITE_NAME[lang]}`;
}

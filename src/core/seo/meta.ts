import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import {
  DEFAULT_ROUTED_LANG,
  LANG_TAG,
  OG_LOCALE,
  ROUTED_LANGS,
  normalizeLang,
  routedLangFromPath,
  stripLangPrefix,
  withLangPrefix,
  type Lang,
} from '@/core/i18n';
import {
  pageTitle,
  seoLangOf,
  SITE_DESCRIPTION,
  SITE_TITLE,
  toolDescriptionSuffix,
  type PageSeo,
  type SeoLang,
} from '@/core/seo/copy';
import { hasToolGuide } from '@/core/seo/toolGuideIds';
import { toolMap } from '@/core/registry';

/**
 * Keep `<html lang>`, `<meta name="description">`, `og:*` and `canonical` in sync with the active language.
 *
 * Why this exists:
 * the head is prerendered at build time in one hard-coded language. Once a user switches to English,
 * previously only `document.title` changed per page while `lang` stayed `zh-CN`, the description
 * stayed Chinese — screen readers read English UI in Chinese, CJK font fallback went wrong,
 * and a JS-executing crawler saw contradictory signals.
 *
 * Lookup order:
 * 1. tool pages → `toolsMeta.<id>.description` (hand-written for all 9 languages);
 * 2. static pages → the same table in `core/seo/copy.ts` (identical to prerendering);
 * 3. everything else (404s) → keep what the document already has, with no needless rewriting.
 */

const TOOL_PATH = /^\/tools\/([^/]+)/;

function upsertMeta(attr: 'name' | 'property', key: string, value: string): void {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  if (el.getAttribute('content') !== value) el.setAttribute('content', value);
}

function upsertLink(rel: string, href: string): void {
  let el = document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', rel);
    document.head.appendChild(el);
  }
  if (el.getAttribute('href') !== href) el.setAttribute('href', href);
}

/** hreflang links differ per language, so `upsertLink` cannot be used (it hits the first alternate) */
function upsertAlternate(hreflang: string, href: string): void {
  const selector = `link[rel="alternate"][hreflang="${hreflang}"]`;
  let el = document.head.querySelector<HTMLLinkElement>(selector);
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', 'alternate');
    el.setAttribute('hreflang', hreflang);
    document.head.appendChild(el);
  }
  if (el.getAttribute('href') !== href) el.setAttribute('href', href);
}

/** Absolute in-site URL (including the deploy prefix) for canonical / og:url */
function absoluteUrl(path: string): string {
  const base = import.meta.env.BASE_URL || '/';
  return new URL(path.replace(/^\//, ''), new URL(base, window.location.origin)).href;
}

/**
 * Resolve title and description for the current path; null means the path is unknown.
 *
 * `staticSeo` is optional so the static-page copy table can live in a lazy chunk: callers that have not
 * loaded it simply get `null` for those paths and keep the prerendered head.
 */
export function resolvePageSeo(
  pathname: string,
  lang: Lang,
  t: (key: string) => string,
  staticSeo?: StaticSeoLookup,
): { title: string; description: string } | null {
  const bare = stripLangPrefix(pathname);
  const seoLang = seoLangOf(lang);

  const toolId = TOOL_PATH.exec(bare)?.[1];
  if (toolId) {
    const name = t(`toolsMeta.${toolId}.name`);
    const desc = t(`toolsMeta.${toolId}.description`);
    // Missing copy for this tool and language falls back to en/zh via i18next; otherwise keep as-is
    if (!name || !desc) return null;
    // The suffix exists in en / zh only. Other languages (including Traditional) skip it, otherwise you get
    // half-language mashups like "日本語の説明 + Processed entirely on the client".
    // Server-backed tools (PLUS builds) get their own sentence — see toolDescriptionSuffix.
    const mode = toolMap.get(toolId)?.mode;
    const suffix = lang === 'en' || lang === 'zh' ? ` ${toolDescriptionSuffix(mode, lang)}` : '';
    return {
      title: pageTitle(name, seoLang),
      description: `${desc}${suffix}`,
    };
  }

  // 首页的标题/描述只有一句话，留在首屏包里；静态页的整张文案表由调用方动态提供（见 useDocumentMeta）
  if (bare === '/') {
    return { title: SITE_TITLE[seoLang], description: SITE_DESCRIPTION[seoLang] };
  }

  const seo = staticSeo?.(bare, seoLang);
  if (!seo) return null;
  return { title: pageTitle(seo.title, seoLang), description: seo.description };
}

/** 静态页路径（下载/定价/安全/隐私/关于）；只有这些路径才值得为 SEO 文案单独拉一个 chunk */
const STATIC_PAGE_PATH = /^\/(?:download|pricing|security|privacy|about)\/?$/;

/** 静态页文案表的查找函数；不传表示"调用方没有加载这张表" */
type StaticSeoLookup = (path: string, lang: SeoLang) => PageSeo | null;

export function useDocumentMeta(): void {
  const { t, i18n } = useTranslation();
  const { pathname } = useLocation();
  const lang = normalizeLang(i18n.resolvedLanguage ?? 'en') ?? 'en';

  useEffect(() => {
    let cancelled = false;
    // 1) Document language: drives a11y, font choice and the browser translate prompt
    document.documentElement.lang = LANG_TAG[lang];

    // 2) Page-level title and description
    const applySeo = (seo: { title: string; description: string }): void => {
      document.title = seo.title;
      upsertMeta('name', 'description', seo.description);
      upsertMeta('property', 'og:description', seo.description);
      upsertMeta('name', 'twitter:description', seo.description);
      upsertMeta('property', 'og:title', seo.title);
      upsertMeta('name', 'twitter:title', seo.title);
    };
    const bare = stripLangPrefix(pathname);
    const seo = resolvePageSeo(pathname, lang, t);
    const toolId = TOOL_PATH.exec(bare)?.[1];
    // Guided AI tools have hand-written SEO titles/descriptions in a lazy module (kept out of the
    // first-load bundle). Only en / zh / zh-TW get them; other UI languages keep the localized
    // toolsMeta copy rather than mixing an English guide into their head.
    const guided = hasToolGuide(toolId) && (lang === 'en' || lang === 'zh' || lang === 'zh-TW');
    if (guided && toolId) {
      const seoLang = seoLangOf(lang);
      void import('@/core/seo/toolGuides')
        .then(({ toolGuideSeo }) => {
          if (cancelled) return;
          const override = toolGuideSeo(toolId, seoLang);
          if (override) applySeo(override);
          else if (seo) applySeo(seo);
        })
        .catch(() => {
          if (!cancelled && seo) applySeo(seo);
        });
    } else if (seo) {
      applySeo(seo);
    } else {
      // 静态页文案表在独立 chunk 里：只有真的走到这五个路径才拉取，首屏不为它付体积
      if (STATIC_PAGE_PATH.test(bare)) {
        const seoLang = seoLangOf(lang);
        void import('@/core/seo/staticPages').then(({ staticPageSeo }) => {
          if (cancelled) return;
          const page = staticPageSeo(bare, seoLang);
          if (page)
            applySeo({ title: pageTitle(page.title, seoLang), description: page.description });
        });
      }
    }

    // 3) Locale declaration: og:locale must match the UI language or share cards label the wrong one
    upsertMeta('property', 'og:locale', OG_LOCALE[lang]);
    // The other tree as an alternate: share cards can still offer the other language version
    upsertMeta(
      'property',
      'og:locale:alternate',
      lang === 'zh' || lang === 'zh-TW' ? OG_LOCALE.en : OG_LOCALE.zh,
    );

    // 4) canonical points at **the tree of the current address**, not the UI language:
    //    `/pricing` is the English page; even with a Japanese UI, search engines still see English.
    //    Deriving it from the UI language would move the whole tree to `/zh/`, creating duplicate content.
    const canonicalPath = withLangPrefix(bare, routedLangFromPath(pathname));
    upsertLink('canonical', absoluteUrl(canonicalPath));
    upsertMeta('property', 'og:url', absoluteUrl(canonicalPath));

    // 5) hreflang follows the current page.
    //    Prerendering writes alternates per page, but client-side navigation never rewrites the head,
    //    so after clicking from `/zh/` into a tool page the head still points at the home page — exactly the
    //    "head does not match the address" bug this fixes.
    for (const alt of ROUTED_LANGS) {
      upsertAlternate(LANG_TAG[alt], absoluteUrl(withLangPrefix(bare, alt)));
    }
    upsertAlternate('x-default', absoluteUrl(withLangPrefix(bare, DEFAULT_ROUTED_LANG)));
    return () => {
      cancelled = true;
    };
  }, [pathname, lang, t]);
}

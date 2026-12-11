import { SITE_DESCRIPTION, type PageSeo, type SeoLang } from '@/core/seo/copy';

/**
 * 静态页（下载 / 定价 / 安全 / 隐私 / 关于）的 SEO 文案。
 *
 * 为什么单独成模块：这五个页面本身已经是懒加载的，而这份描述只服务它们的
 * `<meta name="description">`。留在 `copy.ts` 里会让每个首屏访客为一个几乎不会打开的页面
 * 下载 ~1.7KB(gzip) 文案；`core/seo/meta.ts` 只在真的走到这些路径时才动态 import 本模块。
 * 预渲染脚本直接按构建期模块读取，不受此拆分影响。
 */

/** SEO copy for static (non-tool) pages, keyed by language-agnostic path */
export const STATIC_PAGE_SEO: Record<SeoLang, Record<string, PageSeo>> = {
  en: {
    '/download/': {
      title: 'Download Desktop Community',
      description:
        'Download SynTools Desktop Community for macOS (Apple Silicon / Intel), Windows (x64 / ARM64) and Linux (deb / rpm / AppImage). Free under AGPL-3.0, fully offline, files stay on your machine — no network, no account.',
    },
    '/pricing/': {
      title: 'Pricing and Licensing',
      description:
        'SynTools pricing: every tool in the web app is free forever with unlimited use. Desktop and server lines each have a free AGPL-3.0 community edition; Desktop Pro and Enterprise Server are still being planned, with pricing published once settled.',
    },
    '/security/': {
      title: 'Security and Compliance',
      description:
        'SynTools security notes: fully static, no upload endpoint, CSP restricts egress to same origin, no third-party scripts or trackers, source published for offline audit — with the dependency licence list and procurement FAQ, ready for technical review.',
    },
    '/privacy/': {
      title: 'Privacy Notice',
      description:
        'SynTools privacy notice: file contents are never collected, no account is required, no tracking cookies, no third-party scripts. Locally we store only interface settings, favourites and drafts; analytics is off by default and never carries input content.',
    },
    '/about/': {
      title: 'About SynTools',
      description:
        'SynTools is a purely front-end online toolkit: encoding and formatting, image and photo editing, PDF editing and processing, in-browser Word/Excel/PPT editing — all running locally, with no file uploads. Source is published under AGPL-3.0, with a commercial licence available.',
    },
  },
  zh: {
    '/download/': {
      title: '下载桌面社区版',
      description:
        'SynTools 桌面社区版下载：macOS（Apple Silicon / Intel）、Windows（x64 / ARM64）、Linux（deb / rpm / AppImage）。按 AGPL-3.0 免费授权，全功能离线可用，文件不出本机，无需联网、无需登录。',
    },
    '/pricing/': {
      title: '定价与商业许可',
      description:
        'SynTools 定价：网页版全部工具永久免费且不限次数。桌面端与服务器端各有一个免费的社区版（AGPL-3.0）；桌面专业版与企业服务器版仍在规划中，价格与授权方式确定后公布。',
    },
    '/security/': {
      title: '安全与合规',
      description:
        'SynTools 安全说明：纯静态、无上传接口、CSP 限制出站请求为同源、无第三方脚本与追踪、源码公开可离线审计。含依赖许可清单与采购常见问题，可直接用于技术评审。',
    },
    '/privacy/': {
      title: '隐私说明',
      description:
        'SynTools 隐私说明：不收集文件内容、不需要账号、不使用追踪 Cookie、不加载第三方脚本。本机只保存界面设置、收藏与草稿；统计埋点默认关闭且不含任何输入内容。',
    },
    '/about/': {
      title: '关于 SynTools',
      description:
        'SynTools 是一个纯前端的在线工具集：编码格式化、图片与照片编辑、PDF 编辑与处理、Word/Excel/PPT 浏览器编辑等，全部在本机运行，文件不上传。源码以 AGPL-3.0 公开，另提供商业许可。',
    },
  },
};

/**
 * Look up static page copy by language-agnostic path.
 *
 * Accepts paths with or without a locale prefix or trailing slash, because prerendering writes
 * `/pricing/` while routing matches `/pricing`.
 */
export function staticPageSeo(path: string, lang: SeoLang): PageSeo | null {
  // Drop the optional locale prefix and query string, then normalize to a leading and trailing slash
  const bare = path.replace(/[?#].*$/, '').replace(/^\/zh(?=\/|$)/, '') || '/';
  const normalized = bare.endsWith('/') ? bare : `${bare}/`;
  if (normalized === '/') return { title: '', description: SITE_DESCRIPTION[lang] };
  return STATIC_PAGE_SEO[lang][normalized] ?? null;
}

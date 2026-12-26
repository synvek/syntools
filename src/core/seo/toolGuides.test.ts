import { describe, expect, it } from 'vitest';
import { TOOL_GUIDE_IDS } from '@/core/seo/toolGuideIds';
import { TOOL_GUIDES, getToolGuide, toolGuideSeo } from '@/core/seo/toolGuides';

describe('toolGuides', () => {
  it('每个 AI 工具在 en / zh 下都有完整指南', () => {
    for (const id of TOOL_GUIDE_IDS) {
      for (const lang of ['en', 'zh'] as const) {
        const guide = TOOL_GUIDES[id][lang];
        expect(guide.seoTitle.trim().length).toBeGreaterThan(3);
        expect(guide.features.length).toBeGreaterThanOrEqual(4);
        expect(guide.steps.length).toBeGreaterThanOrEqual(3);
        expect(guide.faq.length).toBeGreaterThanOrEqual(4);
        expect(guide.faqHeading.trim().length).toBeGreaterThan(0);
        for (const item of guide.features) expect(item.trim().length).toBeGreaterThan(10);
        for (const step of guide.steps) expect(step.trim().length).toBeGreaterThan(10);
        for (const entry of guide.faq) {
          expect(entry.question.trim().length).toBeGreaterThan(5);
          expect(entry.answer.trim().length).toBeGreaterThan(15);
        }
      }
    }
  });

  it('SEO 标题带品牌后缀，描述不超长且中英不同', () => {
    for (const id of TOOL_GUIDE_IDS) {
      const en = getToolGuide(id, 'en')!;
      const zh = getToolGuide(id, 'zh')!;
      expect(en.seoTitle).not.toBe(zh.seoTitle);
      expect(en.seoDescription).not.toBe(zh.seoDescription);
      for (const lang of ['en', 'zh'] as const) {
        const seo = toolGuideSeo(id, lang)!;
        expect(seo.title.endsWith(' - SynTools')).toBe(true);
        // Search result snippets truncate around 155–160 characters
        expect(seo.description.length).toBeLessThanOrEqual(160);
      }
    }
  });

  it('照片修复指南覆盖关键词：去模糊、不上传、免费', () => {
    const en = getToolGuide('photo-restore', 'en')!;
    const zh = getToolGuide('photo-restore', 'zh')!;
    expect(en.seoTitle.toLowerCase()).toContain('deblur');
    expect(zh.seoTitle).toContain('去模糊');
    expect(en.seoDescription).toContain('no uploads');
    expect(zh.seoDescription).toContain('不上传');
    expect(en.faq.some((f) => /deblur/i.test(f.question))).toBe(true);
    expect(zh.faq.some((f) => /去模糊/.test(f.question))).toBe(true);
  });

  it('图片 OCR 指南说明批量、可编辑与不上传', () => {
    const en = getToolGuide('image-ocr', 'en')!;
    const zh = getToolGuide('image-ocr', 'zh')!;
    expect(en.seoTitle.toLowerCase()).toContain('ocr');
    expect(zh.seoTitle.toLowerCase()).toContain('ocr');
    expect(en.seoDescription).toContain('no uploads');
    expect(zh.seoDescription).toContain('不上传');
    expect(en.features.some((f) => /20 images/.test(f))).toBe(true);
    expect(zh.features.some((f) => /20 张/.test(f))).toBe(true);
  });

  it('没有指南的工具与未知 id 返回 null', () => {
    expect(getToolGuide('json-format', 'en')).toBeNull();
    expect(getToolGuide('nope', 'zh')).toBeNull();
    expect(toolGuideSeo('json-format', 'en')).toBeNull();
  });
});

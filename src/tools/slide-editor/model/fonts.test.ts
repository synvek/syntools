import { describe, expect, it } from 'vitest';
import {
  createDoc,
  createParagraph,
  createShapeElement,
  createTextElement,
  rectGeometry,
} from './factory';
import { documentFonts, findMissingFonts } from './fonts';
import type { SlideElement, TextBody } from './types';

function withFonts(element: SlideElement, fonts: string[]): SlideElement {
  if (element.type !== 'text' && element.type !== 'shape') return element;
  const body: TextBody = {
    ...(element as { body?: TextBody }).body,
    paragraphs: fonts.map((font) => createParagraph(font, { font })),
  } as TextBody;
  return { ...element, body } as SlideElement;
}

describe('字体收集', () => {
  it('收集主题字体与 run 级字体，跳过主题占位引用', () => {
    const doc = createDoc('fonts');
    doc.theme.majorFont.latin = 'Source Han Sans';
    // 主题占位符不是可安装的字体名
    doc.theme.minorFont.latin = '+mn-lt';
    doc.slides[0].elements = [
      withFonts(createTextElement(doc, 'a'), ['Inter', 'Songti SC']),
      withFonts(createShapeElement(doc, rectGeometry()), ['Inter']),
    ];

    expect(documentFonts(doc)).toEqual(['Inter', 'Songti SC', 'Source Han Sans']);
  });

  it('递归进入组合元素', () => {
    const doc = createDoc('group');
    const child = withFonts(createTextElement(doc, 'x'), ['Noto Serif']);
    doc.slides[0].elements = [
      {
        ...createShapeElement(doc, rectGeometry()),
        type: 'group',
        children: [child],
      } as unknown as SlideElement,
    ];

    expect(documentFonts(doc)).toContain('Noto Serif');
  });

  it('母版与版式里的字体同样计入', () => {
    const doc = createDoc('master');
    doc.masters[0].elements = [withFonts(createTextElement(doc, 'm'), ['Helvetica Neue'])];
    doc.layouts[0].elements = [withFonts(createTextElement(doc, 'l'), ['Georgia'])];

    const fonts = documentFonts(doc);
    expect(fonts).toContain('Helvetica Neue');
    expect(fonts).toContain('Georgia');
  });
});

describe('缺失字体判定', () => {
  it('用注入的检测器区分已装与未装，且不报告通用族', () => {
    const doc = createDoc('missing');
    doc.theme.majorFont.latin = 'Arial';
    doc.slides[0].elements = [
      withFonts(createTextElement(doc, 'a'), ['Arial', 'FZLanTing', 'monospace', 'serif']),
    ];

    const installed = new Set(['Arial']);
    const missing = findMissingFonts(doc, (family) => installed.has(family));

    expect(missing).toEqual(['FZLanTing']);
  });

  it('全部可用时返回空数组', () => {
    const doc = createDoc('ok');
    doc.slides[0].elements = [withFonts(createTextElement(doc, 'a'), ['Arial'])];
    expect(findMissingFonts(doc, () => true)).toEqual([]);
  });
});

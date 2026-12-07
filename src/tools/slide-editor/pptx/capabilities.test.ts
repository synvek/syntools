import { describe, expect, it } from 'vitest';
import {
  EXPORT_FEATURES,
  analyzeExport,
  collectFeatureCounts,
  hasBlockingFeature,
  resolveExportChannel,
  toFidelityIssues,
} from './capabilities';
import {
  createChartElement,
  createDoc,
  createFormulaElement,
  createIconElement,
  createImageElement,
  createLineElement,
  createShapeElement,
  createSlide,
  createTextElement,
} from '../model/factory';
import type {
  ImageElement,
  LineElement,
  MediaAsset,
  ShapeElement,
  SlideDoc,
  TextElement,
} from '../model/types';

/**
 * The capability matrix is the single place that decides (a) which writer runs and (b) what the user
 * is told afterwards. Both answers used to live in separate functions, and features missing from the
 * routing function silently disappeared on export (gradient fill, image crop, vertical text…).
 */

const image: MediaAsset = { id: 'm1', mime: 'image/png', width: 100, height: 100 };

function docWith(element: SlideDoc['slides'][number]['elements'][number]): SlideDoc {
  const doc = createDoc('cap');
  doc.slides[0].elements = [element];
  return doc;
}

function shape(doc: SlideDoc): ShapeElement {
  const element = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
  doc.slides[0].elements = [element];
  return element;
}

describe('能力矩阵自洽', () => {
  it('feature id 唯一', () => {
    const ids = EXPORT_FEATURES.map((spec) => spec.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('blocking 只出现在"pptxgen 做不到、legacy 做得到"的特性上', () => {
    for (const spec of EXPORT_FEATURES.filter((item) => item.blocking)) {
      expect(spec.pptxgen, spec.id).not.toBe('full');
      // 否则路由会把文档推到一个同样做不到的通道
      expect(spec.legacy, spec.id).toBe('full');
    }
  });

  it('blocking 集合与旧 requiresLegacy 规则一致（路由面快照）', () => {
    expect(
      EXPORT_FEATURES.filter((spec) => spec.blocking)
        .map((spec) => spec.id)
        .sort(),
    ).toEqual(
      [
        'actionNonUrl',
        'adjustValues',
        'connectorBinding',
        'customGeometry',
        'hiddenSlide',
        'media',
        'motion',
        'sections',
      ].sort(),
    );
  });
});

describe('特性计数', () => {
  it('渐变 / 图案 / 图片填充（形状与文本框）', () => {
    const doc = createDoc('fills');
    const gradient = shape(doc);
    gradient.fill = { type: 'gradient', angle: 90, stops: [{ offset: 0, color: '#fff' }] };
    const pattern = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    pattern.fill = { type: 'pattern', prst: 'pct5', fgColor: '#000', bgColor: '#fff' };
    const picture = createTextElement(doc, 'x') as TextElement;
    picture.fill = { type: 'image', mediaId: image.id, mode: 'stretch' };
    doc.slides[0].elements = [gradient, pattern, picture];

    const counts = collectFeatureCounts(doc);
    expect(counts.gradientFill).toBe(1);
    expect(counts.patternFill).toBe(1);
    expect(counts.imageFill).toBe(1);
  });

  it('渐变 / 图案背景（页面与母版都算）', () => {
    const doc = createDoc('backgrounds');
    doc.slides[0].background = {
      type: 'gradient',
      angle: 0,
      stops: [{ offset: 0, color: '#fff' }],
    };
    doc.masters[0].background = { type: 'pattern', prst: 'pct5', fgColor: '#000', bgColor: '#fff' };

    const counts = collectFeatureCounts(doc);
    expect(counts.gradientBackground).toBe(1);
    expect(counts.patternBackground).toBe(1);
  });

  it('形状/文本框的效果各计一次', () => {
    const doc = createDoc('shape-effects');
    const element = shape(doc);
    element.glow = { color: '#ffc000', radius: 8, opacity: 0.6 };
    element.softEdge = { radius: 6 };
    element.innerShadow = { color: '#000', blur: 4, offsetX: 2, offsetY: 2 };

    const counts = collectFeatureCounts(doc);
    expect(counts.glow).toBe(1);
    expect(counts.softEdge).toBe(1);
    expect(counts.innerShadow).toBe(1);
    expect(counts.unsupportedEffect).toBe(0);
  });

  it('图片属性；图片效果与形状同口径（p:pic 补丁写 p:spPr，M3-1）', () => {
    const doc = createDoc('image');
    const element = createImageElement(doc, image) as ImageElement;
    element.glow = { color: '#ffc000', radius: 8, opacity: 0.6 };
    element.softEdge = { radius: 6 };
    element.innerShadow = { color: '#000', blur: 4, offsetX: 2, offsetY: 2 };
    element.crop = { left: 0.1, top: 0, right: 0, bottom: 0 };
    element.adjust = { brightness: 0.2 };
    element.clipShape = 'ellipse';
    element.cornerRadius = 8;
    element.shadow = { color: '#000', blur: 4, offsetX: 1, offsetY: 1 };
    doc.slides[0].elements = [element];

    const counts = collectFeatureCounts(doc);
    // 图片由 `p:pic` 补丁重建 spPr → 效果与形状一样是"能写出来"的特性，不再算损失
    expect(counts.glow).toBe(1);
    expect(counts.softEdge).toBe(1);
    expect(counts.innerShadow).toBe(1);
    expect(counts.unsupportedEffect).toBe(0);
    expect(counts.imageCrop).toBe(1);
    expect(counts.imageAdjust).toBe(1);
    expect(counts.imageClipShape).toBe(1);
    expect(counts.imageFrame).toBe(1);
  });

  it('没有 spPr 的对象（图表）效果仍计入 unsupportedEffect', () => {
    const doc = createDoc('chart-effects');
    const chart = createChartElement(doc, 'bar');
    chart.glow = { color: '#ffc000', radius: 8 };
    chart.shadow = { color: '#000', blur: 4, offsetX: 1, offsetY: 1 };
    doc.slides[0].elements = [chart];

    const counts = collectFeatureCounts(doc);
    expect(counts.glow).toBe(0);
    expect(counts.unsupportedEffect).toBe(2);
  });

  it('组合内的元素递归计数', () => {
    const doc = createDoc('group');
    const inner = shape(doc);
    inner.fill = { type: 'gradient', angle: 0, stops: [{ offset: 0, color: '#fff' }] };
    const group = {
      ...createShapeElement(doc, { kind: 'rect', prst: 'rect' }),
      type: 'group',
      children: [inner],
    } as unknown as ShapeElement;
    doc.slides[0].elements = [group];

    const counts = collectFeatureCounts(doc);
    expect(counts.group).toBe(1);
    expect(counts.gradientFill).toBe(1);
  });

  it('竖排文本与 run 级超链接', () => {
    const doc = createDoc('text');
    const element = createTextElement(doc, 'hello') as TextElement;
    element.body.vert = 'vert270';
    element.body.paragraphs[0].runs[0].style = { hyperlink: 'https://example.com' };
    doc.slides[0].elements = [element];

    const counts = collectFeatureCounts(doc);
    expect(counts.vertText).toBe(1);
    expect(counts.runHyperlink).toBe(1);
  });

  it('图表 / 图标 / 公式 / 占位符 / 连接线绑定', () => {
    const doc = createDoc('objects');
    const chart = createChartElement(doc, 'bar');
    const icon = createIconElement(doc, 'star');
    const formula = createFormulaElement(doc);
    const line = createLineElement(doc) as LineElement;
    line.startCxn = { shapeId: 'a', site: 0 };
    const placeholder = {
      ...createShapeElement(doc, { kind: 'rect', prst: 'rect' }),
      type: 'placeholder',
    } as unknown as ShapeElement;
    doc.slides[0].elements = [chart, icon, formula, line, placeholder];

    const counts = collectFeatureCounts(doc);
    expect(counts.chart).toBe(1);
    expect(counts.icon).toBe(1);
    expect(counts.formula).toBe(1);
    expect(counts.connectorBinding).toBe(1);
    expect(counts.placeholderElement).toBe(1);
  });

  it('隐藏页 / 动画 / 节', () => {
    const doc = createDoc('routing');
    shape(doc);
    doc.slides[0].hidden = true;
    doc.slides[0].transition = { type: 'fade', duration: 400, advanceOnClick: true };
    // 节需要至少两段才算真分组（见 model/sections.hasSections）
    doc.slides.push(createSlide(doc.slides[0].layoutId));
    doc.sections = [
      { id: 's1', name: 'A', startSlideId: doc.slides[0].id },
      { id: 's2', name: 'B', startSlideId: doc.slides[1].id },
    ];

    const counts = collectFeatureCounts(doc);
    expect(counts.hiddenSlide).toBe(1);
    expect(counts.motion).toBe(1);
    expect(counts.sections).toBe(1);
  });

  it('母版上的非 rect/text/image/line 元素', () => {
    const doc = createDoc('master');
    const table = {
      ...createShapeElement(doc, { kind: 'rect', prst: 'rect' }),
      type: 'table',
    } as unknown as ShapeElement;
    doc.masters[0].elements = [table];

    expect(collectFeatureCounts(doc).masterObject).toBe(1);
  });
});

describe('通道选择（与旧 requiresLegacy 行为一致）', () => {
  it('普通文档走 pptxgen，且没有损失', () => {
    const doc = docWith(createShapeElement(createDoc('x'), { kind: 'rect', prst: 'rect' }));
    const analysis = analyzeExport(doc);
    expect(analysis.channel).toBe('pptxgen');
    expect(analysis.total).toBe(0);
    expect(toFidelityIssues(analysis)).toEqual([]);
  });

  it('渐变填充由后处理补丁重画：pptxgen 通道一样无损', () => {
    const doc = createDoc('gradient');
    const element = shape(doc);
    element.fill = { type: 'gradient', angle: 90, stops: [{ offset: 0, color: '#ff0000' }] };

    expect(hasBlockingFeature(doc)).toBe(false);
    const analysis = analyzeExport(doc);
    expect(analysis.channel).toBe('pptxgen');
    expect(analysis.losses).toEqual([]);
    expect(analysis.recommended).toBe('pptxgen');
  });

  it('图片 6 项属性自 M3-1 起两通道无损，不再产生提示', () => {
    const doc = createDoc('image');
    const element = createImageElement(doc, image) as ImageElement;
    element.crop = { left: 0.2, top: 0, right: 0, bottom: 0 };
    element.adjust = { brightness: 0.2 };
    element.clipShape = 'ellipse';
    element.cornerRadius = 8;
    element.stroke = { color: '#ff0000', width: 2 };
    element.glow = { color: '#ffc000', radius: 8 };
    doc.slides[0].elements = [element];

    const analysis = analyzeExport(doc);
    expect(analysis.channel).toBe('pptxgen');
    expect(analysis.losses).toEqual([]);
    expect(analysis.byChannel.legacy).toEqual([]);
    expect(toFidelityIssues(analysis)).toEqual([]);
  });

  it('形状上的 glow 由补丁重画，不再把文档推去手写通道', () => {
    const doc = createDoc('glow');
    const element = shape(doc);
    element.glow = { color: '#ffc000', radius: 8, opacity: 0.6 };

    expect(hasBlockingFeature(doc)).toBe(false);
    const analysis = analyzeExport(doc);
    expect(analysis.channel).toBe('pptxgen');
    expect(analysis.losses).toEqual([]);
  });

  it('图片效果由 p:pic 补丁写入，两通道都无损且不阻塞路由', () => {
    const doc = createDoc('image-glow');
    const element = createImageElement(doc, image) as ImageElement;
    element.glow = { color: '#ffc000', radius: 8, opacity: 0.6 };
    element.shadow = { color: '#000', blur: 4, offsetX: 1, offsetY: 1 };
    doc.slides[0].elements = [element];

    expect(hasBlockingFeature(doc)).toBe(false);
    const analysis = analyzeExport(doc);
    expect(analysis.channel).toBe('pptxgen');
    expect(analysis.losses).toEqual([]);
    expect(analysis.byChannel.legacy).toEqual([]);
  });

  it('图表两通道都无损；被动画推去手写通道也不再记数据损失', () => {
    const doc = createDoc('chart');
    const chart = createChartElement(doc, 'bar');
    doc.slides[0].elements = [chart];
    expect(analyzeExport(doc).total).toBe(0);

    doc.slides[0].transition = { type: 'fade', duration: 400, advanceOnClick: true };
    const analysis = analyzeExport(doc);
    expect(analysis.channel).toBe('legacy');
    // 手写通道借 pptxgenjs 写原生图表部件，动画把它推过去也不再丢图表
    expect(analysis.losses).toEqual([]);
    expect(analysis.byChannel.legacy).toEqual([]);
  });

  it('显式 channel 覆盖仍然生效', () => {
    const doc = docWith(createShapeElement(createDoc('x'), { kind: 'rect', prst: 'rect' }));
    expect(resolveExportChannel(doc, { channel: 'legacy' })).toBe('legacy');
    expect(analyzeExport(doc, { channel: 'legacy' }).channel).toBe('legacy');
  });
});

describe('补漆失败（M2-3）', () => {
  it('运行时失败按 paintPatch 一条计入所选通道，手写通道不受影响', () => {
    const doc = docWith(createShapeElement(createDoc('x'), { kind: 'rect', prst: 'rect' }));

    // 失败数只能由导出侧传入：文档本身看不出补漆会跳过谁
    expect(collectFeatureCounts(doc).paintPatch).toBe(0);
    expect(analyzeExport(doc).losses).toEqual([]);

    const analysis = analyzeExport(doc, { paintPatchFailures: 2 });
    expect(analysis.channel).toBe('pptxgen');
    expect(analysis.losses).toEqual([
      { feature: 'paintPatch', label: 'paint patch fallback', kind: 'visual', count: 2 },
    ]);
    expect(analysis.byChannel.legacy).toEqual([]);
    expect(toFidelityIssues(analysis)[0].detail).toContain('paint patch fallback ×2');
  });

  it('失败不会让文档被扣上 blocking（导出已经成功，只是外观降级）', () => {
    const doc = docWith(createShapeElement(createDoc('x'), { kind: 'rect', prst: 'rect' }));
    const analysis = analyzeExport(doc, { paintPatchFailures: 1 });
    // 通道不变（导出确实已经走完 pptxgen），失败只是外观损失
    expect(analysis.channel).toBe('pptxgen');
    expect(hasBlockingFeature(doc)).toBe(false);
    // `recommended` 是可选的建议值：此刻手写通道确实会更好，所以翻到 legacy 是对的
    expect(analysis.recommended).toBe('legacy');
  });
});

describe('Fidelity 适配', () => {
  it('数据丢失与外观差异各合并为一条，detail 列特性名', () => {
    const doc = createDoc('mixed');
    // 图标两通道都只能栅格化 → 数据丢失；图标没有 p:spPr，效果两通道都丢 → 外观差异
    const icon = createIconElement(doc, 'star');
    icon.glow = { color: '#ffc000', radius: 8 };
    doc.slides[0].elements = [icon];

    const issues = toFidelityIssues(analyzeExport(doc));
    expect(issues.map((issue) => issue.code)).toEqual([
      'slide.exportContentLoss',
      'slide.exportAppearanceLoss',
    ]);
    expect(issues[0].messageKey).toBe('tools.slide.exportContentLoss');
    expect(issues[0].count).toBe(1);
    expect(issues[0].detail).toContain('icon ×1');
    expect(issues[1].count).toBe(1);
    expect(issues[1].detail).toContain('effect on unsupported object ×1');
  });

  it('手写通道的原生图表部件生成失败时按 chart fallback 记账', () => {
    const doc = docWith(createChartElement(createDoc('chart'), 'bar'));
    // 静态账本里手写通道也能写原生图表，失败只能在运行时由导出侧传入
    expect(collectFeatureCounts(doc).chartFallback).toBe(0);
    expect(analyzeExport(doc, { channel: 'legacy' }).losses).toEqual([]);

    const analysis = analyzeExport(doc, { channel: 'legacy', chartFallbacks: 1 });
    expect(analysis.losses).toEqual([
      { feature: 'chartFallback', label: 'chart fallback', kind: 'data', count: 1 },
    ]);
    expect(analysis.total).toBe(1);
  });
});

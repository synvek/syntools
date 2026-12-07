import { describe, expect, it } from 'vitest';
import {
  clampPan,
  computeSnap,
  computeAlign,
  computeDistribute,
  computeGapHints,
  scaleDocForSize,
  unionBounds,
  normalizeAngle,
  containInto,
  fitScale,
  buildExportFilename,
  type AlignBox,
  type Guide,
} from './core';
import { createDoc, createTextElement } from './model/factory';

describe('吸附对齐', () => {
  it('吸附到页面中心线', () => {
    const result = computeSnap(
      { x: 620, y: 100, width: 100, height: 50 },
      [],
      { width: 1280, height: 720 },
      6,
    );
    // Every edge/center line is beyond tolerance from the page center line → no snap
    expect(result.x).toBe(620);
    expect(result.guides).toEqual([]);
  });

  it('在容差内吸附并产生参考线', () => {
    const result = computeSnap(
      { x: 636, y: 100, width: 60, height: 50 },
      [],
      { width: 1280, height: 720 },
      6,
    );
    expect(result.x).toBe(640);
    expect((result.guides as Guide[]).some((g) => g.axis === 'x' && g.position === 640)).toBe(true);
  });

  it('与其它元素的边缘对齐', () => {
    const result = computeSnap(
      { x: 103, y: 300, width: 100, height: 40 },
      [{ x: 100, y: 100, width: 100, height: 40 }],
      { width: 1280, height: 720 },
      6,
    );
    expect(result.x).toBe(100);
  });
});

describe('工具函数', () => {
  it('角度归一化', () => {
    expect(normalizeAngle(370)).toBe(10);
    expect(normalizeAngle(-90)).toBe(270);
  });

  it('containInto 等比缩小不放大超过 1 倍', () => {
    expect(containInto({ width: 400, height: 300 }, { width: 200, height: 200 })).toEqual({
      width: 200,
      height: 150,
    });
    expect(containInto({ width: 100, height: 100 }, { width: 400, height: 400 })).toEqual({
      width: 100,
      height: 100,
    });
  });

  it('fitScale 留出边距并限制上限', () => {
    expect(fitScale({ width: 1280, height: 720 }, { width: 1400, height: 900 })).toBeCloseTo(
      1.044,
      3,
    );
    expect(fitScale({ width: 1280, height: 720 }, { width: 300, height: 300 })).toBeGreaterThan(
      0.1,
    );
  });

  it('网格吸附：无对齐命中时吸附到最近网格线', () => {
    const result = computeSnap(
      { x: 103, y: 47, width: 50, height: 30 },
      [],
      { width: 400, height: 300 },
      6,
      { grid: 24 },
    );
    // 103 → 96 (multiple of 24), 47 → 48
    expect(result.x).toBe(96);
    expect(result.y).toBe(48);
    // Grid snapping produces no guides
    expect(result.guides).toHaveLength(0);
  });

  it('手动参考线参与吸附并产生参考线', () => {
    const result = computeSnap(
      { x: 197, y: 10, width: 40, height: 20 },
      [],
      { width: 400, height: 300 },
      6,
      { extraX: [200], extraY: [] },
    );
    expect(result.x).toBe(200);
    expect(result.guides.some((guide) => guide.axis === 'x' && guide.position === 200)).toBe(true);
  });

  it('网格关闭时不吸附', () => {
    const result = computeSnap({ x: 103, y: 47, width: 50, height: 30 }, [], {
      width: 400,
      height: 300,
    });
    expect(result.x).toBe(103);
    expect(result.y).toBe(47);
  });

  it('导出文件名清洗', () => {
    expect(buildExportFilename('我的 演示/v1', 'pptx')).toBe('我的 演示v1.pptx');
    expect(buildExportFilename('   ', 'pptx')).toBe('presentation.pptx');
  });
});

describe('对齐与分布', () => {
  const page: AlignBox = { x: 0, y: 0, width: 1280, height: 720 };

  it('unionBounds 求并集包围盒', () => {
    expect(
      unionBounds([
        { x: 10, y: 20, width: 100, height: 50 },
        { x: 200, y: 5, width: 60, height: 40 },
      ]),
    ).toEqual({ x: 10, y: 5, width: 250, height: 65 });
    expect(unionBounds([])).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  it('多选左对齐：对齐到选中元素的包围盒左边缘', () => {
    const targets = [
      { x: 10, y: 0, width: 100, height: 50 },
      { x: 300, y: 80, width: 60, height: 40 },
    ];
    expect(computeAlign('left', targets, unionBounds(targets))).toEqual([
      { dx: 0, dy: 0 },
      { dx: -290, dy: 0 },
    ]);
  });

  it('单选对齐：对齐到页面', () => {
    const single = [{ x: 120, y: 60, width: 200, height: 100 }];
    expect(computeAlign('left', single, page)).toEqual([{ dx: -120, dy: 0 }]);
    expect(computeAlign('right', single, page)).toEqual([{ dx: 960, dy: 0 }]);
    expect(computeAlign('hcenter', single, page)).toEqual([{ dx: 420, dy: 0 }]);
    expect(computeAlign('top', single, page)).toEqual([{ dx: 0, dy: -60 }]);
    expect(computeAlign('bottom', single, page)).toEqual([{ dx: 0, dy: 560 }]);
    expect(computeAlign('vcenter', single, page)).toEqual([{ dx: 0, dy: 250 }]);
  });

  it('等间距分布：首末不动，中间间隙相等', () => {
    // Three 100-wide boxes spanning 500 → gap (500-300)/2 = 100
    const targets = [
      { x: 0, y: 0, width: 100, height: 50 },
      { x: 50, y: 0, width: 100, height: 50 },
      { x: 400, y: 0, width: 100, height: 50 },
    ];
    const deltas = computeDistribute('horizontal', targets);
    expect(deltas[0]).toEqual({ dx: 0, dy: 0 });
    expect(deltas[2]).toEqual({ dx: 0, dy: 0 });
    expect(targets[1].x + deltas[1].dx).toBe(200);
  });

  it('少于 3 个对象时分布为空操作', () => {
    const targets = [
      { x: 0, y: 0, width: 100, height: 50 },
      { x: 400, y: 0, width: 100, height: 50 },
    ];
    expect(computeDistribute('horizontal', targets)).toEqual([
      { dx: 0, dy: 0 },
      { dx: 0, dy: 0 },
    ]);
  });

  it('纵向分布按 y 轴排序', () => {
    const targets = [
      { x: 0, y: 0, width: 100, height: 40 },
      { x: 0, y: 30, width: 100, height: 40 },
      { x: 0, y: 300, width: 100, height: 40 },
    ];
    const deltas = computeDistribute('vertical', targets);
    // Span 340, total height 120 → gap 110; the middle element lands at y=150 (first/last stay at 0 and 300)
    expect(deltas[0].dy).toBe(0);
    expect(deltas[2].dy).toBe(0);
    expect(targets[1].y + deltas[1].dy).toBe(150);
    expect(deltas.every((item) => item.dx === 0)).toBe(true);
  });
});

describe('页面尺寸调整', () => {
  it('等比缩放内容并保持居中（16:9 → 4:3）', () => {
    const doc = createDoc('resize');
    const text = createTextElement(doc, 'hello');
    doc.slides[0].elements = [text];

    const scaled = scaleDocForSize(doc, 960, 720);
    expect(scaled.width).toBe(960);
    expect(scaled.height).toBe(720);

    const after = scaled.slides[0].elements[0];
    // Contain semantics: min(960/1280, 720/720) = 0.75
    expect(after.width).toBe(Math.round(text.width * 0.75));
    expect(after.height).toBe(Math.round(text.height * 0.75));
    expect(after.x + after.width / 2).toBeCloseTo(960 / 2, 0);
    expect(after.y + after.height / 2).toBeCloseTo(720 / 2, 0);
  });

  it('不修改原文档（纯函数）', () => {
    const doc = createDoc('pure');
    doc.slides[0].elements = [createTextElement(doc, 'x')];
    const before = doc.slides[0].elements[0].width;

    scaleDocForSize(doc, 960, 720);

    expect(doc.width).toBe(1280);
    expect(doc.height).toBe(720);
    expect(doc.slides[0].elements[0].width).toBe(before);
  });

  it('母版与版式元素一起缩放', () => {
    const doc = createDoc('master');
    doc.masters[0].elements = [createTextElement(doc, 'm')];
    doc.layouts[0].elements = [createTextElement(doc, 'l')];

    const scaled = scaleDocForSize(doc, 640, 360);

    expect(scaled.masters[0].elements[0].width).toBe(
      Math.round(doc.masters[0].elements[0].width / 2),
    );
    expect(scaled.layouts[0].elements[0].width).toBe(
      Math.round(doc.layouts[0].elements[0].width / 2),
    );
  });

  it('A4 纵向切换到横向时内容不溢出', () => {
    const doc = createDoc('a4', 'a4'); // 794×1123
    doc.slides[0].elements = [
      { ...createTextElement(doc, 'a4'), x: 0, y: 0, width: 794, height: 1123 },
    ];

    const scaled = scaleDocForSize(doc, 1123, 794);
    const after = scaled.slides[0].elements[0];

    expect(after.x).toBeGreaterThanOrEqual(0);
    expect(after.y).toBeGreaterThanOrEqual(0);
    expect(after.x + after.width).toBeLessThanOrEqual(1123);
    expect(after.y + after.height).toBeLessThanOrEqual(794);
  });
});

describe('拖动间距提示', () => {
  const box = { x: 100, y: 100, width: 100, height: 60 };

  it('右侧邻居给出水平间距', () => {
    const hints = computeGapHints(box, [{ x: 250, y: 100, width: 100, height: 60 }]);
    expect(hints).toHaveLength(1);
    expect(hints[0].axis).toBe('x');
    expect(hints[0].distance).toBe(50);
    expect(hints[0].from.x).toBe(200);
    expect(hints[0].to.x).toBe(250);
  });

  it('左侧邻居方向相反', () => {
    const hints = computeGapHints(box, [{ x: 0, y: 100, width: 60, height: 60 }]);
    expect(hints[0].distance).toBe(40);
    expect(hints[0].from.x).toBe(100);
    expect(hints[0].to.x).toBe(60);
  });

  it('垂直与水平各最多一条，取最近的那个', () => {
    const hints = computeGapHints(box, [
      { x: 400, y: 100, width: 50, height: 60 }, // 右侧 200，超限
      { x: 250, y: 100, width: 50, height: 60 }, // 右侧 50
      { x: 150, y: 120, width: 40, height: 20 }, // 完全落在 box 内，重叠忽略
      { x: 100, y: 200, width: 100, height: 50 }, // 下方 40
      { x: 100, y: 195, width: 100, height: 50 }, // 下方 35，更近
    ]);

    expect(hints).toHaveLength(2);
    expect(hints.find((hint) => hint.axis === 'x')?.distance).toBe(50);
    expect(hints.find((hint) => hint.axis === 'y')?.distance).toBe(35);
  });

  it('超过上限或相互重叠时不提示', () => {
    expect(computeGapHints(box, [{ x: 1000, y: 100, width: 50, height: 60 }])).toHaveLength(0);
    expect(computeGapHints(box, [{ x: 120, y: 120, width: 50, height: 40 }])).toHaveLength(0);
  });

  it('没有邻居时返回空数组', () => {
    expect(computeGapHints(box, [])).toEqual([]);
  });

  it('自定义上限生效', () => {
    expect(computeGapHints(box, [{ x: 250, y: 100, width: 50, height: 60 }], 20)).toHaveLength(0);
  });
});

describe('画布平移边界', () => {
  const doc = { width: 1280, height: 720 };

  it('页面放得下的轴锁定居中，不允许把页面移走', () => {
    expect(clampPan(doc, { width: 1000, height: 700, scale: 0.5, panX: 400, panY: -600 })).toEqual({
      panX: 0,
      panY: 0,
    });
  });

  it('放大超出视口时只允许滚到页面边缘对齐', () => {
    // 1280×720 在 100% 下比 1000×700 的视口大，水平差 280、垂直差 20
    expect(clampPan(doc, { width: 1000, height: 700, scale: 1, panX: -900, panY: -900 })).toEqual({
      panX: -280,
      panY: -20,
    });
    expect(clampPan(doc, { width: 1000, height: 700, scale: 1, panX: 120, panY: 80 })).toEqual({
      panX: 0,
      panY: 0,
    });
  });

  it('一轴放得下、另一轴放不下时各算各的', () => {
    // 横向放得下（1280 × 1.2 = 1536 < 1600），竖向溢出（720 × 1.2 = 864 > 700）
    expect(clampPan(doc, { width: 1600, height: 700, scale: 1.2, panX: -300, panY: -90 })).toEqual({
      panX: 0,
      panY: -90,
    });
  });

  it('视口未测量或比例未适配时原样返回，避免初始化阶段误清平移', () => {
    expect(clampPan(doc, { width: 0, height: 0, scale: 1, panX: 50, panY: -40 })).toEqual({
      panX: 50,
      panY: -40,
    });
    expect(clampPan(doc, { width: 1000, height: 700, scale: 0, panX: 50, panY: -40 })).toEqual({
      panX: 50,
      panY: -40,
    });
  });
});

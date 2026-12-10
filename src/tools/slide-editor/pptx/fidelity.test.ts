import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  createChartElement,
  createDoc,
  createLineElement,
  createMaster,
  createShapeElement,
  createTableElement,
  createTextElement,
} from '../model/factory';
import type {
  ChartElement,
  GroupElement,
  ImageElement,
  LineElement,
  ShapeElement,
  SlideDoc,
  TableElement,
  TextElement,
} from '../model/types';
// These assert the hand-written channel (explicit DrawingML), so legacy is requested on purpose.
import { exportPptx, exportPptxLegacy } from './export';
import { importPptxFile, __internals } from './import';

/**
 * Round-trip regressions for text / shape / table properties that the writer emitted (or the
 * model supported) while the reader silently dropped them — plus the unit mismatches that made
 * line spacing and paragraph spacing drift on every save/reopen.
 */

async function roundTrip(doc: SlideDoc): Promise<SlideDoc> {
  const exported = await exportPptxLegacy(doc);
  expect(exported.ok).toBe(true);
  if (!exported.ok) throw new Error(exported.error);
  const imported = await importPptxFile(new File([exported.value], 'fidelity.pptx'));
  expect(imported.ok).toBe(true);
  if (!imported.ok) throw new Error(imported.error);
  return imported.value.doc;
}

/** Same, through the default (pptxgen) channel — the one that carries hyperlinks and native charts */
async function roundTripDefault(doc: SlideDoc): Promise<SlideDoc> {
  const exported = await exportPptx(doc);
  expect(exported.ok).toBe(true);
  if (!exported.ok) throw new Error(exported.error);
  const imported = await importPptxFile(new File([exported.value], 'fidelity-default.pptx'));
  expect(imported.ok).toBe(true);
  if (!imported.ok) throw new Error(imported.error);
  return imported.value.doc;
}

async function slideXmlOf(bytes: Uint8Array, part = 'ppt/slides/slide1.xml'): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  return (await zip.file(part)?.async('string')) ?? '';
}

/**
 * Rewrite slide1.xml of an exported package, so tests can exercise markup our own writer never
 * produces (hidden objects, underline variants, …) without hand-building a whole pptx.
 */
async function patchSlideXml(
  bytes: Uint8Array,
  patch: (xml: string) => string,
): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(bytes);
  const xml = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
  zip.file('ppt/slides/slide1.xml', patch(xml));
  return zip.generateAsync({ type: 'uint8array' });
}

async function importBytes(bytes: Uint8Array): Promise<SlideDoc> {
  const imported = await importPptxFile(new File([bytes], 'patched.pptx'));
  expect(imported.ok).toBe(true);
  if (!imported.ok) throw new Error(imported.error);
  return imported.value.doc;
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

function textDoc(configure: (text: TextElement) => void): SlideDoc {
  const doc = createDoc('fidelity');
  const text = createTextElement(doc, 'Spacing sample') as TextElement;
  text.x = 80;
  text.y = 60;
  text.width = 400;
  text.height = 120;
  configure(text);
  doc.slides[0].elements = [text];
  return doc;
}

async function firstElement(
  doc: SlideDoc,
): Promise<SlideDoc['slides'][number]['elements'][number]> {
  const back = await roundTrip(doc);
  const element = back.slides[0].elements[0];
  expect(element).toBeDefined();
  return element as SlideDoc['slides'][number]['elements'][number];
}

describe('段落间距（单位：spcPct 1/1000 %，spcPts 1/100 pt）', () => {
  it('导出写的是规范单位', async () => {
    const doc = textDoc((text) => {
      text.body.paragraphs[0] = {
        ...text.body.paragraphs[0],
        lineSpacing: 1.5,
        spaceBefore: 12,
        spaceAfter: 9,
      };
    });
    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const zip = await JSZip.loadAsync(exported.value);
    const xml = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    // 150% line spacing, not 1.5%
    expect(xml).toContain('<a:spcPct val="150000"/>');
    // 12px = 9pt = 900 hundredths of a point
    expect(xml).toContain('<a:spcPts val="900"/>');
    expect(xml).toContain('<a:spcPts val="675"/>');
  });

  it('行距 / 段前 / 段后往返后保持', async () => {
    const doc = textDoc((text) => {
      text.body.paragraphs[0] = {
        ...text.body.paragraphs[0],
        lineSpacing: 1.5,
        spaceBefore: 12,
        spaceAfter: 8,
      };
    });
    const element = (await firstElement(doc)) as TextElement;
    expect(element.type).toBe('text');
    const paragraph = element.body.paragraphs[0];
    expect(paragraph.lineSpacing).toBeCloseTo(1.5, 3);
    expect(paragraph.spaceBefore).toBeCloseTo(12, 3);
    expect(paragraph.spaceAfter).toBeCloseTo(8, 3);
  });
});

describe('文本框 bodyPr', () => {
  it('autoFit 往返保持（normAutofit / spAutoFit 都识别）', async () => {
    const element = (await firstElement(
      textDoc((text) => {
        text.body.autoFit = 'autofit';
      }),
    )) as TextElement;
    expect(element.body.autoFit).toBe('autofit');
  });

  it('竖向排版 vert 往返保持', async () => {
    const element = (await firstElement(
      textDoc((text) => {
        text.body.vert = 'vert270';
      }),
    )) as TextElement;
    expect(element.body.vert).toBe('vert270');
  });

  it('竖向排版在默认通道也保留（M3-3：pptxgenjs 骨架 + 补 bodyPr@vert）', async () => {
    const doc = textDoc((text) => {
      text.body.vert = 'vert';
    });

    const exported = await exportPptx(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const xml = await slideXmlOf(exported.value);
    // addText 没有 vert 选项，出现它证明后处理补丁生效
    expect(xml).toMatch(/<a:bodyPr[^>]*\svert="vert"/);

    const imported = await importPptxFile(new File([exported.value], 'vert-default.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    const back = imported.value.doc.slides[0].elements[0] as TextElement;
    expect(back.type).toBe('text');
    expect(back.body.vert).toBe('vert');
  });

  it('圆角文本框走 roundRect + adj1 并还原 cornerRadius', async () => {
    const doc = textDoc((text) => {
      text.cornerRadius = 18;
    });
    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const zip = await JSZip.loadAsync(exported.value);
    const xml = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    expect(xml).toContain('<a:prstGeom prst="roundRect">');
    // 18 / min(400, 120) = 0.15
    expect(xml).toContain('fmla="val 15000"');

    const element = (await firstElement(doc)) as TextElement;
    expect(element.type).toBe('text');
    expect(element.cornerRadius).toBe(18);
  });
});

describe('run 级属性', () => {
  it('字距 / 上下标 / 高亮往返保持', async () => {
    const element = (await firstElement(
      textDoc((text) => {
        text.body.paragraphs[0].runs = [
          { text: 'sup', style: { spacing: 1.5, baseline: 30000, highlight: '#FFF2CC' } },
          { text: 'sub', style: { baseline: -25000 } },
        ];
      }),
    )) as TextElement;
    const [sup, sub] = element.body.paragraphs[0].runs;
    expect(sup?.style?.spacing).toBeCloseTo(1.5, 3);
    expect(sup?.style?.baseline).toBe(30000);
    // The reader normalises every colour through normalizeHex (#rrggbb)
    expect(sup?.style?.highlight?.toUpperCase()).toBe('#FFF2CC');
    expect(sub?.style?.baseline).toBe(-25000);
  });

  it('normAutofit 的 fontScale / lnSpcReduction 往返保持', async () => {
    const doc = textDoc((text) => {
      text.body.autoFit = 'autofit';
      text.body.fontScale = 0.75;
      text.body.lineSpacingReduction = 0.1;
    });
    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const xml = await slideXmlOf(exported.value);
    // 不写回 fontScale，PowerPoint 下次打开会从 100 % 再缩一次
    expect(xml).toContain('fontScale="75000"');
    expect(xml).toContain('lnSpcReduction="10000"');

    const element = (await firstElement(await importBytes(exported.value))) as TextElement;
    expect(element.body.fontScale).toBeCloseTo(0.75, 5);
    expect(element.body.lineSpacingReduction).toBeCloseTo(0.1, 5);
  });

  it('字号按画布 px 存、按 1/100 pt 写，往返不漂移', async () => {
    const doc = textDoc((text) => {
      text.body.paragraphs[0].runs = [{ text: 'x', style: { size: 32 } }];
    });
    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    // 32 px @96dpi = 24 pt → sz="2400"（曾经把 px 当 pt，写出 sz="3200"）
    expect(await slideXmlOf(exported.value)).toContain('sz="2400"');
    const element = (await firstElement(await importBytes(exported.value))) as TextElement;
    expect(element.body.paragraphs[0].runs[0].style?.size).toBeCloseTo(32, 3);
  });

  it('run 内的硬换行写成 a:br，首尾空格写 xml:space', async () => {
    const doc = textDoc((text) => {
      text.body.paragraphs[0].runs = [{ text: 'first\n  second  ' }];
    });
    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const xml = await slideXmlOf(exported.value);
    // 换行必须是 a:br，否则 PowerPoint 与回读都会把两行并成一行
    expect(xml).toContain('<a:br>');
    expect(xml).toContain('xml:space="preserve"');

    const element = (await firstElement(await importBytes(exported.value))) as TextElement;
    const joined = element.body.paragraphs[0].runs.map((run) => run.text).join('');
    expect(joined).toBe('first\n  second  ');
  });
});

describe('形状描边', () => {
  it('虚线样式往返保持', async () => {
    const doc = createDoc('dash');
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    shape.stroke = { color: '#112233', width: 2, dash: [8, 4] };
    doc.slides[0].elements = [shape];

    const element = (await firstElement(doc)) as ShapeElement;
    expect(element.type).toBe('shape');
    expect(element.stroke?.dash).toEqual([8, 4]);
  });
});

describe('表格', () => {
  function tableDoc(): SlideDoc {
    const doc = createDoc('table-fidelity');
    const table = createTableElement(doc, 2, 2) as TableElement;
    table.borderColor = '#123456';
    table.rows[0][0] = {
      ...table.rows[0][0],
      text: 'A1',
      fill: '#1F3864',
      color: '#FFFFFF',
      bold: true,
    };
    table.rows[0][1] = { ...table.rows[0][1], text: 'B1', fill: '#FFF2CC' };
    doc.slides[0].elements = [table];
    return doc;
  }

  it('单元格底色与边框色写进 a:tcPr（顺序：边框 → 填充）', async () => {
    const exported = await exportPptxLegacy(tableDoc());
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const zip = await JSZip.loadAsync(exported.value);
    const xml = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    expect(xml).toContain('<a:lnL w="12700"');
    expect(xml).toContain('<a:srgbClr val="123456"/>');
    expect(xml).toContain('<a:srgbClr val="1F3864"/>');
    expect(xml.indexOf('<a:lnL')).toBeLessThan(xml.indexOf('val="1F3864"'));
  });

  it('单元格底色与表格边框色往返保持', async () => {
    const element = (await firstElement(tableDoc())) as TableElement;
    expect(element.type).toBe('table');
    expect(element.rows[0][0].fill?.toUpperCase()).toBe('#1F3864');
    expect(element.rows[0][1].fill?.toUpperCase()).toBe('#FFF2CC');
    expect(element.borderColor?.toUpperCase()).toBe('#123456');
    expect(element.rows[0][0].bold).toBe(true);
  });
});

describe('超链接与元素名称', () => {
  it('run 级超链接经默认通道往返保留', async () => {
    const doc = textDoc((text) => {
      text.body.paragraphs[0].runs = [
        { text: 'docs', style: { hyperlink: 'https://example.com/docs' } },
      ];
    });
    const back = await roundTripDefault(doc);
    const element = back.slides[0].elements[0] as TextElement;
    expect(element.body.paragraphs[0].runs[0]?.style?.hyperlink).toBe('https://example.com/docs');
  });

  it('run 级超链接经手写通道往返保留（M4-1）', async () => {
    const doc = textDoc((text) => {
      text.body.paragraphs[0].runs = [
        { text: 'docs', style: { hyperlink: 'https://example.com/docs' } },
      ];
    });

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    // `a:hlinkClick` 必须是 `a:rPr` 的子元素，并且 r:id 指向真正存在的外部关系
    const xml = await slideXmlOf(exported.value);
    const rId = /<a:rPr[^>]*>[\s\S]*?<a:hlinkClick r:id="(rId\d+)"\/>/.exec(xml)?.[1] ?? '';
    expect(rId).not.toBe('');
    const rels = await slideXmlOf(exported.value, 'ppt/slides/_rels/slide1.xml.rels');
    expect(rels).toContain(`Id="${rId}"`);
    expect(rels).toContain('Target="https://example.com/docs" TargetMode="External"');

    const back = await roundTrip(doc);
    const element = back.slides[0].elements[0] as TextElement;
    expect(element.body.paragraphs[0].runs[0]?.style?.hyperlink).toBe('https://example.com/docs');
  });

  it('手写通道：同页相同 URL 共用一条关系，且与动作/备注 rId 不冲突（M4-1）', async () => {
    const doc = textDoc((text) => {
      text.body.paragraphs[0].runs = [
        { text: 'a', style: { hyperlink: 'https://example.com/same' } },
        { text: 'b', style: { hyperlink: 'https://example.com/same' } },
        { text: 'c', style: { hyperlink: 'https://example.com/other' } },
      ];
    });
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    shape.action = { type: 'url', url: 'https://example.com/click' };
    doc.slides[0].elements = [doc.slides[0].elements[0], shape];
    doc.slides[0].notes = '备注';

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const rels = await slideXmlOf(exported.value, 'ppt/slides/_rels/slide1.xml.rels');
    const ids = [...rels.matchAll(/Id="(rId\d+)"/g)].map((match) => match[1]);
    // 关系 Id 不能重复，否则 PowerPoint 只认最后一条
    expect(new Set(ids).size).toBe(ids.length);
    expect(rels.match(/Target="https:\/\/example\.com\/same"/g)).toHaveLength(1);
    expect(rels).toContain('Target="https://example.com/other" TargetMode="External"');
    expect(rels).toContain('Target="https://example.com/click" TargetMode="External"');

    const back = await roundTrip(doc);
    const text = back.slides[0].elements[0] as TextElement;
    const runs = text.body.paragraphs[0].runs;
    expect(runs[0]?.style?.hyperlink).toBe('https://example.com/same');
    expect(runs[1]?.style?.hyperlink).toBe('https://example.com/same');
    expect(runs[2]?.style?.hyperlink).toBe('https://example.com/other');
  });

  it('占位符 p:ph 经默认通道保留（M4-3：pptxgenjs 骨架 + nvPr 补丁）', async () => {
    const doc = textDoc((text) => {
      text.placeholder = { kind: 'title', index: '1' };
    });

    const defaultExport = await exportPptx(doc);
    expect(defaultExport.ok).toBe(true);
    if (!defaultExport.ok) return;
    const xml = await slideXmlOf(defaultExport.value);
    expect(xml).toContain('<p:ph type="title" idx="1"/>');

    const back = await roundTripDefault(doc);
    const element = back.slides[0].elements[0] as TextElement;
    expect(element.placeholder).toEqual({ kind: 'title', index: '1' });
  });

  it('占位符 p:ph 经手写通道保留（M4-3）', async () => {
    const doc = textDoc((text) => {
      text.placeholder = { kind: 'ctrTitle' };
    });

    const legacyExport = await exportPptxLegacy(doc);
    expect(legacyExport.ok).toBe(true);
    if (!legacyExport.ok) return;
    // 没有 idx 时只写 type
    expect(await slideXmlOf(legacyExport.value)).toContain('<p:ph type="ctrTitle"/>');

    const back = await roundTrip(doc);
    const element = back.slides[0].elements[0] as TextElement;
    expect(element.placeholder).toEqual({ kind: 'ctrTitle' });
  });

  it('母版上的 run 超链接也有关系（rId 不与版式/主题冲突，M4-1）', async () => {
    const doc = createDoc('master-link');
    const master = createMaster();
    const text = createTextElement(doc, 'footer') as TextElement;
    text.body.paragraphs[0].runs = [
      { text: 'site', style: { hyperlink: 'https://example.com/m' } },
    ];
    master.elements = [text];
    doc.masters = [master];

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const rels = await slideXmlOf(exported.value, 'ppt/slideMasters/_rels/slideMaster1.xml.rels');
    const ids = [...rels.matchAll(/Id="(rId\d+)"/g)].map((match) => match[1]);
    expect(rels).toContain('Target="https://example.com/m" TargetMode="External"');
    expect(new Set(ids).size).toBe(ids.length);
    const masterXml = await slideXmlOf(exported.value, 'ppt/slideMasters/slideMaster1.xml');
    expect(masterXml).toMatch(/<a:hlinkClick r:id="rId\d+"\/>/);
  });

  it('元素级超链接与名称经默认通道往返保留', async () => {
    const doc = createDoc('name-default');
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    shape.name = 'Logo 底板';
    shape.hyperlink = 'https://example.com/logo';
    doc.slides[0].elements = [shape];

    const back = await roundTripDefault(doc);
    const element = back.slides[0].elements[0] as ShapeElement;
    expect(element.name).toBe('Logo 底板');
    // M2-6：导入统一还原成 action（url），不再写旧字段 hyperlink
    expect(element.action).toEqual({ type: 'url', url: 'https://example.com/logo' });
  });

  it('名称经手写通道往返保留', async () => {
    const doc = createDoc('name-legacy');
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    shape.name = 'Shape A';
    doc.slides[0].elements = [shape];

    const back = await roundTrip(doc);
    expect((back.slides[0].elements[0] as ShapeElement).name).toBe('Shape A');
  });
});

describe('元素透明度', () => {
  // jsdom cannot decode images, so the import side of picture transparency is covered by the e2e
  // path; here we pin the XML the writer emits.
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

  it('图片透明度写成 a:alphaModFix', async () => {
    const doc = createDoc('opacity-image');
    doc.media['media-1'] = {
      id: 'media-1',
      mime: 'image/png',
      width: 1,
      height: 1,
      bytes: PNG,
    };
    const image: ImageElement = {
      id: 'img-1',
      type: 'image',
      x: 40,
      y: 40,
      width: 320,
      height: 240,
      mediaId: 'media-1',
      opacity: 0.5,
    };
    doc.slides[0].elements = [image];

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(await slideXmlOf(exported.value)).toContain('<a:alphaModFix amt="50000"/>');
  });

  it('形状透明度折进填充与描边的 alpha', async () => {
    const doc = createDoc('opacity-shape');
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    shape.fill = { type: 'solid', color: '#4472C4' };
    shape.stroke = { color: '#2F5597', width: 2 };
    shape.opacity = 0.4;
    doc.slides[0].elements = [shape];

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const xml = await slideXmlOf(exported.value);
    expect(xml).toContain('<a:srgbClr val="4472C4"><a:alpha val="40000"/></a:srgbClr>');
    expect(xml).toContain('<a:srgbClr val="2F5597"><a:alpha val="40000"/></a:srgbClr>');
  });
});

describe('连接线折线', () => {
  it('route=elbow 写成 bentConnector3 并往返保持', async () => {
    const doc = createDoc('elbow');
    const line = createLineElement(doc) as LineElement;
    line.route = 'elbow';
    doc.slides[0].elements = [line];

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(await slideXmlOf(exported.value)).toContain('prst="bentConnector3"');

    const back = await roundTrip(doc);
    expect((back.slides[0].elements[0] as LineElement).route).toBe('elbow');
  });
});

describe('组合缩放', () => {
  it('缩放会递归到嵌套组合与线条端点', () => {
    const line: LineElement = {
      id: 'line-1',
      type: 'line',
      x: 10,
      y: 10,
      width: 30,
      height: 20,
      points: [0, 0, 30, 20],
      stroke: { color: '#000000', width: 1 },
    };
    const inner: GroupElement = {
      id: 'g2',
      type: 'group',
      x: 20,
      y: 20,
      width: 40,
      height: 40,
      children: [line],
    };
    const outer: GroupElement = {
      id: 'g1',
      type: 'group',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      children: [inner],
    };

    const scaled = __internals.scaleSubtree(outer, 2, 3) as GroupElement;
    expect(scaled.width).toBe(200);
    expect(scaled.height).toBe(300);
    const innerScaled = scaled.children[0] as GroupElement;
    expect(innerScaled.width).toBe(80);
    expect(innerScaled.height).toBe(120);
    const lineScaled = innerScaled.children[0] as LineElement;
    expect(lineScaled.x).toBe(20);
    expect(lineScaled.y).toBe(30);
    expect(lineScaled.points).toEqual([0, 0, 60, 60]);
  });
});

describe('形状预设', () => {
  it('白名单之外的 prst 不再降级为矩形', async () => {
    const doc = createDoc('prst');
    doc.slides[0].elements = [
      createShapeElement(doc, { kind: 'rect', prst: 'flowChartOffpageConnector' }),
    ];

    const exported = await exportPptx(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(await slideXmlOf(exported.value)).toContain('prst="flowChartOffpageConnector"');
  });
});

describe('表格表头 / 斑马纹（pptxgen 通道）', () => {
  it('按元素设置写 firstRow / bandRow 并往返保持', async () => {
    const doc = createDoc('table-flags');
    const table = createTableElement(doc, 2, 2) as TableElement;
    table.headerRow = false;
    table.bandRow = true;
    table.rows[0][0] = { ...table.rows[0][0], text: 'A' };
    doc.slides[0].elements = [table];

    const exported = await exportPptx(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const xml = await slideXmlOf(exported.value);
    // 属性缺省即 false：关掉表头时不写 firstRow，避免和 PowerPoint 自己的最小写法不一致
    expect(xml).not.toContain('firstRow="1"');
    expect(xml).toContain('bandRow="1"');

    const back = await roundTripDefault(doc);
    const element = back.slides[0].elements.find((item) => item.type === 'table') as TableElement;
    expect(element.headerRow).toBe(false);
    expect(element.bandRow).toBe(true);
  });
});

describe('单元格多行文本', () => {
  function multiLineDoc(): SlideDoc {
    const doc = createDoc('cell-lines');
    const table = createTableElement(doc, 2, 2) as TableElement;
    table.rows[0][0] = { ...table.rows[0][0], text: '第一行\n第二行' };
    table.rows[0][1] = { ...table.rows[0][1], text: 'B' };
    doc.slides[0].elements = [table];
    return doc;
  }

  it('手写通道按段落写出并能读回', async () => {
    const back = await roundTrip(multiLineDoc());
    const element = back.slides[0].elements.find((item) => item.type === 'table') as TableElement;
    expect(element.rows[0][0].text).toBe('第一行\n第二行');
  });

  it('pptxgen 通道同样保留换行', async () => {
    const back = await roundTripDefault(multiLineDoc());
    const element = back.slides[0].elements.find((item) => item.type === 'table') as TableElement;
    expect(element.rows[0][0].text).toBe('第一行\n第二行');
  });
});

describe('图表标题', () => {
  it('原生图表标题与字号往返保留', async () => {
    const doc = createDoc('chart-title');
    const chart = createChartElement(doc, 'bar') as ChartElement;
    chart.title = '销售趋势';
    chart.options = { ...chart.options, titleFontSize: 14 };
    doc.slides[0].elements = [chart];

    const back = await roundTripDefault(doc);
    const element = back.slides[0].elements[0] as ChartElement;
    expect(element.type).toBe('chart');
    expect(element.title).toBe('销售趋势');
    expect(element.options?.titleFontSize).toBe(14);
  });

  it('图例 / 数据标签 / 网格线开关往返保持', async () => {
    const doc = createDoc('chart-options');
    const chart = createChartElement(doc, 'bar') as ChartElement;
    // Deliberately the inverse of the defaults (true / false / true) so a stale hard-coded value fails
    chart.options = { legend: false, dataLabels: true, gridLines: false };
    doc.slides[0].elements = [chart];

    const back = await roundTripDefault(doc);
    const element = back.slides[0].elements[0] as ChartElement;
    expect(element.options?.legend).toBe(false);
    expect(element.options?.dataLabels).toBe(true);
    expect(element.options?.gridLines).toBe(false);
  });

  it('图例位置 / 分类轴网格线 / 坐标轴字号往返保持', async () => {
    const doc = createDoc('chart-axis-options');
    const chart = createChartElement(doc, 'line') as ChartElement;
    chart.options = {
      legend: true,
      legendPosition: 'b',
      gridLines: true,
      catGridLines: false,
      axisFontSize: 10,
      dataLabelFontSize: 10,
      dataLabels: true,
    };
    doc.slides[0].elements = [chart];

    const back = await roundTripDefault(doc);
    const element = back.slides[0].elements[0] as ChartElement;
    expect(element.options?.legendPosition).toBe('b');
    expect(element.options?.catGridLines).toBe(false);
    expect(element.options?.axisFontSize).toBe(10);
    expect(element.options?.dataLabelFontSize).toBe(10);
  });

  it('系列颜色导入为 options.palette', async () => {
    const doc = createDoc('chart-palette');
    const chart = createChartElement(doc, 'bar') as ChartElement;
    chart.options = {
      legend: true,
      dataLabels: false,
      gridLines: true,
      palette: ['#C00000', '#2E75B6'],
    };
    doc.slides[0].elements = [chart];

    const back = await roundTripDefault(doc);
    const element = back.slides[0].elements[0] as ChartElement;
    expect(element.options?.palette?.slice(0, 2).map((color) => color.toUpperCase())).toEqual([
      '#C00000',
      '#2E75B6',
    ]);
  });

  it('手写通道也写原生图表部件（chartN.xml + 内嵌工作簿 + 关系）', async () => {
    const doc = createDoc('legacy-chart');
    const chart = createChartElement(doc, 'bar') as ChartElement;
    chart.title = 'Overview';
    doc.slides[0].elements = [chart];

    const exported = await exportPptxLegacy(doc, { chartFallbacks: [] });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const zip = await JSZip.loadAsync(exported.value);
    expect(zip.file('ppt/charts/chart1.xml')).toBeTruthy();
    expect(zip.file('ppt/charts/_rels/chart1.xml.rels')).toBeTruthy();
    expect(zip.file('ppt/embeddings/Microsoft_Excel_Worksheet1.xlsx')).toBeTruthy();

    const slide = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    const rels = (await zip.file('ppt/slides/_rels/slide1.xml.rels')?.async('string')) ?? '';
    const chartRId = /<c:chart[^>]*r:id="([^"]+)"/.exec(slide)?.[1];
    expect(chartRId).toBeTruthy();
    // 幻灯片必须真的用一条 chart 关系指向图表部件（否则 PowerPoint 里只是一个空框）
    expect(rels).toContain(
      `Id="${chartRId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"`,
    );

    const types = (await zip.file('[Content_Types].xml')?.async('string')) ?? '';
    expect(types).toContain('PartName="/ppt/charts/chart1.xml"');
    expect(types).toContain('Extension="xlsx"');

    // 图表部件必须能被自己的导入器读回成 chart（缓存数据完整）
    const back = await roundTrip(doc);
    const element = back.slides[0].elements[0] as ChartElement;
    expect(element.type).toBe('chart');
    expect(element.title).toBe('Overview');
  });

  it('多张图表各自拿到独立的 chart 部件与关系', async () => {
    const doc = createDoc('two-charts');
    doc.slides[0].elements = [
      createChartElement(doc, 'bar') as ChartElement,
      createChartElement(doc, 'line') as ChartElement,
    ];

    const exported = await exportPptxLegacy(doc, { chartFallbacks: [] });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const zip = await JSZip.loadAsync(exported.value);
    expect(zip.file('ppt/charts/chart1.xml')).toBeTruthy();
    expect(zip.file('ppt/charts/chart2.xml')).toBeTruthy();
    expect(zip.file('ppt/embeddings/Microsoft_Excel_Worksheet2.xlsx')).toBeTruthy();

    const slide = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    const rels = (await zip.file('ppt/slides/_rels/slide1.xml.rels')?.async('string')) ?? '';
    const rIds = [...slide.matchAll(/<c:chart[^>]*r:id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(rIds).size).toBe(2);
    expect(rels).toContain('Target="../charts/chart1.xml"');
    expect(rels).toContain('Target="../charts/chart2.xml"');
  });
});

describe('隐藏对象', () => {
  it('cNvPr@hidden="1" 导入为 visible=false', async () => {
    const doc = createDoc('hidden');
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    shape.name = 'Hidden Shape';
    doc.slides[0].elements = [shape];

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    // Our writer never emits hidden objects (export policy), so flip the flag by hand
    const patched = await patchSlideXml(exported.value, (xml) =>
      xml.replace('name="Hidden Shape"', 'name="Hidden Shape" hidden="1"'),
    );

    const back = await importBytes(patched);
    expect(back.slides[0].elements[0]?.visible).toBe(false);
  });
});

describe('图片边框与圆角', () => {
  it('写出 roundRect + 描边', async () => {
    const doc = createDoc('image-frame');
    doc.media['media-1'] = {
      id: 'media-1',
      mime: 'image/png',
      width: 1,
      height: 1,
      bytes: PNG_BYTES,
    };
    const image: ImageElement = {
      id: 'img-1',
      type: 'image',
      x: 40,
      y: 40,
      width: 320,
      height: 240,
      mediaId: 'media-1',
      cornerRadius: 24,
      stroke: { color: '#FF0000', width: 3 },
    };
    doc.slides[0].elements = [image];

    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const xml = await slideXmlOf(exported.value);
    expect(xml).toContain('<a:prstGeom prst="roundRect">');
    // 24 / min(320, 240) = 0.1
    expect(xml).toContain('fmla="val 10000"');
    expect(xml).toContain('<a:srgbClr val="FF0000">');
  });
});

describe('run 字体与下划线', () => {
  it('字体写满 latin / ea / cs 三个槽位并能读回', async () => {
    const doc = textDoc((text) => {
      text.body.paragraphs[0].runs = [{ text: '中文', style: { font: '微软雅黑' } }];
    });
    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(await slideXmlOf(exported.value)).toContain(
      '<a:latin typeface="微软雅黑"/><a:ea typeface="微软雅黑"/><a:cs typeface="微软雅黑"/>',
    );

    const back = await roundTrip(doc);
    const element = back.slides[0].elements[0] as TextElement;
    expect(element.body.paragraphs[0].runs[0]?.style?.font).toBe('微软雅黑');
  });

  it('a:u 的非 sng 款式也识别为下划线', async () => {
    const doc = textDoc((text) => {
      text.body.paragraphs[0].runs = [{ text: 'u', style: { underline: true } }];
    });
    const exported = await exportPptxLegacy(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const patched = await patchSlideXml(exported.value, (xml) => xml.replace('u="sng"', 'u="dbl"'));

    const back = await importBytes(patched);
    const element = back.slides[0].elements[0] as TextElement;
    expect(element.body.paragraphs[0].runs[0]?.style?.underline).toBe(true);
  });
});

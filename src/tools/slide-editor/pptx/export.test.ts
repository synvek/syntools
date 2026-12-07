import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  createDoc,
  createImageElement,
  createLineElement,
  createShapeElement,
  createSlide,
  createTableElement,
  createTextElement,
} from '../model/factory';
import type {
  ImageElement,
  LineElement,
  ShapeElement,
  SlideDoc,
  SlideElement,
  TextElement,
} from '../model/types';
import { importPptxFile } from './import';
// This file asserts the output structure of the **hand-written DrawingML channel**, so it uses legacy explicitly.
// See exportPptxgen.test.ts for the pptxgen channel assertions.
import { exportPptx, exportPptxLegacy } from './export';
import { elementXml, slideXml } from './write';

/** 1×1 透明 PNG：导入链路会真正解码它，乱写的字节会让 `ensureMedia` 一直等 */
const PNG_1PX = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  ),
  (char) => char.charCodeAt(0),
);

function sampleDoc(): SlideDoc {
  const doc = createDoc('demo');
  const text = createTextElement(doc, 'Hello 幻灯片') as TextElement;
  text.x = 80;
  text.y = 60;
  text.width = 400;
  text.height = 80;
  const shape = createShapeElement(doc, { kind: 'rect', prst: 'roundRect', radius: 0.167 });
  const table = createTableElement(doc, 2, 2);
  doc.slides[0].elements = [text, shape, table];
  doc.slides[0].background = '#F2F2F2';
  return doc;
}

async function exported(): Promise<{ bytes: Uint8Array; zip: JSZip }> {
  const result = await exportPptxLegacy(sampleDoc());
  expect(result.ok).toBe(true);
  const bytes = (result as { ok: true; value: Uint8Array }).value;
  return { bytes, zip: await JSZip.loadAsync(bytes) };
}

describe('pptx 导出包结构', () => {
  it('产出最小可用 OPC 集合', async () => {
    const { zip } = await exported();
    expect(zip.file('[Content_Types].xml')).not.toBeNull();
    expect(zip.file('_rels/.rels')).not.toBeNull();
    expect(zip.file('ppt/presentation.xml')).not.toBeNull();
    expect(zip.file('ppt/_rels/presentation.xml.rels')).not.toBeNull();
    expect(zip.file('ppt/theme/theme1.xml')).not.toBeNull();
    expect(zip.file('ppt/slideMasters/slideMaster1.xml')).not.toBeNull();
    expect(zip.file('ppt/slideLayouts/slideLayout1.xml')).not.toBeNull();
    expect(zip.file('ppt/slides/slide1.xml')).not.toBeNull();
    expect(zip.file('ppt/slides/_rels/slide1.xml.rels')).not.toBeNull();
  });

  it('Content_Types 覆盖每一页 / master / layout / theme', async () => {
    const { zip } = await exported();
    const xml = (await zip.file('[Content_Types].xml')?.async('string')) ?? '';
    expect(xml).toContain('/ppt/slides/slide1.xml');
    expect(xml).toContain('/ppt/slideMasters/slideMaster1.xml');
    expect(xml).toContain('/ppt/slideLayouts/slideLayout1.xml');
    expect(xml).toContain('/ppt/theme/theme1.xml');
  });

  it('slideMaster 不得包含非法的 clrMapOvr（否则 PowerPoint 提示修复）', async () => {
    const { zip } = await exported();
    const master = (await zip.file('ppt/slideMasters/slideMaster1.xml')?.async('string')) ?? '';
    expect(master).not.toContain('clrMapOvr');
  });

  it('M5-3: slideMaster 的 p:clrMap 在 p:cSld 之后（写进 cSld 必然触发修复）', async () => {
    const { zip } = await exported();
    const master = (await zip.file('ppt/slideMasters/slideMaster1.xml')?.async('string')) ?? '';
    const cSldEnd = master.indexOf('</p:cSld>');
    const clrMap = master.indexOf('<p:clrMap ');
    expect(cSldEnd).toBeGreaterThan(0);
    expect(clrMap).toBeGreaterThan(cSldEnd);
    expect(master.indexOf('<p:sldLayoutIdLst>')).toBeGreaterThan(clrMap);
  });

  it('M5-3: 多套母版时 p:sldLayoutId/@id 全篇唯一，且每套母版只认领自己的版式', async () => {
    const doc = createDoc('multi-master');
    const second = doc.masters[0];
    const secondLayout = { ...doc.layouts[0], id: 'layout-second', masterId: second.id };
    second.id = 'master-second';
    secondLayout.masterId = second.id;
    doc.masters.push(second);
    doc.layouts.push(secondLayout);

    const result = await exportPptxLegacy(doc);
    expect(result.ok).toBe(true);
    const bytes = (result as { ok: true; value: Uint8Array }).value;
    const zip = await JSZip.loadAsync(bytes);

    const ids: string[] = [];
    for (const part of ['ppt/slideMasters/slideMaster1.xml', 'ppt/slideMasters/slideMaster2.xml']) {
      const xml = (await zip.file(part)?.async('string')) ?? '';
      ids.push(
        ...(xml.match(/<p:sldLayoutId id="(\d+)"/g) ?? []).map((tag) => /"(\d+)"/.exec(tag)![1]),
      );
    }
    expect(ids.length).toBe(2);
    expect(new Set(ids).size).toBe(ids.length);

    // 每套母版只列自己的版式：master1 → layout1，master2 → layout2
    const rels1 =
      (await zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels')?.async('string')) ?? '';
    const rels2 =
      (await zip.file('ppt/slideMasters/_rels/slideMaster2.xml.rels')?.async('string')) ?? '';
    expect(rels1).toContain('slideLayout1.xml');
    expect(rels1).not.toContain('slideLayout2.xml');
    expect(rels2).toContain('slideLayout2.xml');
    expect(rels2).not.toContain('slideLayout1.xml');
  });

  it('spTree 的 nvGrpSpPr 必须包含必需的 cNvPr（否则提示修复）', async () => {
    const { zip } = await exported();
    for (const part of [
      'ppt/slides/slide1.xml',
      'ppt/slideMasters/slideMaster1.xml',
      'ppt/slideLayouts/slideLayout1.xml',
    ]) {
      const xml = (await zip.file(part)?.async('string')) ?? '';
      expect(xml).toMatch(/<p:nvGrpSpPr><p:cNvPr id="1"[^>]*>/);
    }
  });

  it('不得出现 DrawingML 中不存在的 omitArrowheads（否则提示修复）', async () => {
    const { zip } = await exported();
    const files = Object.keys(zip.files).filter((f) => f.endsWith('.xml'));
    for (const f of files) {
      const xml = (await zip.file(f)?.async('string')) ?? '';
      expect(xml).not.toContain('omitArrowheads');
    }
  });

  it('connector（线条）的 nvCxnSpPr 必须包含 cNvPr', async () => {
    const doc = createDoc('line');
    doc.slides[0].elements = [createLineElement(doc)];
    const result = await exportPptxLegacy(doc);
    expect(result.ok).toBe(true);
    const bytes = (result as { ok: true; value: Uint8Array }).value;
    const zip = await JSZip.loadAsync(bytes);
    const xml = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    expect(xml).toMatch(/<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="\d+"[^>]*>/);
  });

  it('presentation rels 与 sldIdLst 的 rId 一一对应', async () => {
    const { zip } = await exported();
    const rels = (await zip.file('ppt/_rels/presentation.xml.rels')?.async('string')) ?? '';
    const presentation = (await zip.file('ppt/presentation.xml')?.async('string')) ?? '';
    expect(rels).toContain('Target="slides/slide1.xml"');
    expect(rels).toContain('Id="rId2"');
    expect(presentation).toContain('r:id="rId2"');
  });

  /**
   * 锁节点曾经把附加属性直接粘在标签名后面：`<a:picLocksnoChangeAspect="1"/>`。那不是合法的 XML，
   * PowerPoint 打开时只能"修复"，并且会丢掉整个 slide 部件（表现为某一页不见）。
   */
  it('锁节点与标签名之间有空格，且整包每个 xml/rels 都能被严格解析', async () => {
    const doc = createDoc('locks');
    const asset = { id: 'media-locks', mime: 'image/png', width: 1, height: 1, bytes: PNG_1PX };
    doc.media[asset.id] = asset;
    const picture = createImageElement(doc, asset) as SlideElement;
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' });
    const table = createTableElement(doc, 1, 1);
    const line = createLineElement(doc) as LineElement;
    line.startCxn = { shapeId: shape.id, site: 2 };
    line.endCxn = { shapeId: shape.id, site: 6 };
    line.locked = true;
    doc.slides[0].elements = [picture, shape, table, line];

    const result = await exportPptxLegacy(doc);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const zip = await JSZip.loadAsync(result.value);
    const slide = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';

    expect(slide).toContain('<a:picLocks noChangeAspect="1"/>');
    expect(slide).toContain('<a:graphicFrameLocks noGrp="1"/>');
    expect(slide).not.toContain('Locksno');
    // CT_NonVisualConnectorProperties: cxnSpLocks → stCxn → endCxn
    const connector = /<p:cNvCxnSpPr>[\s\S]*?<\/p:cNvCxnSpPr>/.exec(slide)?.[0] ?? '';
    expect(connector.indexOf('<a:cxnSpLocks')).toBeLessThan(connector.indexOf('<a:stCxn'));

    const parser = new DOMParser();
    const broken: string[] = [];
    for (const name of Object.keys(zip.files)) {
      if (!/\.(xml|rels)$/.test(name)) continue;
      const text = (await zip.file(name)?.async('string')) ?? '';
      if (
        parser.parseFromString(text, 'application/xml').getElementsByTagName('parsererror').length
      ) {
        broken.push(name);
      }
    }
    expect(broken).toEqual([]);
  });
});

describe('自定义几何（a:custGeom）', () => {
  function customDoc(): SlideDoc {
    const doc = createDoc('custom');
    const shape = createShapeElement(doc, { kind: 'path', prst: 'rect' }) as ShapeElement;
    shape.geom.custGeom = [
      { c: 'M', x: 0, y: 0 },
      { c: 'L', x: 1, y: 0 },
      { c: 'L', x: 0.5, y: 1 },
      { c: 'Z' },
    ];
    doc.slides[0].elements = [shape];
    return doc;
  }

  it('自动走 legacy 通道并写出 a:custGeom（pptxgenjs 无路径能力）', async () => {
    const result = await exportPptx(customDoc());
    expect(result.ok).toBe(true);
    const zip = await JSZip.loadAsync((result as { ok: true; value: Uint8Array }).value);
    const xml = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    expect(xml).toContain('<a:custGeom>');
    expect(xml).toContain('<a:moveTo>');
    expect(xml).toContain('<a:lnTo>');
    expect(xml).not.toContain('<a:prstGeom prst="rect"');
  });

  it('普通预设形状仍然写 prstGeom', async () => {
    const doc = createDoc('preset');
    doc.slides[0].elements = [createShapeElement(doc, { kind: 'rect', prst: 'roundRect' })];
    const result = await exportPptxLegacy(doc);
    const zip = await JSZip.loadAsync((result as { ok: true; value: Uint8Array }).value);
    const xml = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    expect(xml).toContain('<a:prstGeom prst="roundRect">');
    expect(xml).not.toContain('<a:custGeom>');
  });
});

describe('DrawingML 元素顺序（PowerPoint 不允许乱序）', () => {
  it('p:sp 内 nvSpPr → spPr → txBody 顺序正确', () => {
    const doc = createDoc('seq');
    const text = createTextElement(doc, 'order') as TextElement;
    const xml = slideXml([text], new Map());
    const nv = xml.indexOf('<p:nvSpPr>');
    const spPr = xml.indexOf('<p:spPr>');
    const txBody = xml.indexOf('<p:txBody>');
    expect(nv).toBeGreaterThan(-1);
    expect(spPr).toBeGreaterThan(nv);
    expect(txBody).toBeGreaterThan(spPr);
  });

  it('p:spPr 内先几何后填充再描边', () => {
    const doc = createDoc('seq2');
    const shape = createShapeElement(doc, { kind: 'rect', prst: 'rect' });
    const xml = elementXml(shape as SlideElement, new Map());
    expect(xml.indexOf('prstGeom')).toBeLessThan(xml.indexOf('solidFill'));
    expect(xml.indexOf('solidFill')).toBeLessThan(xml.indexOf('<a:ln '));
  });

  it('表格 txBody 早于 tcPr', () => {
    const doc = createDoc('tbl');
    const table = createTableElement(doc, 1, 1);
    const xml = elementXml(table, new Map());
    expect(xml.indexOf('<a:tc>')).toBeGreaterThan(-1);
    expect(xml.indexOf('txBody')).toBeLessThan(xml.indexOf('tcPr'));
  });

  it('M2-3: 逐边边框按 lnL→lnR→lnT→lnB 输出，关掉的边写 noFill', () => {
    const doc = createDoc('tbl-border');
    const table = createTableElement(doc, 1, 1);
    table.rows[0][0].borders = { left: null, right: '#FF0000' };
    const xml = elementXml(table, new Map());

    expect(xml).toContain('<a:lnL><a:noFill/></a:lnL>');
    expect(xml).toContain('<a:srgbClr val="FF0000"/>');
    expect(xml.indexOf('<a:lnL')).toBeLessThan(xml.indexOf('<a:lnR'));
    expect(xml.indexOf('<a:lnR')).toBeLessThan(xml.indexOf('<a:lnT'));
    expect(xml.indexOf('<a:lnT')).toBeLessThan(xml.indexOf('<a:lnB'));
  });

  it('M2-3: 样式底色烘焙成显式 fill，导入后每格都有填充', async () => {
    const doc = createDoc('tbl-style');
    const table = createTableElement(doc, 2, 2);
    doc.slides[0].elements = [table];
    const result = await exportPptxLegacy(doc);
    expect(result.ok).toBe(true);
    const bytes = (result as { ok: true; value: Uint8Array }).value;
    const file = new File([bytes], 'table.pptx');
    const back = await importPptxFile(file);
    expect(back.ok).toBe(true);
    const backDoc = (back as { ok: true; value: { doc: SlideDoc } }).value.doc;
    const backTable = backDoc.slides[0].elements.find((element) => element.type === 'table');
    expect(backTable?.type).toBe('table');
    if (backTable?.type === 'table') {
      expect(backTable.rows[0][0].fill).toBeTruthy();
      expect(backTable.rows[1][1].fill).toBeTruthy();
    }
  });

  it('M2-2: 图片亮度/对比度写 a:lum', async () => {
    const doc = createDoc('img-adjust');
    const asset = {
      id: 'media-1',
      mime: 'image/png',
      width: 1,
      height: 1,
      bytes: PNG_1PX,
    };
    doc.media[asset.id] = asset;
    const image = createImageElement(doc, asset) as SlideElement;
    if (image.type === 'image') image.adjust = { brightness: 25, contrast: -10 };
    doc.slides[0].elements = [image];

    const result = await exportPptxLegacy(doc);
    expect(result.ok).toBe(true);
    const bytes = (result as { ok: true; value: Uint8Array }).value;
    const zip = await JSZip.loadAsync(bytes);
    const slide = await zip.file('ppt/slides/slide1.xml')!.async('string');
    expect(slide).toContain('<a:lum bright="25%" contrast="-10%"/>');
    // a:lum 必须排在 alphaModFix 之后（CT_Blip 子元素是有序的）
    expect(slide.indexOf('<a:blip ')).toBeLessThan(slide.indexOf('<a:lum '));
  });

  it('M2-2: 裁剪为形状写成 p:sp + prstGeom + blipFill，不再是 p:pic', () => {
    const doc = createDoc('img-clip');
    const asset = {
      id: 'media-clip',
      mime: 'image/png',
      width: 1,
      height: 1,
      bytes: PNG_1PX,
    };
    doc.media[asset.id] = asset;
    const image = createImageElement(doc, asset) as SlideElement;
    if (image.type === 'image') image.clipShape = 'ellipse';

    const xml = elementXml(image, new Map([['media-clip', 'rId2']]));
    expect(xml.startsWith('<p:sp>')).toBe(true);
    expect(xml).not.toContain('<p:pic>');
    expect(xml).toContain('<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>');
    expect(xml).toContain('<a:blipFill rotWithShape="1">');
    // spPr 子元素顺序：xfrm → prstGeom → blipFill
    expect(xml.indexOf('<a:xfrm>')).toBeLessThan(xml.indexOf('<a:prstGeom '));
    expect(xml.indexOf('<a:prstGeom ')).toBeLessThan(xml.indexOf('<a:blipFill '));
  });

  it('M2-2: 0/0 的光照调整不写空 a:lum', () => {
    const doc = createDoc('img-no-adjust');
    const asset = {
      id: 'media-2',
      mime: 'image/png',
      width: 1,
      height: 1,
      bytes: PNG_1PX,
    };
    doc.media[asset.id] = asset;
    const image = createImageElement(doc, asset) as SlideElement;
    if (image.type === 'image') image.adjust = { brightness: 0, contrast: 0 };
    const xml = elementXml(image, new Map());
    expect(xml).not.toContain('a:lum');
  });

  it('M2-3: 关掉的边往返后仍是"不画"', async () => {
    const doc = createDoc('tbl-border-round');
    const table = createTableElement(doc, 1, 1);
    table.rows[0][0].borders = { left: null };
    table.rows[0][0].text = '格';
    doc.slides[0].elements = [table];
    const result = await exportPptxLegacy(doc);
    expect(result.ok).toBe(true);
    const bytes = (result as { ok: true; value: Uint8Array }).value;
    const back = await importPptxFile(new File([bytes], 'border.pptx'));
    expect(back.ok).toBe(true);
    const backDoc = (back as { ok: true; value: { doc: SlideDoc } }).value.doc;
    const backTable = backDoc.slides[0].elements.find((element) => element.type === 'table');
    if (backTable?.type === 'table') {
      expect(backTable.rows[0][0].borders?.left).toBeNull();
    }
  });
});

describe('往返一致性', () => {
  it('导出的 pptx 能被重新导入且元素数量一致', async () => {
    const { bytes } = await exported();
    const file = new File([bytes], 'roundtrip.pptx', {
      type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    });
    const result = await importPptxFile(file);
    expect(result.ok).toBe(true);
    const value = (result as { ok: true; value: { doc: SlideDoc } }).value;
    expect(value.doc.slides).toHaveLength(1);
    expect(value.doc.slides[0].elements.length).toBeGreaterThanOrEqual(2);
    expect(value.doc.width).toBeGreaterThan(0);
  });

  it('保留文本内容', async () => {
    const { bytes } = await exported();
    const file = new File([bytes], 'text.pptx');
    const result = await importPptxFile(file);
    expect(result.ok).toBe(true);
    const doc = (result as { ok: true; value: { doc: SlideDoc } }).value.doc;
    const allText = doc.slides[0].elements
      .map((element) =>
        element.type === 'text'
          ? element.body.paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n')
          : '',
      )
      .join('');
    expect(allText).toContain('Hello 幻灯片');
  });
});

describe('母版 / 版式 / 备注保真', () => {
  it('母版元素被写回 spTree，而不是只写空母版', async () => {
    const doc = sampleDoc();
    doc.masters[0].elements = [createTextElement(doc, '母版页脚')];
    const result = await exportPptxLegacy(doc);
    const zip = await JSZip.loadAsync((result as { ok: true; value: Uint8Array }).value);
    const master = (await zip.file('ppt/slideMasters/slideMaster1.xml')?.async('string')) ?? '';
    expect(master).toContain('母版页脚');
  });

  it('版式内容被写回，且 rels 指向正确的母版', async () => {
    const doc = sampleDoc();
    doc.layouts[0].name = 'Title and Content';
    doc.layouts[0].elements = [createTextElement(doc, '版式占位')];
    const result = await exportPptxLegacy(doc);
    const zip = await JSZip.loadAsync((result as { ok: true; value: Uint8Array }).value);
    const layout = (await zip.file('ppt/slideLayouts/slideLayout1.xml')?.async('string')) ?? '';
    expect(layout).toContain('版式占位');
    expect(layout).toContain('Title and Content');
    const rels =
      (await zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels')?.async('string')) ?? '';
    expect(rels).toContain('../slideMasters/slideMaster1.xml');
  });

  it('含备注的页会写出 notesSlide 部件与关系，并能往返导入', async () => {
    const doc = sampleDoc();
    doc.slides[0].notes = '开场先讲背景\n再讲结论';
    const result = await exportPptxLegacy(doc);
    const bytes = (result as { ok: true; value: Uint8Array }).value;
    const zip = await JSZip.loadAsync(bytes);

    const notes = (await zip.file('ppt/notesSlides/notesSlide1.xml')?.async('string')) ?? '';
    expect(notes).toContain('开场先讲背景');
    expect(notes).toContain('type="body" idx="1"');
    const rels =
      (await zip.file('ppt/notesSlides/_rels/notesSlide1.xml.rels')?.async('string')) ?? '';
    expect(rels).toContain('../slides/slide1.xml');
    const slideRels = (await zip.file('ppt/slides/_rels/slide1.xml.rels')?.async('string')) ?? '';
    expect(slideRels).toContain('notesSlide');
    const contentTypes = (await zip.file('[Content_Types].xml')?.async('string')) ?? '';
    expect(contentTypes).toContain('/ppt/notesSlides/notesSlide1.xml');

    const imported = await importPptxFile(new File([bytes], 'notes.pptx'));
    expect(imported.ok).toBe(true);
    const back = (imported as { ok: true; value: { doc: SlideDoc } }).value.doc;
    expect(back.slides[0].notes).toBe('开场先讲背景\n再讲结论');
  });

  it('无备注的页不产生 notesSlide 部件', async () => {
    const { zip } = await exported();
    expect(zip.file('ppt/notesSlides/notesSlide1.xml')).toBeNull();
  });

  it('多版式导出时每页 rels 指向自己的版式', async () => {
    const doc = sampleDoc();
    doc.layouts.push({
      id: 'layout-secondary',
      masterId: doc.masters[0].id,
      name: 'Section Header',
      elements: [],
    });
    doc.slides.push({
      id: 'slide-2',
      layoutId: 'layout-secondary',
      elements: [createTextElement(doc, '第二页')],
    });
    const result = await exportPptxLegacy(doc);
    const zip = await JSZip.loadAsync((result as { ok: true; value: Uint8Array }).value);
    expect(zip.file('ppt/slideLayouts/slideLayout2.xml')).not.toBeNull();
    const rels = (await zip.file('ppt/slides/_rels/slide2.xml.rels')?.async('string')) ?? '';
    expect(rels).toContain('../slideLayouts/slideLayout2.xml');
    const contentTypes = (await zip.file('[Content_Types].xml')?.async('string')) ?? '';
    expect(contentTypes).toContain('/ppt/slideLayouts/slideLayout2.xml');
  });
});

describe('合并单元格', () => {
  it('被覆盖的格子写成 hMerge/vMerge，且跨列格写 gridSpan', async () => {
    const doc = sampleDoc();
    const table = doc.slides[0].elements.find((element) => element.type === 'table');
    if (table?.type === 'table') {
      table.rows[0][0].colSpan = 2;
      table.rows[0][1] = { ...table.rows[0][1], covered: true, text: '' };
    }
    const result = await exportPptxLegacy(doc);
    const zip = await JSZip.loadAsync((result as { ok: true; value: Uint8Array }).value);
    const slide = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    // gridSpan must be an attribute of a:tc (PowerPoint ignores it on a:tcPr)
    expect(slide).toContain('<a:tc gridSpan="2">');
    expect(slide).toContain('hMerge="1"');
    // A horizontal merge must not be written as a vertical cover
    expect(slide).not.toContain('vMerge="1"');
  });

  it('合并单元格往返后 colSpan / covered 保持', async () => {
    const doc = sampleDoc();
    const table = doc.slides[0].elements.find((element) => element.type === 'table');
    if (table?.type === 'table') {
      table.rows[0][0].colSpan = 2;
      table.rows[0][1] = { ...table.rows[0][1], covered: true, text: '' };
    }
    const result = await exportPptxLegacy(doc);
    const bytes = (result as { ok: true; value: Uint8Array }).value;
    const imported = await importPptxFile(new File([bytes], 'merge.pptx'));
    expect(imported.ok).toBe(true);
    const back = (imported as { ok: true; value: { doc: SlideDoc } }).value.doc;
    const backTable = back.slides[0].elements.find((element) => element.type === 'table');
    expect(backTable?.type).toBe('table');
    if (backTable?.type === 'table') {
      expect(backTable.rows[0][0].colSpan).toBe(2);
      expect(backTable.rows[0][1].covered).toBe(true);
    }
  });
});

describe('表格样式写回', () => {
  it('表头 / 斑马纹按元素设置写入，而非硬编码', async () => {
    const doc = sampleDoc();
    const table = doc.slides[0].elements.find((element) => element.type === 'table');
    if (table?.type === 'table') {
      table.headerRow = false;
      table.bandRow = true;
    }
    const result = await exportPptxLegacy(doc);
    const zip = await JSZip.loadAsync((result as { ok: true; value: Uint8Array }).value);
    const slide = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    expect(slide).not.toContain('firstRow="1"');
    expect(slide).toContain('bandRow="1"');
  });
});

describe('节（p14:sectionLst）', () => {
  /** Three slides, two sections: the second starts on slide 2 */
  function sectionedDoc(): SlideDoc {
    const doc = createDoc('sections');
    doc.slides.push(createSlide(), createSlide());
    doc.sections = [
      { id: 'sec-a', name: '引言', startSlideId: doc.slides[0].id },
      { id: 'sec-b', name: '正文 & 结论', startSlideId: doc.slides[1].id },
    ];
    return doc;
  }

  it('把节写进 presentation.xml 的 extLst，p14 命名空间就近声明（与 PowerPoint 存盘一致）', async () => {
    const result = await exportPptxLegacy(sectionedDoc());
    expect(result.ok).toBe(true);
    const zip = await JSZip.loadAsync((result as { ok: true; value: Uint8Array }).value);
    const xml = (await zip.file('ppt/presentation.xml')?.async('string')) ?? '';

    expect(xml).toContain(
      '<p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">',
    );
    expect(xml).toContain('name="引言"');
    expect(xml).toContain('name="正文 &amp; 结论"');
    // Each section references the p:sldId of its first slide (256 / 257)
    expect(xml).toContain('<p14:sldId id="256"/>');
    expect(xml).toContain('<p14:sldId id="257"/>');
    // p:extLst is the last child of p:presentation, so it must come after p:notesSz
    expect(xml.indexOf('<p14:sectionLst')).toBeGreaterThan(xml.indexOf('<p:notesSz'));
  });

  it('一节列出它包含的全部页（只写首页会让 PowerPoint 补回去）', async () => {
    const doc = sectionedDoc();
    doc.slides.push(createSlide());
    doc.sections = [
      { id: 'sec-a', name: 'A', startSlideId: doc.slides[0].id },
      { id: 'sec-b', name: 'B', startSlideId: doc.slides[2].id },
    ];
    const result = await exportPptxLegacy(doc);
    expect(result.ok).toBe(true);
    const zip = await JSZip.loadAsync((result as { ok: true; value: Uint8Array }).value);
    const xml = (await zip.file('ppt/presentation.xml')?.async('string')) ?? '';
    // A 覆盖 256/257，B 覆盖 258
    const first = xml.slice(xml.indexOf('name="A"'), xml.indexOf('name="B"'));
    expect(first).toContain('<p14:sldId id="256"/>');
    expect(first).toContain('<p14:sldId id="257"/>');
    expect(xml.slice(xml.indexOf('name="B"'))).toContain('<p14:sldId id="258"/>');
  });

  it('有节时默认通道也走手写实现（pptxgenjs 不写扩展列表）', async () => {
    const result = await exportPptx(sectionedDoc());
    expect(result.ok).toBe(true);
    const zip = await JSZip.loadAsync((result as { ok: true; value: Uint8Array }).value);
    const xml = (await zip.file('ppt/presentation.xml')?.async('string')) ?? '';
    expect(xml).toContain('<p14:sectionLst');
  });

  it('无节的文档不带分节扩展，但仍保留 PowerPoint 恒写的参考线扩展', async () => {
    const { zip } = await exported();
    const xml = (await zip.file('ppt/presentation.xml')?.async('string')) ?? '';
    expect(xml).not.toContain('sectionLst');
    expect(xml).toContain('p15:sldGuideLst');
  });
});

// 这些写法不合 schema 时 PowerPoint 不报错，而是"修复"：打开后标题带 Repaired、内容被悄悄丢掉。
// M5-3 用 5 个真实样本逐个开 PowerPoint 才暴露出来，所以在这里钉死。
describe('M5-3: PowerPoint 修复触发点', () => {
  it('p:pic 的直接子元素是 p:blipFill（写成 a:blipFill 会让图片整张消失）', async () => {
    const doc = createDoc('pic');
    doc.media.png = {
      id: 'png',
      mime: 'image/png',
      width: 1,
      height: 1,
      bytes: PNG_1PX,
    };
    const image = createImageElement(doc, doc.media.png);
    doc.slides[0].elements = [image];

    const result = await exportPptxLegacy(doc);
    expect(result.ok).toBe(true);
    const zip = await JSZip.loadAsync((result as { ok: true; value: Uint8Array }).value);
    const xml = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    expect(xml).toContain('<p:blipFill');
    expect(xml).not.toContain('<a:blipFill');
  });

  it('形状的图片填充仍写 a:blipFill（clipShape 走 p:sp 分支）', async () => {
    const doc = createDoc('clip');
    doc.media.png = {
      id: 'png',
      mime: 'image/png',
      width: 1,
      height: 1,
      bytes: PNG_1PX,
    };
    const image = createImageElement(doc, doc.media.png) as ImageElement;
    image.clipShape = 'ellipse';
    doc.slides[0].elements = [image];

    const result = await exportPptxLegacy(doc);
    expect(result.ok).toBe(true);
    const zip = await JSZip.loadAsync((result as { ok: true; value: Uint8Array }).value);
    const xml = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    expect(xml).toContain('<a:blipFill');
    expect(xml).not.toContain('<p:blipFill');
  });

  it('删除线写 sngStrike（"sng" 不是 ST_TextStrikeType 的合法值）', async () => {
    const doc = createDoc('strike');
    const text = createTextElement(doc, 'x') as TextElement;
    text.body.paragraphs[0].runs = [{ text: 'x', style: { strike: true } }];
    doc.slides[0].elements = [text];

    const result = await exportPptxLegacy(doc);
    expect(result.ok).toBe(true);
    const zip = await JSZip.loadAsync((result as { ok: true; value: Uint8Array }).value);
    const xml = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    expect(xml).toContain('strike="sngStrike"');
    expect(xml).not.toContain('strike="sng"');
  });

  it('同页既有媒体又有备注时 rId 不重复（重复关系 Id 会让整包被判损坏）', async () => {
    const doc = createDoc('rid');
    doc.media.png = { id: 'png', mime: 'image/png', width: 1, height: 1, bytes: PNG_1PX };
    doc.media.png2 = { id: 'png2', mime: 'image/png', width: 1, height: 1, bytes: PNG_1PX };
    // 第一张图只放在第 1 页之外的地方：第 2 页引用的是"后面的"媒体，编号若不紧凑就会撞号
    const first = createImageElement(doc, doc.media.png);
    const second = createImageElement(doc, doc.media.png2);
    doc.slides.push(createSlide());
    doc.slides[0].elements = [second];
    doc.slides[1].elements = [first];
    doc.slides[0].notes = 'speaker notes';

    const result = await exportPptxLegacy(doc);
    expect(result.ok).toBe(true);
    const zip = await JSZip.loadAsync((result as { ok: true; value: Uint8Array }).value);
    for (const part of ['ppt/slides/_rels/slide1.xml.rels', 'ppt/slides/_rels/slide2.xml.rels']) {
      const rels = (await zip.file(part)?.async('string')) ?? '';
      const ids = [...rels.matchAll(/Id="([^"]+)"/g)].map((match) => match[1]);
      expect(new Set(ids).size, part).toBe(ids.length);
    }
  });
});

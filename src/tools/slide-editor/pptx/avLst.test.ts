import { describe, expect, it } from 'vitest';
import { parseShapeGeometry } from '../../../core/drawing/drawingml';
import { resolvePresetGeometry } from '../../../core/drawing/shapeDefs';
import { createDoc, createLineElement, createShapeElement } from '../model/factory';
import type { LineElement, ShapeElement, SlideDoc } from '../model/types';
import { exportPptxLegacy } from './export';
import { importPptxFile } from './import';
import { parseXml } from './xml';
import { slideXml } from './write';

function adjustedDoc(): SlideDoc {
  const doc = createDoc('adj');
  const shape = createShapeElement(
    doc,
    resolvePresetGeometry('roundRect', { adj1: 0.4 }),
  ) as ShapeElement;
  shape.x = 100;
  shape.y = 100;
  shape.width = 200;
  shape.height = 100;

  const line = createLineElement(doc) as LineElement;
  line.startCxn = { shapeId: shape.id, site: 2 };
  line.endCxn = { shapeId: shape.id, site: 6 };
  line.head = 'triangle';
  line.tail = 'arrow';

  doc.slides[0].elements = [shape, line];
  return doc;
}

describe('形状调整值与连接线 OOXML 往返', () => {
  it('导出写入 avLst、箭头与连接点', () => {
    const doc = adjustedDoc();
    const xml = slideXml(doc.slides[0].elements, new Map());
    // roundRect 的手柄名是 adj（写 adj1 会让 PowerPoint 修复整包），箭头仍是 adj1/adj2
    expect(xml).toContain('<a:gd name="adj" fmla="val 40000"/>');
    expect(xml).toContain('<a:headEnd type="triangle"/>');
    expect(xml).toContain('<a:tailEnd type="arrow"/>');
    // 模型站点 2/6（右边中点 / 左边中点）→ DrawingML 预设索引 3/1：
    // 预设索引顺时针数的是边中点（0 上、1 左、2 下、3 右），模型多插了四个角
    expect(xml).toMatch(/<a:stCxn id="\d+" idx="3"\/>/);
    expect(xml).toMatch(/<a:endCxn id="\d+" idx="1"\/>/);
  });

  it('导出再导入后保留调整值、箭头与绑定', async () => {
    const exported = await exportPptxLegacy(adjustedDoc());
    expect(exported.ok).toBe(true);
    const bytes = (exported as { ok: true; value: Uint8Array }).value;
    const file = new File([bytes], 'adj.pptx');

    const imported = await importPptxFile(file);
    expect(imported.ok).toBe(true);
    const doc = (imported as { ok: true; value: { doc: SlideDoc } }).value.doc;
    const elements = doc.slides[0].elements;

    const shape = elements.find(
      (element) => element.type === 'shape' && element.geom.prst === 'roundRect',
    ) as ShapeElement | undefined;
    expect(shape).toBeDefined();
    expect(shape?.geom.adj?.adj ?? shape?.geom.adj?.adj1).toBeCloseTo(0.4, 3);

    const line = elements.find(
      (element) => element.type === 'line' && element.startCxn !== undefined,
    ) as LineElement | undefined;
    expect(line).toBeDefined();
    expect(line?.startCxn?.shapeId).toBe(shape?.id);
    expect(line?.endCxn?.shapeId).toBe(shape?.id);
    expect(line?.startCxn?.site).toBe(2);
    expect(line?.endCxn?.site).toBe(6);
    expect(line?.head).toBe('triangle');
    expect(line?.tail).toBe('arrow');
  });

  it('M5-3: PowerPoint 用 adj 写圆角，也要解析出正确的圆角半径', () => {
    // PowerPoint 保存的圆角形状/图片是 `<a:gd name="adj" …/>`；只认 adj1 会退回默认 0.167。
    // 键名必须原样保留（改写成 adj1 再导出会让 PowerPoint 判整包损坏、丢掉相邻元素）。
    const [node] = parseXml(
      '<p:spPr><a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 16614"/></a:avLst></a:prstGeom></p:spPr>',
    );
    const geometry = parseShapeGeometry(node);
    expect(geometry.radius).toBeCloseTo(0.16614, 5);
    expect(geometry.adj?.adj).toBeCloseTo(0.16614, 5);
  });
});

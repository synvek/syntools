import { describe, expect, it } from 'vitest';
import { resolvePresetGeometry } from '../../../core/drawing/shapeDefs';
import { createDoc, createLineElement, createShapeElement } from './factory';
import {
  connectorSitePoint,
  lineGeometryFromPoints,
  nearestConnectorSite,
  offsetAlongSite,
  siteFromOoxml,
  siteToOoxml,
  withResolvedConnectors,
} from './connectors';
import type { LineElement, ShapeElement } from './types';

function shape(x = 100, y = 100, width = 200, height = 100): ShapeElement {
  const element = createShapeElement(createDoc(), resolvePresetGeometry('rect')) as ShapeElement;
  element.x = x;
  element.y = y;
  element.width = width;
  element.height = height;
  return element;
}

describe('连接线几何', () => {
  it('连接点按元素包围盒计算', () => {
    const element = shape();
    expect(connectorSitePoint(element, 0)).toEqual({ x: 200, y: 100 });
    expect(connectorSitePoint(element, 2)).toEqual({ x: 300, y: 150 });
    expect(connectorSitePoint(element, 6)).toEqual({ x: 100, y: 150 });
  });

  it('直线与正交折线都归一化到包围盒', () => {
    const straight = lineGeometryFromPoints({ x: 0, y: 0 }, { x: 100, y: 50 }, 'straight');
    expect(straight).toMatchObject({ x: 0, y: 0, width: 100, height: 50 });
    expect(straight.points).toEqual([0, 0, 100, 50]);

    const elbow = lineGeometryFromPoints({ x: 0, y: 0 }, { x: 100, y: 50 }, 'elbow');
    expect(elbow.points).toEqual([0, 0, 50, 0, 50, 50, 100, 50]);
  });

  it('绑定端点跟随形状移动', () => {
    const box = shape();
    const line = createLineElement(createDoc()) as LineElement;
    line.startCxn = { shapeId: box.id, site: 2 };
    line.endCxn = { shapeId: box.id, site: 6 };

    const first = withResolvedConnectors([box, line])[1] as LineElement;
    expect(first.points).toEqual([200, 0, 0, 0]);
    expect(first.width).toBe(200);

    const moved = { ...box, x: 160 };
    const second = withResolvedConnectors([moved, line])[1] as LineElement;
    expect(second.x).toBe(160);
    expect(second.points).toEqual([200, 0, 0, 0]);
  });

  it('自由线不被重算，保持引用不变', () => {
    const line = createLineElement(createDoc()) as LineElement;
    expect(withResolvedConnectors([line])[0]).toBe(line);
  });

  it('端点吸附只在阈值内命中非线元素', () => {
    const box = shape();
    const line = createLineElement(createDoc()) as LineElement;
    const hit = nearestConnectorSite([box, line], { x: 101, y: 151 }, line.id, 12);
    expect(hit).toMatchObject({ shapeId: box.id, site: 6 });

    expect(nearestConnectorSite([box], { x: 500, y: 500 }, undefined, 12)).toBeNull();
  });

  it('沿边偏移让端点落在边上任意位置（P04 的角对角落点）', () => {
    const box = shape();
    // 右边：offset 0 = 右上角，1 = 右下角；左边：0 = 左上角
    expect(connectorSitePoint(box, 2, 0)).toEqual({ x: 300, y: 100 });
    expect(connectorSitePoint(box, 2, 1)).toEqual({ x: 300, y: 200 });
    expect(connectorSitePoint(box, 6, 0)).toEqual({ x: 100, y: 100 });
    // 上/下边沿 x 方向；缺省仍是边中点，角点站点忽略偏移
    expect(connectorSitePoint(box, 0, 1)).toEqual({ x: 300, y: 100 });
    expect(connectorSitePoint(box, 4, 0)).toEqual({ x: 100, y: 200 });
    expect(connectorSitePoint(box, 1, 0.9)).toEqual({ x: 300, y: 100 });
  });

  it('offsetAlongSite 是 sitePointInBox 的逆运算', () => {
    const box = shape();
    for (const site of [0, 2, 4, 6]) {
      for (const offset of [0, 0.25, 0.5, 1]) {
        const point = connectorSitePoint(box, site, offset);
        expect(offsetAlongSite(box, site, point)).toBeCloseTo(offset);
      }
    }
    // 角点没有沿边自由度；退化包围盒也不给偏移
    expect(offsetAlongSite(box, 1, { x: 300, y: 100 })).toBeUndefined();
    expect(
      offsetAlongSite({ x: 0, y: 0, width: 0, height: 100 }, 0, { x: 0, y: 5 }),
    ).toBeUndefined();
  });

  it('带偏移的端点跟随形状移动，但不再回到边中点', () => {
    const box = shape();
    const line = createLineElement(createDoc()) as LineElement;
    line.startCxn = { shapeId: box.id, site: 2, offset: 0 };
    line.endCxn = { shapeId: box.id, site: 6, offset: 0 };
    const first = withResolvedConnectors([box, line])[1] as LineElement;
    expect(first.y).toBe(100);
    expect(first.height).toBe(1);

    // 形状整体下移 40：两个端点仍贴在上沿（偏移 0 = 角的 y 坐标）
    const moved = { ...box, y: 140 };
    const second = withResolvedConnectors([moved, line])[1] as LineElement;
    expect(second.y).toBe(140);
  });
});

describe('DrawingML 连接点索引 ↔ 模型站点', () => {
  it('OOXML 的四条边中点（上/左/下/右）落到模型的边中点，而不是角点', () => {
    // idx 0=top → 0, 1=left → 6, 2=bottom → 4, 3=right → 2
    expect([0, 1, 2, 3].map((index) => siteFromOoxml(index))).toEqual([0, 6, 4, 2]);
    expect(siteFromOoxml(undefined)).toBe(0);
  });

  it('模型站点写回预设索引；角点并入紧随其后的边中点', () => {
    expect([0, 2, 4, 6].map((site) => siteToOoxml(site))).toEqual([0, 3, 2, 1]);
    expect(siteToOoxml(1)).toBe(3);
    expect(siteToOoxml(3)).toBe(2);
    expect(siteToOoxml(undefined)).toBe(0);
  });

  it('往返一次后仍落在同一条边上（P04 折线曾连到右下角）', () => {
    for (const index of [0, 1, 2, 3]) {
      const point = connectorSitePoint(shape(), siteFromOoxml(index));
      const back = connectorSitePoint(shape(), siteFromOoxml(siteToOoxml(siteFromOoxml(index))));
      expect(back).toEqual(point);
    }
  });
});

import { describe, expect, it } from 'vitest';
import { defaultData } from '../core';
import {
  freeEndpointNodeId,
  isFreeEndpointNodeId,
  resolveEdgeEndpoints,
  resolveEdgeRecEndpoints,
  resolveFlowEdgeEndpoints,
  sideBetween,
} from './edgeEndpoints';
import type { FlowNodeRec } from './types';

function node(id: string, x: number, y: number, width = 100, height = 60): FlowNodeRec {
  return {
    id,
    type: 'shape',
    position: { x, y },
    width,
    height,
    data: defaultData('rect', id),
  };
}

const byId = new Map([
  ['a', node('a', 0, 0)],
  ['b', node('b', 300, 0)],
]);

describe('连接线端点解析', () => {
  it('两端都连接节点时取形状锚点', () => {
    const ep = resolveEdgeEndpoints({ source: 'a', target: 'b' }, byId)!;
    expect(ep.source.node?.id).toBe('a');
    expect(ep.target.node?.id).toBe('b');
    expect(ep.source.point).toEqual({ x: 100, y: 30 });
    expect(ep.target.point).toEqual({ x: 300, y: 30 });
  });

  it('一端为自由端点时按自由点坐标定位，并朝向另一侧', () => {
    const ep = resolveEdgeEndpoints(
      { source: 'a', target: '', sourceHandle: 'r', targetPoint: { x: 420, y: 160 } },
      byId,
    )!;
    expect(ep.source.node?.id).toBe('a');
    expect(ep.source.point).toEqual({ x: 100, y: 30 });
    expect(ep.target.node).toBeUndefined();
    expect(ep.target.point).toEqual({ x: 420, y: 160 });
    expect(ep.source.side).toBe('r');
    expect(ep.target.side).toBe('l');
  });

  it('两端都是自由端点时直接使用固定坐标（独立连接线）', () => {
    const ep = resolveEdgeEndpoints(
      {
        source: '',
        target: '',
        sourcePoint: { x: 20, y: 40 },
        targetPoint: { x: 200, y: 40 },
      },
      byId,
    )!;
    expect(ep.source.node).toBeUndefined();
    expect(ep.target.node).toBeUndefined();
    expect(ep.source.point).toEqual({ x: 20, y: 40 });
    expect(ep.target.point).toEqual({ x: 200, y: 40 });
    expect(ep.source.side).toBe('r');
    expect(ep.target.side).toBe('l');
  });

  it('端点引用的节点缺失且没有自由点（历史脏数据）时返回 null', () => {
    expect(resolveEdgeEndpoints({ source: 'a', target: 'ghost' }, byId)).toBeNull();
    expect(resolveEdgeEndpoints({ source: '', target: 'a' }, byId)).toBeNull();
  });

  it('in-memory 连线从 data 读取自由点，持久化记录从顶层读取', () => {
    const flow = resolveFlowEdgeEndpoints(
      {
        source: 'a',
        target: '',
        data: { targetPoint: { x: 250, y: 100 } },
      },
      byId,
    )!;
    expect(flow.target.point).toEqual({ x: 250, y: 100 });

    const rec = resolveEdgeRecEndpoints(
      { source: '', target: 'a', sourcePoint: { x: 10, y: 20 } },
      byId,
    )!;
    expect(rec.source.point).toEqual({ x: 10, y: 20 });
  });

  it('sideBetween 按主方向返回朝向', () => {
    expect(sideBetween({ x: 0, y: 0 }, { x: 10, y: 2 })).toBe('r');
    expect(sideBetween({ x: 0, y: 0 }, { x: -10, y: 2 })).toBe('l');
    expect(sideBetween({ x: 0, y: 0 }, { x: 2, y: 10 })).toBe('b');
    expect(sideBetween({ x: 0, y: 0 }, { x: 2, y: -10 })).toBe('t');
  });

  it('自由端点辅助节点 id 带前缀且可识别', () => {
    const id = freeEndpointNodeId('e1', 'target');
    expect(isFreeEndpointNodeId(id)).toBe(true);
    expect(isFreeEndpointNodeId('n1')).toBe(false);
  });
});

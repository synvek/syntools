import { beforeEach, describe, expect, it } from 'vitest';
import { useFlowStore } from './store';
import { copySelection, cutSelection, pasteClipboard } from './flowOps';
import { activePageOf, migrateDoc } from './model/migrate';
import { resolveFlowEdgeEndpoints } from './model/edgeEndpoints';
import type { FlowEdgeData, FlowEdgeRec, FlowNodeRec } from './model/types';

function addRect(x: number, y: number): string {
  useFlowStore.getState().addNode('rect', { x, y });
  return useFlowStore.getState().selectedNodes[0];
}

function connect(source: string, target: string): string {
  useFlowStore.getState().onConnect({ source, target, sourceHandle: 'r', targetHandle: 'l' });
  const edges = useFlowStore.getState().edges;
  return edges[edges.length - 1].id;
}

function edgeById(id: string) {
  return useFlowStore.getState().edges.find((e) => e.id === id)!;
}

describe('独立连接线（删除形状不删除连线）', () => {
  beforeEach(() => {
    useFlowStore.getState().load(null);
    useFlowStore.setState({ gridEnabled: false });
  });

  it('删除形状后，关联连线保留并将端点变为自由端点', () => {
    const a = addRect(0, 0);
    const b = addRect(300, 0);
    const edgeId = connect(a, b);
    const before = resolveFlowEdgeEndpoints(
      edgeById(edgeId),
      new Map(useFlowStore.getState().nodes.map((n) => [n.id, n])),
    )!;

    useFlowStore.setState({ selectedNodes: [a], selectedEdges: [] });
    useFlowStore.getState().removeSelected();

    const st = useFlowStore.getState();
    expect(st.nodes.some((n) => n.id === a)).toBe(false);
    expect(st.nodes.some((n) => n.id === b)).toBe(true);
    const edge = edgeById(edgeId);
    expect(edge.source).toBe('');
    expect(edge.sourceHandle).toBeNull();
    expect(edge.target).toBe(b);
    expect((edge.data as FlowEdgeData).sourcePoint).toEqual({
      x: Math.round(before.source.point.x),
      y: Math.round(before.source.point.y),
    });

    // 撤销后恢复节点和原来的附着关系
    useFlowStore.getState().undo();
    const restored = edgeById(edgeId);
    expect(restored.source).toBe(a);
    expect((restored.data as FlowEdgeData).sourcePoint).toBeUndefined();
    expect(useFlowStore.getState().nodes.some((n) => n.id === a)).toBe(true);
  });

  it('两端形状都删除后，连线成为完全独立的连接线', () => {
    const a = addRect(0, 0);
    const b = addRect(300, 0);
    const edgeId = connect(a, b);
    useFlowStore.setState({ selectedNodes: [a, b], selectedEdges: [] });
    useFlowStore.getState().removeSelected();

    const edge = edgeById(edgeId);
    expect(useFlowStore.getState().nodes).toHaveLength(0);
    expect(edge.source).toBe('');
    expect(edge.target).toBe('');
    expect((edge.data as FlowEdgeData).sourcePoint).toBeDefined();
    expect((edge.data as FlowEdgeData).targetPoint).toBeDefined();
  });

  it('同时选中形状和连线删除时，连线一并删除', () => {
    const a = addRect(0, 0);
    const b = addRect(300, 0);
    const edgeId = connect(a, b);
    useFlowStore.setState({ selectedNodes: [a], selectedEdges: [edgeId] });
    useFlowStore.getState().removeSelected();
    expect(useFlowStore.getState().edges).toHaveLength(0);
  });

  it('addEdgeToPoint 创建带自由端点的连线并选中它', () => {
    const a = addRect(0, 0);
    useFlowStore.getState().addEdgeToPoint(a, 'r', { x: 217, y: 83 });
    const edge = useFlowStore.getState().edges[0];
    expect(edge.source).toBe(a);
    expect(edge.target).toBe('');
    expect((edge.data as FlowEdgeData).targetPoint).toEqual({ x: 217, y: 83 });
    expect(useFlowStore.getState().selectedEdges).toEqual([edge.id]);
  });

  it('reconnectEdge 支持拆下端点、重新连接到形状，并保持另一端不受影响', () => {
    const a = addRect(0, 0);
    const b = addRect(300, 0);
    const c = addRect(0, 200);
    const edgeId = connect(a, b);

    // 把 target 拆到画布空白处
    useFlowStore.getState().reconnectEdge(edgeId, { target: '', targetPoint: { x: 420, y: 180 } });
    let edge = edgeById(edgeId);
    expect(edge.source).toBe(a);
    expect(edge.target).toBe('');
    expect(edge.targetHandle).toBeNull();
    expect((edge.data as FlowEdgeData).targetPoint).toEqual({ x: 420, y: 180 });

    // 再把自由端连接到形状 c：锚点朝向自由端，自由点被清除
    useFlowStore.getState().reconnectEdge(edgeId, { target: c, targetHandle: 'l' });
    edge = edgeById(edgeId);
    expect(edge.source).toBe(a);
    expect(edge.target).toBe(c);
    expect(edge.targetHandle).toBe('l');
    expect((edge.data as FlowEdgeData).targetPoint).toBeUndefined();

    // 两端都拆下后仍可把其中一端重新连接到形状
    useFlowStore.getState().reconnectEdge(edgeId, { source: '', sourcePoint: { x: 10, y: 20 } });
    useFlowStore.getState().reconnectEdge(edgeId, { target: '', targetPoint: { x: 500, y: 120 } });
    edge = edgeById(edgeId);
    expect(edge.source).toBe('');
    expect(edge.target).toBe('');
    useFlowStore.getState().reconnectEdge(edgeId, { source: b, sourceHandle: 'r' });
    edge = edgeById(edgeId);
    expect(edge.source).toBe(b);
    expect(edge.sourceHandle).toBe('r');
    expect(edge.target).toBe('');
    expect((edge.data as FlowEdgeData).sourcePoint).toBeUndefined();
    expect((edge.data as FlowEdgeData).targetPoint).toEqual({ x: 500, y: 120 });
  });

  it('setEdgeEndpoint 传入空字符串拆下端点到当前锚点位置', () => {
    const a = addRect(0, 0);
    const b = addRect(300, 0);
    const edgeId = connect(a, b);
    const before = resolveFlowEdgeEndpoints(
      edgeById(edgeId),
      new Map(useFlowStore.getState().nodes.map((n) => [n.id, n])),
    )!;
    useFlowStore.getState().setEdgeEndpoint(edgeId, 'target', '');
    const edge = edgeById(edgeId);
    expect(edge.target).toBe('');
    expect((edge.data as FlowEdgeData).targetPoint).toEqual({
      x: Math.round(before.target.point.x),
      y: Math.round(before.target.point.y),
    });
    // 不能把另一端改连到自身
    useFlowStore.getState().setEdgeEndpoint(edgeId, 'source', a);
    expect(edgeById(edgeId).source).toBe(a);
  });

  it('自由端点与文档序列化、加载、页面复制和插入往返保留', () => {
    const a = addRect(0, 0);
    const b = addRect(300, 0);
    const edgeId = connect(a, b);
    useFlowStore.getState().reconnectEdge(edgeId, { target: '', targetPoint: { x: 420, y: 180 } });

    const doc = useFlowStore.getState().getDoc();
    const page = activePageOf(doc)!;
    const rec = page.edges.find((e) => e.id === edgeId)!;
    expect(rec.source).toBe(a);
    expect(rec.target).toBe('');
    expect(rec.targetPoint).toEqual({ x: 420, y: 180 });

    // JSON 往返后加载到 store
    useFlowStore.getState().load(JSON.parse(JSON.stringify(doc)));
    const loaded = edgeById(edgeId);
    expect(loaded.source).toBe(a);
    expect(loaded.target).toBe('');
    expect((loaded.data as FlowEdgeData).targetPoint).toEqual({ x: 420, y: 180 });

    // 复制页面保留自由端点和坐标
    const pageId = useFlowStore.getState().activePageId;
    useFlowStore.getState().duplicatePage(pageId);
    const dupEdge = useFlowStore.getState().edges[0];
    expect(dupEdge.source).not.toBe(a);
    expect(dupEdge.target).toBe('');
    expect((dupEdge.data as FlowEdgeData).targetPoint).toEqual({ x: 420, y: 180 });

    // 插入外部文档时自由端点随内容平移
    useFlowStore.getState().load(null);
    const inserted = useFlowStore.getState().insertDoc(doc, { x: 100, y: 50 });
    expect(inserted).toBeGreaterThan(0);
    const insertedEdge = useFlowStore.getState().edges[0];
    expect(insertedEdge.target).toBe('');
    expect((insertedEdge.data as FlowEdgeData).targetPoint).toEqual({ x: 520, y: 230 });
  });

  it('粘贴仅含独立连接线的外部文档：可插入并平移到目标位置', () => {
    const doc = {
      version: 3 as const,
      pages: [
        {
          id: 'p',
          name: 'P',
          nodes: [],
          edges: [
            {
              id: 'e1',
              source: '',
              target: '',
              sourcePoint: { x: 10, y: 20 },
              targetPoint: { x: 110, y: 20 },
            },
          ],
        },
      ],
      activePageId: 'p',
    };
    const added = useFlowStore.getState().insertDoc(doc, { x: 100, y: 200 });
    expect(added).toBe(1);
    const st = useFlowStore.getState();
    expect(st.nodes).toHaveLength(0);
    expect(st.edges).toHaveLength(1);
    const edge = st.edges[0];
    expect(edge.source).toBe('');
    expect(edge.target).toBe('');
    expect((edge.data as FlowEdgeData).sourcePoint).toEqual({ x: 100, y: 200 });
    expect((edge.data as FlowEdgeData).targetPoint).toEqual({ x: 200, y: 200 });
    expect(st.selectedEdges).toEqual([edge.id]);
  });

  it('setDetachedEdgeGeometry 整体平移独立连接线，忽略仍附着的连线', () => {
    const a = addRect(0, 0);
    const b = addRect(300, 0);
    const attachedId = connect(a, b);
    useFlowStore.getState().addEdgeToPoint(a, 'r', { x: 200, y: 100 });
    const freeId = useFlowStore.getState().edges[1].id;
    useFlowStore.getState().reconnectEdge(freeId, { source: '', sourcePoint: { x: 20, y: 20 } });
    useFlowStore.getState().setEdgeWaypoints(freeId, [{ x: 120, y: 60 }], false);

    useFlowStore.getState().setDetachedEdgeGeometry(freeId, {
      sourcePoint: { x: 70, y: 90 },
      targetPoint: { x: 250, y: 170 },
      waypoints: [{ x: 170, y: 130 }],
    });
    const moved = edgeById(freeId);
    expect((moved.data as FlowEdgeData).sourcePoint).toEqual({ x: 70, y: 90 });
    expect((moved.data as FlowEdgeData).targetPoint).toEqual({ x: 250, y: 170 });
    expect((moved.data as FlowEdgeData).waypoints).toEqual([{ x: 170, y: 130 }]);

    // Attached edge is not a standalone connector: geometry method leaves it untouched
    useFlowStore.getState().setDetachedEdgeGeometry(attachedId, {
      sourcePoint: { x: 0, y: 0 },
      targetPoint: { x: 10, y: 10 },
    });
    const attached = edgeById(attachedId);
    expect(attached.source).toBe(a);
    expect((attached.data as FlowEdgeData).sourcePoint).toBeUndefined();
    expect((attached.data as FlowEdgeData).targetPoint).toBeUndefined();
  });

  it('nudgeSelected 可微移选中的独立连接线（自由端点与折点一起移动）并支持撤销', () => {
    const a = addRect(0, 0);
    useFlowStore.getState().addEdgeToPoint(a, 'r', { x: 200, y: 100 });
    const edgeId = useFlowStore.getState().edges[0].id;
    useFlowStore.getState().reconnectEdge(edgeId, { source: '', sourcePoint: { x: 20, y: 20 } });
    useFlowStore.getState().setEdgeWaypoints(edgeId, [{ x: 120, y: 60 }], false);
    useFlowStore.setState({
      nodes: useFlowStore.getState().nodes.map((n) => ({ ...n, selected: false })),
      selectedNodes: [],
      selectedEdges: [edgeId],
    });

    useFlowStore.getState().commit();
    useFlowStore.getState().nudgeSelected(5, -3);
    const moved = edgeById(edgeId);
    expect((moved.data as FlowEdgeData).sourcePoint).toEqual({ x: 25, y: 17 });
    expect((moved.data as FlowEdgeData).targetPoint).toEqual({ x: 205, y: 97 });
    expect((moved.data as FlowEdgeData).waypoints).toEqual([{ x: 125, y: 57 }]);

    useFlowStore.getState().undo();
    const restored = edgeById(edgeId);
    expect((restored.data as FlowEdgeData).sourcePoint).toEqual({ x: 20, y: 20 });
    expect((restored.data as FlowEdgeData).targetPoint).toEqual({ x: 200, y: 100 });
  });

  it('复制 / 粘贴完全独立的连接线：坐标偏移并可撤销', () => {
    const a = addRect(0, 0);
    const b = addRect(300, 0);
    const edgeId = connect(a, b);
    useFlowStore.getState().reconnectEdge(edgeId, { source: '', sourcePoint: { x: 10, y: 20 } });
    useFlowStore.getState().reconnectEdge(edgeId, { target: '', targetPoint: { x: 310, y: 20 } });

    useFlowStore.setState({
      nodes: useFlowStore.getState().nodes.map((n) => ({ ...n, selected: false })),
      selectedNodes: [],
      selectedEdges: [edgeId],
    });
    copySelection();
    pasteClipboard();

    const st = useFlowStore.getState();
    expect(st.edges).toHaveLength(2);
    const pasted = st.edges.find((e) => e.id !== edgeId)!;
    expect(pasted.source).toBe('');
    expect(pasted.target).toBe('');
    expect((pasted.data as FlowEdgeData).sourcePoint).toEqual({ x: 34, y: 44 });
    expect((pasted.data as FlowEdgeData).targetPoint).toEqual({ x: 334, y: 44 });
    expect(st.selectedEdges).toEqual([pasted.id]);

    useFlowStore.getState().undo();
    expect(useFlowStore.getState().edges).toHaveLength(1);
  });

  it('仅剪切连接线后粘贴可恢复（撤销也可恢复）', () => {
    const a = addRect(0, 0);
    const b = addRect(300, 0);
    const edgeId = connect(a, b);
    useFlowStore.setState({ selectedNodes: [], selectedEdges: [edgeId] });
    cutSelection();
    expect(useFlowStore.getState().edges).toHaveLength(0);
    expect(useFlowStore.getState().nodes).toHaveLength(2);

    pasteClipboard();
    const restored = useFlowStore.getState().edges[0];
    expect(restored.source).toBe(a);
    expect(restored.target).toBe(b);
    expect(restored.id).not.toBe(edgeId);
  });

  it('复制带自由端点的形状时，粘贴后的连线保持附着关系并平移自由点', () => {
    const a = addRect(0, 0);
    useFlowStore.getState().addEdgeToPoint(a, 'r', { x: 200, y: 0 });
    const edgeId = useFlowStore.getState().edges[0].id;
    // Clean up edge selection so the shape selection drives the copy
    useFlowStore.setState({
      nodes: useFlowStore.getState().nodes.map((n) => ({ ...n, selected: n.id === a })),
      edges: useFlowStore.getState().edges.map((e) => ({ ...e, selected: false })),
      selectedNodes: [a],
      selectedEdges: [],
    });
    copySelection();
    pasteClipboard();
    const st = useFlowStore.getState();
    expect(st.nodes).toHaveLength(2);
    const newA = st.nodes.find((n) => n.id !== a)!;
    const pasted = st.edges.find((e) => e.id !== edgeId)!;
    expect(pasted.source).toBe(newA.id);
    expect(pasted.target).toBe('');
    expect((pasted.data as FlowEdgeData).targetPoint).toEqual({ x: 224, y: 24 });
  });
});

describe('自由端点数据迁移', () => {
  const rawNode = {
    id: 'a',
    type: 'shape',
    position: { x: 0, y: 0 },
    data: { kind: 'rect', label: 'A', style: {} },
  };
  const migrateEdges = (edges: unknown[]) =>
    activePageOf(
      migrateDoc({ version: 3, pages: [{ id: 'p', name: 'P', nodes: [rawNode], edges }] })!,
    )!.edges;

  it('保留自由端点的合法坐标，清除附着端上的过期坐标与非法坐标', () => {
    const [freeEdge, attachedEdge, invalidEdge] = migrateEdges([
      { id: 'e1', source: '', target: 'a', sourcePoint: { x: 10, y: 20 } },
      { id: 'e2', source: 'a', target: 'a', sourcePoint: { x: 99, y: 99 } },
      { id: 'e3', source: '', target: 'a', sourcePoint: 'oops' },
    ]) as FlowEdgeRec[];
    expect(freeEdge.sourcePoint).toEqual({ x: 10, y: 20 });
    expect(attachedEdge.sourcePoint).toBeUndefined();
    expect(invalidEdge.sourcePoint).toBeUndefined();
  });
});

describe('导出、缩略图相关兼容', () => {
  beforeEach(() => {
    useFlowStore.getState().load(null);
    useFlowStore.setState({ gridEnabled: false });
  });

  it('自由端点连线可参与自动布线且不报错', () => {
    const a = addRect(0, 0);
    useFlowStore.getState().addEdgeToPoint(a, 'r', { x: 300, y: 100 });
    expect(() => useFlowStore.getState().autoRouteEdges('all')).not.toThrow();
    expect(useFlowStore.getState().edges).toHaveLength(1);
  });

  it('页面序列化输出保留自由端点字段', () => {
    const a = addRect(0, 0);
    useFlowStore.getState().addEdgeToPoint(a, 'r', { x: 300, y: 100 });
    const doc = useFlowStore.getState().getDoc();
    const page = activePageOf(doc)!;
    const edge = page.edges[0];
    expect(edge.source).toBe(a);
    expect(edge.target).toBe('');
    expect(edge.targetPoint).toEqual({ x: 300, y: 100 });
    const nodes = page.nodes as FlowNodeRec[];
    expect(nodes).toHaveLength(1);
  });
});

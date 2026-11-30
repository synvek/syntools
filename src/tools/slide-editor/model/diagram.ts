import { createId } from './factory';
import type { GroupElement, ShapeGeometry, SlideDoc, SlideElement, TextBody } from './types';

/**
 * M2-7：SmartArt / 图表占位框 → 可编辑图示组合。
 *
 * 导入时 `diagram`（SmartArt）、`oleObj` 等对象只能降级成 `placeholder` 虚线框，内容不可用。
 * 这里提供 6 套"形状 + 图标 + 文字"的组合模板，让用户在原占位框的矩形里一键换成能改的图示。
 *
 * 为什么不做真正的 SmartArt 数据模型：`dgm` 部件（data / layout / style / colors 四个 XML）
 * 的布局引擎比整个幻灯片渲染还大，而 `dgm` 也没有"兼容降级"路径。等价表达（组合 + 形状 + 文本）
 * 是本工具已经能渲染、能导出 pptx 的子集，不引入"模型有但导不出"的新降级点。
 *
 * 坐标约定：`children` 的 x/y 相对 group 原点（与 `store.groupSelected` 一致）。
 */

export type DiagramTemplateId = 'process' | 'cycle' | 'hierarchy' | 'list' | 'contrast' | 'matrix';

export interface DiagramTemplate {
  id: DiagramTemplateId;
  /** `tools.slide.*` 下的文案键，9 语言齐备由 `labels.test.ts` 门禁 */
  labelKey: string;
}

export const DIAGRAM_TEMPLATES: readonly DiagramTemplate[] = [
  { id: 'process', labelKey: 'diagramProcess' },
  { id: 'cycle', labelKey: 'diagramCycle' },
  { id: 'hierarchy', labelKey: 'diagramHierarchy' },
  { id: 'list', labelKey: 'diagramList' },
  { id: 'contrast', labelKey: 'diagramContrast' },
  { id: 'matrix', labelKey: 'diagramMatrix' },
];

export interface DiagramBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ThemeColors {
  dk1: string;
  dk2: string;
  lt1: string;
  lt2: string;
  accent1: string;
  accent2: string;
  accent3: string;
  accent4: string;
  accent5: string;
}

const ROUND: ShapeGeometry = { kind: 'rect', radius: 0.14, prst: 'roundRect' };
const SQUARE: ShapeGeometry = { kind: 'rect', prst: 'rect' };
const ELLIPSE: ShapeGeometry = { kind: 'ellipse', prst: 'ellipse' };

/** 字号跟着块大小走：32px 的小格子不该用 22pt，占满半页的色块也不该只有 10pt */
function fontSizeFor(width: number, height: number): number {
  return Math.max(10, Math.min(22, Math.round(Math.min(width, height) * 0.34)));
}

function body(text: string, size: number, color: string): TextBody {
  return {
    paragraphs: [{ runs: [{ text, style: { size, color, bold: true } }], align: 'center' }],
    anchor: 'middle',
    wrap: true,
    autoFit: 'none',
    margins: { left: 4, top: 2, right: 4, bottom: 2 },
  };
}

function plate(
  box: DiagramBox,
  text: string,
  fill: string,
  color: string,
  geom: ShapeGeometry = ROUND,
): SlideElement {
  const width = Math.max(1, Math.round(box.width));
  const height = Math.max(1, Math.round(box.height));
  return {
    id: createId('el'),
    type: 'shape',
    x: Math.round(box.x),
    y: Math.round(box.y),
    width,
    height,
    geom,
    fill: { type: 'solid', color: fill },
    body: body(text, fontSizeFor(width, height), color),
  };
}

function badge(box: DiagramBox, iconId: string, color: string): SlideElement {
  return {
    id: createId('el'),
    type: 'icon',
    x: Math.round(box.x),
    y: Math.round(box.y),
    width: Math.max(8, Math.round(box.width)),
    height: Math.max(8, Math.round(box.height)),
    iconId,
    color,
  };
}

/** 三列等分：`process` / `hierarchy` 的底部一行共用 */
function columns(width: number, gap: number): { width: number; offset: (index: number) => number } {
  const bw = (width - gap * 2) / 3;
  return { width: bw, offset: (index) => index * (bw + gap) };
}

type Builder = (width: number, height: number, colors: ThemeColors) => SlideElement[];

const BUILDERS: Record<DiagramTemplateId, Builder> = {
  process: (width, height, colors) => {
    const gap = Math.round(width * 0.05);
    const cols = columns(width, gap);
    const palette = [colors.accent1, colors.accent2, colors.accent3];
    return palette.map((fill, index) =>
      plate(
        { x: cols.offset(index), y: 0, width: cols.width, height },
        String(index + 1),
        fill,
        colors.lt1,
      ),
    );
  },

  cycle: (width, height, colors) => {
    const unit = Math.min(width, height);
    const diameter = Math.round(unit * 0.34);
    const offset = Math.round(unit * 0.32);
    const hub = Math.round(unit * 0.26);
    const cx = width / 2;
    const cy = height / 2;
    const spots = [
      { x: cx - diameter / 2, y: cy - offset - diameter / 2 },
      { x: cx + offset - diameter / 2, y: cy - diameter / 2 },
      { x: cx - diameter / 2, y: cy + offset - diameter / 2 },
      { x: cx - offset - diameter / 2, y: cy - diameter / 2 },
    ];
    const palette = [colors.accent1, colors.accent2, colors.accent3, colors.accent5];
    return [
      badge(
        { x: cx - hub / 2, y: cy - hub / 2, width: hub, height: hub },
        'refresh',
        colors.accent1,
      ),
      ...spots.map((spot, index) =>
        plate(
          { ...spot, width: diameter, height: diameter },
          String(index + 1),
          palette[index],
          colors.lt1,
          ELLIPSE,
        ),
      ),
    ];
  },

  hierarchy: (width, height, colors) => {
    const gap = Math.round(width * 0.04);
    const cols = columns(width, gap);
    const band = Math.round(height * 0.36);
    const top: SlideElement = plate(
      { x: (width - cols.width) / 2, y: 0, width: cols.width, height: band },
      '1',
      colors.accent1,
      colors.lt1,
    );
    const bottom = [0, 1, 2].map((index) =>
      plate(
        { x: cols.offset(index), y: height - band, width: cols.width, height: band },
        String(index + 2),
        index === 1 ? colors.accent1 : colors.accent5,
        colors.lt1,
      ),
    );
    return [top, ...bottom];
  },

  list: (width, height, colors) => {
    const gap = Math.round(height * 0.06);
    const band = (height - gap * 2) / 3;
    const stripe = Math.max(4, Math.round(width * 0.025));
    const items: SlideElement[] = [];
    for (let index = 0; index < 3; index += 1) {
      const y = index * (band + gap);
      // 整条浅底承载文字，左侧色条负责视觉节奏——这样文字仍可直接双击编辑，不会被图形遮挡
      items.push(
        plate({ x: 0, y, width, height: band }, String(index + 1), colors.lt2, colors.dk2, SQUARE),
        plate(
          { x: 0, y, width: stripe, height: band },
          '',
          index === 0 ? colors.accent1 : colors.accent5,
          colors.lt1,
          SQUARE,
        ),
      );
    }
    return items;
  },

  contrast: (width, height, colors) => {
    const icon = Math.round(Math.min(width, height) * 0.12);
    const bw = Math.round((width - icon) / 2);
    return [
      plate({ x: 0, y: 0, width: bw, height }, '1', colors.accent1, colors.lt1),
      // 右侧色块贴右边界：x 与 width 各自取整会累计出 1px 溢出
      plate({ x: width - bw, y: 0, width: bw, height }, '2', colors.accent3, colors.lt1),
      badge(
        { x: width / 2 - icon / 2, y: height / 2 - icon / 2, width: icon, height: icon },
        'arrow-right',
        colors.accent2,
      ),
    ];
  },

  matrix: (width, height, colors) => {
    const gutter = Math.round(Math.min(width, height) * 0.05);
    const bw = Math.round((width - gutter) / 2);
    const bh = Math.round((height - gutter) / 2);
    const palette = [colors.accent1, colors.accent4, colors.accent5, colors.accent2];
    return palette.map((fill, index) =>
      plate(
        {
          // 第二列 / 第二行贴右侧与底部边界，避免两次取整把格子推出组合外
          x: index % 2 === 0 ? 0 : width - bw,
          y: index < 2 ? 0 : height - bh,
          width: bw,
          height: bh,
        },
        String(index + 1),
        fill,
        colors.lt1,
      ),
    );
  },
};

/** 把占位框的矩形转成一套可编辑的组合图形；尺寸与位置沿用占位框，用户不必重新摆位 */
export function buildDiagram(
  doc: SlideDoc,
  templateId: DiagramTemplateId,
  box: DiagramBox,
): GroupElement {
  const width = Math.max(24, Math.round(box.width));
  const height = Math.max(24, Math.round(box.height));
  return {
    id: createId('el'),
    type: 'group',
    x: Math.round(box.x),
    y: Math.round(box.y),
    width,
    height,
    children: BUILDERS[templateId](width, height, readColors(doc)),
  };
}

/** 主题色表是 `Record<string, string>`（主题可来自任意 pptx），这里补齐缺省值再交给模板 */
function readColors(doc: SlideDoc): ThemeColors {
  const colors = doc.theme.colors;
  return {
    dk1: colors.dk1 || '#000000',
    dk2: colors.dk2 || '#44546A',
    lt1: colors.lt1 || '#FFFFFF',
    lt2: colors.lt2 || '#E7E6E6',
    accent1: colors.accent1 || '#4472C4',
    accent2: colors.accent2 || '#ED7D31',
    accent3: colors.accent3 || '#A5A5A5',
    accent4: colors.accent4 || '#FFC000',
    accent5: colors.accent5 || '#5B9BD5',
  };
}

/** 图示名（模板名走 i18n，这里只给不带语言的可读标识，用于日志与测试定位） */
export function diagramLabel(templateId: DiagramTemplateId): string {
  return DIAGRAM_TEMPLATES.find((item) => item.id === templateId)?.labelKey ?? templateId;
}

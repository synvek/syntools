import type { ImageClipShape } from './types';

/**
 * M2-2：图片"裁剪为形状"的轮廓。
 *
 * 全部换算成多边形顶点（圆/圆角用折线近似），这样一处实现同时服务两件事：
 * - 画布裁剪：`Konva.Group.clipFunc` 里按顶点连成闭合路径再 clip；
 * - 导出：`a:prstGeom` 直接写原始 prst 名，PowerPoint 自己按几何渲染。
 *
 * 只收录 5 种——都是"多边形近似后与 prst 几何几乎无差别"的形状。
 * `star5` / `heart` / 复杂贝塞尔形状没有收录：折线近似会出现肉眼可见的棱角。
 */

export const IMAGE_CLIP_SHAPES: readonly ImageClipShape[] = [
  'ellipse',
  'roundRect',
  'triangle',
  'diamond',
  'hexagon',
];

/** 圆锥曲线一律用这个段数近似：48 段在 4K 下也看不出折线 */
const ARC_STEPS = 48;
/** 圆角半径占短边的比例，与 DrawingML `roundRect` 的默认 adj（0.1667）一致 */
const ROUND_RADIUS_RATIO = 0.1667;

export type ClipPoint = readonly [number, number];

function ellipsePoints(width: number, height: number): ClipPoint[] {
  const cx = width / 2;
  const cy = height / 2;
  const points: ClipPoint[] = [];
  for (let step = 0; step < ARC_STEPS; step += 1) {
    const angle = (step / ARC_STEPS) * Math.PI * 2;
    points.push([cx + (width / 2) * Math.cos(angle), cy + (height / 2) * Math.sin(angle)]);
  }
  return points;
}

/** 每个角用 6 段 90° 圆弧；半径按短边算，与 prst 的 adj 语义一致 */
function roundRectPoints(width: number, height: number): ClipPoint[] {
  const radius = Math.min(width, height) * ROUND_RADIUS_RATIO;
  const steps = 6;
  const corners: { cx: number; cy: number; from: number }[] = [
    { cx: width - radius, cy: radius, from: -Math.PI / 2 },
    { cx: width - radius, cy: height - radius, from: 0 },
    { cx: radius, cy: height - radius, from: Math.PI / 2 },
    { cx: radius, cy: radius, from: Math.PI },
  ];
  const points: ClipPoint[] = [];
  for (const corner of corners) {
    for (let step = 0; step <= steps; step += 1) {
      const angle = corner.from + (step / steps) * (Math.PI / 2);
      points.push([corner.cx + radius * Math.cos(angle), corner.cy + radius * Math.sin(angle)]);
    }
  }
  return points;
}

/** 返回相对元素左上角的顶点序列；未知形状返回 null（调用方按矩形处理） */
export function clipPolygonOf(
  shape: ImageClipShape,
  width: number,
  height: number,
): ClipPoint[] | null {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  switch (shape) {
    case 'ellipse':
      return ellipsePoints(w, h);
    case 'roundRect':
      return roundRectPoints(w, h);
    case 'triangle':
      return [
        [w / 2, 0],
        [w, h],
        [0, h],
      ];
    case 'diamond':
      return [
        [w / 2, 0],
        [w, h / 2],
        [w / 2, h],
        [0, h / 2],
      ];
    case 'hexagon':
      // 与 DrawingML `hexagon` 一致：左右两条竖边 + 上下两条斜边
      return [
        [w * 0.25, 0],
        [w * 0.75, 0],
        [w, h / 2],
        [w * 0.75, h],
        [w * 0.25, h],
        [0, h / 2],
      ];
    default:
      return null;
  }
}

/** prst 名是否是一个受支持的裁剪形状（导入侧用它判断"图片填充形状"） */
export function isImageClipShape(value: string | undefined): value is ImageClipShape {
  return value !== undefined && (IMAGE_CLIP_SHAPES as readonly string[]).includes(value);
}

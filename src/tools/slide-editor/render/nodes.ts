import Konva from 'konva';
import { resolvePresetGeometry } from '../../../core/drawing/shapeDefs';
import { gradientEnds } from './background';
import type {
  AudioElement,
  Fill,
  GlowStyle,
  GradientFill,
  ImageElement,
  InnerShadowStyle,
  LineElement,
  MediaAsset,
  ShadowStyle,
  SoftEdgeStyle,
  ShapeElement,
  ShapeGeometry,
  SlideElement,
  Stroke,
  TableElement,
  TextBody,
  VideoElement,
} from '../model/types';
import { edgeColorOf, tableStyleOf } from '../model/tableStyle';
import { tableGridColumns } from '../model/table';
import { clipPolygonOf } from '../model/imageClip';
import { commandsToSvg, hasCustomGeometry, scaleCommands } from '../../../core/drawing/custGeom';
import { createChartNode } from './chartNode';
import { createFormulaNode, createIconNode } from './shapeNodes';
import { findSpellingIssues } from '../model/spellcheck';
import { acquireImage } from './imageCache';
import { flipAttrs } from './flip';
import { patternTile } from './patternTile';
import { DEFAULT_FONT, DEFAULT_SIZE, fitTextBody, letterSpacingPx } from './textLayout';
import {
  NO_SHADOW_PROPS,
  glowShadowProps,
  innerShadowPaint,
  outerShadowProps,
  softEdgeRadius,
} from './effects';

/**
 * SlideElement → Konva.Node factory and updater.
 *
 * Convention: each element maps to one Konva.Group (carrying id / position / rotation / flip / opacity);
 * the child shape inside is identified by `konvaChildKind`, so diff sync only updates properties while the kind
 * is unchanged, avoiding the flicker and GC pressure of rebuilding nodes every time.
 */

export interface RenderContext {
  media: Record<string, MediaAsset>;
  onImageReady: () => void;
  /**
   * Groups entered for child editing (P1-1.5), top-down. Children of an entered group listen
   * (and the group's transparent hit rect is dropped) so individual children can be clicked,
   * dragged and transformed; otherwise a click selects the group as a whole.
   */
  enteredGroups?: string[];
  /** M2-8：开启后给拼写可疑的词画红色波浪线（只标记，不改文本） */
  spellcheck?: boolean;
}

export function fillToAlpha(fill: Fill | undefined): number | undefined {
  if (fill?.type === 'solid') return fill.alpha;
  return undefined;
}

/**
 * Linear gradient → Konva start/end points (canvas coordinates, box top-left as origin).
 *
 * Shares `gradientEnds` with the page background so both read `angle` the PowerPoint way
 * (0° left→right, 90° top→bottom). The old CSS-style math here (`sin` for x, `-cos` for y) painted
 * every imported shape gradient rotated by −90°.
 */
function gradientPoints(
  fill: GradientFill,
  width: number,
  height: number,
): { start: { x: number; y: number }; end: { x: number; y: number } } {
  const [start, end] = gradientEnds(fill.angle ?? 0, width, height);
  return { start, end };
}

function applyFill(
  node: Konva.Shape,
  fill: Fill | undefined,
  width: number,
  height: number,
  media?: Record<string, MediaAsset>,
  onImageReady?: () => void,
): void {
  // Konva keeps every fill flavour on the node and picks one by priority, so switching away from a
  // pattern has to reset the priority — otherwise the old tile keeps painting over the new colour.
  if (!fill || fill.type === 'none') {
    node.fillPriority('color');
    node.fill(undefined);
    node.strokeScaleEnabled(true);
    return;
  }
  const alpha = fillToAlpha(fill);
  if (alpha !== undefined) node.opacity(alpha);
  if (fill.type === 'solid') {
    node.fillPriority('color');
    node.fill(fill.color);
    return;
  }
  if (fill.type === 'pattern') {
    const tile = patternTile(fill);
    if (!tile) {
      // No DOM (node-side raster): fall back to the pattern's ink so the shape is not invisible
      node.fillPriority('color');
      node.fill(fill.fgColor);
      return;
    }
    node.fillPriority('pattern');
    node.fillPatternImage(tile);
    node.fillPatternRepeat('repeat');
    node.fillPatternScale({ x: 1, y: 1 });
    return;
  }
  if (fill.type === 'image') {
    const asset = media?.[fill.mediaId];
    // A picture fill whose asset is missing stays empty (noFill) instead of showing a red box
    if (!asset || !onImageReady) {
      node.fillPriority('color');
      node.fill(undefined);
      return;
    }
    const paint = (image?: HTMLImageElement) => {
      if (!image) return;
      node.fillPriority('pattern');
      node.fillPatternImage(image);
      if (fill.mode === 'tile') {
        const scale = Math.max(1, fill.scale ?? 100) / 100;
        node.fillPatternRepeat('repeat');
        node.fillPatternScale({ x: scale, y: scale });
      } else {
        // Stretch = one tile scaled to the box, cropped at the edges (`fillPatternOffset` centres it,
        // matching a:stretch/a:fillRect which always fills from the top-left of the shape)
        const scaleX = width / Math.max(1, image.naturalWidth);
        const scaleY = height / Math.max(1, image.naturalHeight);
        node.fillPatternRepeat('repeat');
        node.fillPatternScale({ x: scaleX, y: scaleY });
      }
      if (fill.alpha !== undefined) node.opacity(Math.min(1, Math.max(0, fill.alpha)));
    };
    const image = acquireImage(asset, (decoded) => {
      // Decoded after the node was built: paint the fill now and let the caller redraw
      paint(decoded);
      onImageReady();
    });
    if (!image) {
      node.fillPriority('color');
      node.fill(undefined);
      return;
    }
    paint(image);
    return;
  }
  node.fillPriority('color');
  const points = gradientPoints(fill, width, height);
  node.fillLinearGradientStartPoint(points.start);
  node.fillLinearGradientEndPoint(points.end);
  node.fillLinearGradientColorStops(
    fill.stops.flatMap((stop) => [Math.min(1, Math.max(0, stop.offset)), stop.color]),
  );
}

function applyStroke(node: Konva.Shape, stroke: Stroke | undefined): void {
  if (!stroke) {
    node.stroke(undefined);
    node.strokeWidth(0);
    return;
  }
  node.stroke(stroke.color);
  node.strokeWidth(stroke.width);
  node.dash(stroke.dash ?? []);
}

/**
 * P2-S3: draw the element's outer shadow on canvas.
 *
 * Until this landed the `shadow` field only existed in the exported pptx and the property panel —
 * the editing canvas, thumbnails and PNG export never painted it, so "what you see" and "what you
 * get" disagreed. Konva needs the props on the painted child shape (a Group has no shadow), hence
 * the per-branch calls below.
 */
function applyShadow(node: Konva.Shape, shadow: ShadowStyle | undefined, fromStroke = false): void {
  const props = outerShadowProps(shadow, { fromStroke });
  node.setAttrs(props ?? NO_SHADOW_PROPS);
}

/**
 * P2-S3.1: glow is drawn as a **duplicate behind** the real shape.
 *
 * Konva has one shadow slot per node, so a glow and an outer shadow cannot live on the same shape.
 * The clone carries the halo (zero-offset shadow) and stays non-listening: it is paint, not a
 * click target, and must not double up hit testing or the transformer.
 */
/**
 * P2-S3.2: soft edge = cache the node and blur it.
 *
 * Konva has nothing like `a:softEdge`, so the silhouette is rasterised (`cache()`) and pushed
 * through the blur filter. Consequences the caller must respect:
 * - the cache is baked at the current size, so any geometry change needs a re-cache → elements with
 *   a soft edge never take the fast property path (`sync.ts`);
 * - caching is expensive, so it only happens when the radius is > 0.
 */
/** 图片是否需要位图级调整（亮度 / 对比度），用 0.01 容差避免浮点噪声触发一次多余 cache */
function hasImageAdjust(adjust: ImageElement['adjust']): boolean {
  if (!adjust) return false;
  return Math.abs(adjust.brightness ?? 0) > 0.01 || Math.abs(adjust.contrast ?? 0) > 0.01;
}

/**
 * 图片的位图级效果（软边缘 + 亮度 + 对比度）统一在这里 cache 一次。
 *
 * Konva 的 filter 只有经过 `cache()` 才生效，而 `filters([...])` 是整体覆盖：
 * 先 applySoftEdge 再设亮度，软边缘就被丢掉——所以必须合并成一个 filters 数组。
 */
function refreshImageRaster(node: Konva.Image, element: ImageElement): void {
  node.clearCache();
  const radius = softEdgeRadius(element.softEdge);
  const filters: NonNullable<Konva.ImageConfig['filters']> = [];
  if (radius > 0) {
    filters.push(Konva.Filters.Blur);
    node.blurRadius(radius);
  }
  if (Math.abs(element.adjust?.brightness ?? 0) > 0.01) filters.push(Konva.Filters.Brighten);
  if (Math.abs(element.adjust?.contrast ?? 0) > 0.01) filters.push(Konva.Filters.Contrast);
  if (filters.length === 0) return;
  node.filters(filters);
  // 模型是 -100~100 的百分比；Konva 的 Brighten 是 -1~1、Contrast 是 -100~100
  node.brightness((element.adjust?.brightness ?? 0) / 100);
  node.contrast(element.adjust?.contrast ?? 0);
  node.cache({ pixelRatio: 1, offset: Math.max(1, Math.ceil(radius)) });
}

function applySoftEdge(node: Konva.Shape, softEdge: SoftEdgeStyle | undefined): void {
  const radius = softEdgeRadius(softEdge);
  if (radius <= 0) return;
  node.filters([Konva.Filters.Blur]);
  node.blurRadius(radius);
  // Padding covers the blurred tail, otherwise the fade is clipped at the element bounds
  node.cache({ pixelRatio: 1, offset: Math.ceil(radius) });
}

function addGlow(
  group: Konva.Group,
  source: Konva.Shape,
  glow: GlowStyle | undefined,
  fromStroke = false,
): void {
  const props = glowShadowProps(glow, { fromStroke });
  if (!props) return;
  const halo = source.clone({ listening: false }) as Konva.Shape;
  halo.setAttrs(props);
  halo.listening(false);
  group.add(halo);
}

/**
 * P2-S3.3: inner shadow painted as an overlay on top of the silhouette.
 *
 * Konva's shadow slot can only paint outside a shape, so the overlay is assembled from three layers
 * inside a **cached** group (see `innerShadowPaint` for the layer-by-layer reasoning):
 * plate → `destination-in` silhouette → `destination-out` blurred, offset silhouette.
 *
 * The **eroder** carries the blur, not the overlay: blurring the subtraction result loses the whole
 * effect at zero offset (`A − A = ∅`), while PowerPoint paints a soft ring in that case — that is
 * exactly what `A − blur(A)` produces.
 *
 * The cache is not optional: `destination-out` on an uncached node would punch a hole through every
 * element painted underneath it. For the same reason the overlay never takes the fast property path
 * (`sync.ts`), and the group must stay `listening:false` — it is paint, not a hit target.
 */
function addInnerShadow(
  group: Konva.Group,
  silhouette: Konva.Shape,
  inner: InnerShadowStyle | undefined,
  size: { width: number; height: number },
): void {
  const paint = innerShadowPaint(inner);
  if (!paint) return;
  const { width, height } = size;
  if (!(width > 0 && height > 0)) return;

  /** Crisp copy of the silhouette: same geometry, no stroke / shadow / filters / own effects */
  const silhouetteCopy = (extra: Konva.ShapeConfig): Konva.Shape =>
    silhouette.clone({
      listening: false,
      strokeEnabled: false,
      shadowEnabled: false,
      filters: [],
      opacity: 1,
      ...extra,
    }) as Konva.Shape;

  const overlay = new Konva.Group({ name: 'innerShadow', listening: false, width, height });
  overlay.add(
    new Konva.Rect({
      x: 0,
      y: 0,
      width,
      height,
      fill: paint.color,
      opacity: paint.opacity,
      listening: false,
    }),
  );
  // Keep only the part of the plate that lies inside the silhouette
  overlay.add(silhouetteCopy({ globalCompositeOperation: 'destination-in' }));
  // Then erase an offset copy: what survives is the band along the edge opposite the offset
  const eroder = silhouetteCopy({
    x: paint.offsetX,
    y: paint.offsetY,
    globalCompositeOperation: 'destination-out',
  });
  if (paint.blur > 0) {
    eroder.filters([Konva.Filters.Blur]);
    eroder.blurRadius(paint.blur);
    // A cached shape clips the blurred tail at its own bounds, so the padding is mandatory here
    eroder.cache({ pixelRatio: 1, offset: paint.cacheOffset });
  }
  overlay.add(eroder);

  // Isolates the composite operations above from everything painted before it on the layer
  overlay.cache({ pixelRatio: 1 });
  group.add(overlay);
}

/** Text body → Konva.Group (split into fragments per run, preserving mixed styles) */
export function createTextNodes(
  body: TextBody,
  width: number,
  height: number,
  spellcheck = false,
): Konva.Group {
  // Named so the whole group can be hidden during inline editing: the text is then rendered exclusively by
  // the DOM textarea, and drawing another copy on the canvas would double it (see startEditing / closeEditor in SlideCanvas).
  const group = new Konva.Group({ name: 'text', listening: false });

  // Only normAutofit/spAutoFit shrink to fit; a:noAutofit must overflow the shape instead of being
  // silently squeezed inside (the canvas is not clipped to the box, so the overflow stays visible).
  const fit = fitTextBody(body, { width, height });
  const layout = fit.layout;
  if (fit.squash < 1) group.scaleY(fit.squash);
  for (const line of layout.lines) {
    for (const segment of line.segments) {
      if (!segment.text) continue;
      const style = segment.style ?? {};
      if (style.highlight) {
        // a:highlight is a run-level background; Konva.Text has no such slot, so paint a plate under
        // the glyphs sized like the text block (the box itself spans the full line height)
        group.add(
          new Konva.Rect({
            x: segment.x,
            y: segment.y + segment.height / 2 - (style.size ?? DEFAULT_SIZE) * 0.62,
            width: segment.width,
            height: (style.size ?? DEFAULT_SIZE) * 1.24,
            fill: style.highlight,
            listening: false,
            perfectDrawEnabled: false,
          }),
        );
      }
      const text = new Konva.Text({
        text: segment.text,
        x: segment.x,
        y: segment.y,
        // Deliberately no `width`: the fragment is already one laid-out line, and a fixed width makes
        // Konva re-wrap it — with `wrap: 'none'` its ellipsis branch then cuts the tail of the text.
        height: segment.height,
        fontSize: style.size ?? DEFAULT_SIZE,
        fontFamily: style.font || DEFAULT_FONT,
        fontStyle: style.italic ? 'italic' : 'normal',
        fontVariant: style.bold ? 'bold' : 'normal',
        letterSpacing: letterSpacingPx(style),
        fill: style.color ?? '#000000',
        textDecoration:
          style.underline && style.strike
            ? 'underline line-through'
            : style.underline
              ? 'underline'
              : style.strike
                ? 'line-through'
                : '',
        lineHeight: 1,
        verticalAlign: 'middle',
        wrap: 'none',
        listening: false,
        perfectDrawEnabled: false,
      });
      group.add(text);
      if (spellcheck) addSpellWaves(group, text, segment.text);
    }
  }
  return group;
}

/**
 * M2-8：在文本段内给可疑词画波浪线。
 *
 * Konva.Text 只能整段设置下划线，无法标记子串，所以按字符宽度量出每个词的偏移，
 * 再用一个轻量 Shape 画 2px 幅度的波。测量走 `measureSize`，与 Konva 自己的排版一致。
 */
function addSpellWaves(group: Konva.Group, node: Konva.Text, text: string): void {
  const issues = findSpellingIssues(text);
  if (issues.length === 0) return;
  const baseline = node.y() + node.height() - 1;

  for (const issue of issues) {
    const offset = node.measureSize(text.slice(0, issue.start)).width;
    const width = node.measureSize(text.slice(0, issue.end)).width - offset;
    if (width <= 0) continue;
    group.add(
      new Konva.Shape({
        x: node.x() + offset,
        y: baseline,
        width,
        height: 4,
        listening: false,
        perfectDrawEnabled: false,
        // 波浪线不随缩放变粗，否则放大后像一条红线
        strokeScaleEnabled: false,
        stroke: '#DC2626',
        strokeWidth: 1,
        sceneFunc: (context, shape) => {
          const waveWidth = shape.width();
          context.beginPath();
          context.moveTo(0, 2);
          for (let x = 0; x <= waveWidth; x += 2) {
            context.lineTo(x, 2 + Math.sin(x / 1.6) * 1.4);
          }
          context.strokeShape(shape);
        },
      }),
    );
  }
}

function createShapeNode(element: ShapeElement): Konva.Shape {
  // Explicit custom geometry wins over prst: re-deriving it would redraw a hand-drawn path
  // as a rectangle. The commands are normalized, so they are scaled to the element box here.
  if (hasCustomGeometry(element.geom) && element.geom.custGeom) {
    return new Konva.Path({
      data: commandsToSvg(scaleCommands(element.geom.custGeom, element.width, element.height)),
    });
  }
  // `prst` + `adj` is authoritative: the stored points/radius are only a fallback for
  // documents written before adjustment values existed.
  const geom = resolvePresetGeometry(element.geom.prst, element.geom.adj);
  if (geom.kind === 'ellipse') {
    return new Konva.Ellipse({
      x: element.width / 2,
      y: element.height / 2,
      radiusX: element.width / 2,
      radiusY: element.height / 2,
    });
  }
  if (geom.kind === 'star') {
    const points = /\d+$/.exec(geom.prst)?.[0];
    return new Konva.Star({
      x: element.width / 2,
      y: element.height / 2,
      numPoints: Number(points ?? 5),
      innerRadius: (Math.min(element.width, element.height) / 2) * (geom.innerRatio ?? 0.4),
      outerRadius: Math.min(element.width, element.height) / 2,
    });
  }
  if (geom.kind === 'polygon' && geom.points) {
    const flat = geom.points.map((value, index) =>
      index % 2 === 0 ? value * element.width : value * element.height,
    );
    return new Konva.Line({ points: flat, closed: true });
  }
  if (geom.kind === 'path' && geom.path) {
    return new Konva.Path({ data: geom.path });
  }
  return new Konva.Rect({
    width: element.width,
    height: element.height,
    cornerRadius: (geom.radius ?? 0) * Math.min(element.width, element.height),
  });
}

/**
 * Draw an arrow head/tail for a polyline.
 * `atEnd=false` uses the first segment, `atEnd=true` uses the last one.
 */
function addArrowHead(
  group: Konva.Group,
  kind: LineElement['head'],
  points: number[],
  color: string,
  strokeWidth: number,
  atEnd: boolean,
): void {
  if (!kind || kind === 'none' || points.length < 4) return;
  const count = points.length;
  const tipX = atEnd ? points[count - 2] : points[0];
  const tipY = atEnd ? points[count - 1] : points[1];
  const fromX = atEnd ? points[count - 4] : points[2];
  const fromY = atEnd ? points[count - 3] : points[3];
  const dx = tipX - fromX;
  const dy = tipY - fromY;
  const length = Math.hypot(dx, dy);
  if (length < 1) return;

  const size = Math.max(7, strokeWidth * 4.5);
  const ux = dx / length;
  const uy = dy / length;
  const backX = tipX - ux * size;
  const backY = tipY - uy * size;
  const half = size * 0.45;
  const leftX = backX - uy * half;
  const leftY = backY + ux * half;
  const rightX = backX + uy * half;
  const rightY = backY - ux * half;

  if (kind === 'oval') {
    group.add(
      new Konva.Circle({
        x: tipX - ux * (size / 2),
        y: tipY - uy * (size / 2),
        radius: size / 2,
        fill: color,
        listening: false,
      }),
    );
    return;
  }

  let arrowPoints: number[];
  if (kind === 'diamond') {
    arrowPoints = [
      tipX,
      tipY,
      backX + uy * half,
      backY - ux * half,
      backX - ux * size * 0.6,
      backY - uy * size * 0.6,
      backX - uy * half,
      backY + ux * half,
    ];
  } else if (kind === 'triangle') {
    arrowPoints = [tipX, tipY, leftX, leftY, rightX, rightY];
  } else {
    // arrow / stealth: concave back notch
    const notch = kind === 'stealth' ? 0.55 : 0.3;
    arrowPoints = [
      tipX,
      tipY,
      leftX,
      leftY,
      backX - ux * size * notch,
      backY - uy * size * notch,
      rightX,
      rightY,
    ];
  }
  group.add(
    new Konva.Line({
      points: arrowPoints,
      closed: true,
      fill: color,
      stroke: color,
      strokeWidth: 0.5,
      listening: false,
    }),
  );
}

/**
 * Live-update a shape node after an adjustment handle drag, without rebuilding the layer.
 * The kind never changes during a handle drag, so mutating the existing node is safe.
 */
export function reshapeShapeNode(
  node: Konva.Shape,
  element: ShapeElement,
  geom: ShapeGeometry,
): void {
  if (geom.kind === 'polygon' && geom.points && node instanceof Konva.Line) {
    node.points(
      geom.points.map((value, index) =>
        index % 2 === 0 ? value * element.width : value * element.height,
      ),
    );
    node.closed(true);
    return;
  }
  if (geom.kind === 'star' && node instanceof Konva.Star) {
    node.innerRadius((Math.min(element.width, element.height) / 2) * (geom.innerRatio ?? 0.4));
    node.outerRadius(Math.min(element.width, element.height) / 2);
    return;
  }
  if (geom.kind === 'rect' && node instanceof Konva.Rect) {
    node.cornerRadius((geom.radius ?? 0) * Math.min(element.width, element.height));
  }
}

/**
 * Table rendering.
 *
 * cell.colSpan / rowSpan must be honored: the early implementation indexed colWidths[rowHeights] by row/column
 * only, so merged cells were drawn offset or hollow (while export was correct), making the screen and the file disagree.
 * An occupancy matrix skips covered cells and accumulates width/height across colspans and rowspans.
 */
function createTableNode(element: TableElement): Konva.Group {
  const group = new Konva.Group({ listening: true });
  const { rows, colWidths, rowHeights } = element;
  const spec = tableStyleOf(element.style);
  const colCount = Math.max(colWidths.length, ...rows.map((row) => row.length), 1);
  const fallbackWidth = element.width / colCount;
  const fallbackHeight = element.height / Math.max(1, rows.length);

  /** Accumulated width of the first n columns (grid column number, not array index) */
  const widthBefore = (gridCol: number): number => {
    let total = 0;
    for (let c = 0; c < gridCol; c += 1) total += colWidths[c] ?? fallbackWidth;
    return total;
  };

  // 每格的网格列号由跨列与 hMerge 共同决定（见 tableGridColumns）：不能直接用数组下标，
  // 也不能让 hMerge 占位格再占一列
  const gridStarts = tableGridColumns(rows);

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    let y = 0;
    for (let r = 0; r < rowIndex; r += 1) y += rowHeights[r] ?? fallbackHeight;

    for (let arrayIndex = 0; arrayIndex < rows[rowIndex].length; arrayIndex += 1) {
      const cell = rows[rowIndex][arrayIndex];
      const colSpan = Math.max(1, cell.colSpan ?? 1);
      const rowSpan = Math.max(1, cell.rowSpan ?? 1);
      const gridCol = gridStarts[rowIndex]?.[arrayIndex] ?? 0;
      const x = widthBefore(gridCol);
      let width = 0;
      for (let c = gridCol; c < gridCol + colSpan; c += 1) {
        width += colWidths[c] ?? fallbackWidth;
      }
      let height = 0;
      for (let r = rowIndex; r < rowIndex + rowSpan; r += 1) {
        height += rowHeights[r] ?? fallbackHeight;
      }
      // The hit marker uses the "array index": the store's patchTableCell / activeCell operate on array slots
      const colIndex = arrayIndex;

      // Covered cells are not drawn
      if (cell.covered) continue;

      const isHeader = element.headerRow && rowIndex === 0;
      const isBanded = element.bandRow && rowIndex % 2 === 1;
      const fill =
        cell.fill ?? (isHeader ? spec.headerFill : isBanded ? spec.bandFill : spec.bodyFill);
      const rect = new Konva.Rect({
        x,
        y,
        width,
        height,
        fill,
        // 边框逐边画：任一条边可以被显式关掉，统一 stroke 表达不了
        // Cells are clickable: the property panel needs the active cell to edit its text
        name: 'cell',
        listening: true,
      });
      rect.setAttr('cellRow', rowIndex);
      rect.setAttr('cellCol', colIndex);
      group.add(rect);

      const edges = [
        { side: 'top', points: [x, y, x + width, y] },
        { side: 'right', points: [x + width, y, x + width, y + height] },
        { side: 'bottom', points: [x, y + height, x + width, y + height] },
        { side: 'left', points: [x, y, x, y + height] },
      ] as const;
      for (const edge of edges) {
        const color = edgeColorOf(element, cell, edge.side);
        if (!color) continue;
        group.add(
          new Konva.Line({
            points: [...edge.points],
            stroke: color,
            strokeWidth: 1,
            listening: false,
            perfectDrawEnabled: false,
          }),
        );
      }

      if (cell.runs && cell.runs.length > 0) {
        // 混排富文本（M6-1）：单元格级的 color/bold/size 作为缺省值补到没有显式样式的 run 上，
        // 复用正文本的排版（换行、对齐、垂直居中、高亮、下划线都在那里实现）
        const pad = 4;
        const fallbackColor = cell.color ?? (isHeader ? spec.headerColor : spec.bodyColor);
        // 不拿 cell.bold 兜底：它来自首 run，混排单元格里会把"第一个词加粗"扩散到整格（M6-1）
        const fallbackBold = isHeader && spec.headerBold ? true : undefined;
        const body: TextBody = {
          paragraphs: [
            {
              runs: cell.runs.map((run) => ({
                text: run.text,
                style: {
                  ...run.style,
                  size: run.style?.size ?? cell.size ?? 14,
                  color: run.style?.color ?? fallbackColor,
                  bold: run.style?.bold ?? fallbackBold,
                },
              })),
              align: cell.align ?? 'left',
            },
          ],
          anchor: cell.valign ?? 'middle',
          wrap: true,
          margins: { left: pad, top: pad, right: pad, bottom: pad },
        };
        const nodes = createTextNodes(body, width, height);
        nodes.position({ x, y });
        group.add(nodes);
      } else if (cell.text) {
        const pad = 4;
        const text = new Konva.Text({
          x: x + pad,
          y: y + pad,
          width: width - pad * 2,
          height: height - pad * 2,
          text: cell.text,
          fontSize: cell.size ?? 14,
          fontFamily: DEFAULT_FONT,
          // 样式决定首行是否加粗；单元格显式设置优先
          fontStyle: (cell.bold ?? (isHeader && spec.headerBold)) ? 'bold' : 'normal',
          fill: cell.color ?? (isHeader ? spec.headerColor : spec.bodyColor),
          align: cell.align ?? 'left',
          verticalAlign: cell.valign ?? 'middle',
          wrap: 'word',
          listening: false,
          perfectDrawEnabled: false,
        });
        group.add(text);
      }
    }
  }
  return group;
}

/** Element → Konva.Group (with all child shapes) */
/**
 * 视频 / 音频占位（M2-1）。
 *
 * 画布不解码媒体（`<video>` 无法进 Konva），只画一个"看得出是什么"的卡片：
 * 视频用深色底 + 播放三角（有封面图就铺封面），音频用浅色条 + 音符 + 文件名。
 * 卡片上的播放三角带 `mediaPlay` 名字：点击由交互层翻译成"试听"，真正的播放交给 DOM 播放器。
 */
function addMediaPlaceholder(
  group: Konva.Group,
  element: VideoElement | AudioElement,
  ctx: RenderContext,
): void {
  const width = Math.max(1, element.width);
  const height = Math.max(1, element.height);
  const asset = ctx.media[element.mediaId];
  const label = element.name?.trim() || asset?.mime || element.type;
  /** 有字节（或外链 URL）才画可点的播放按钮；纯占位卡片不要给出点了没反应的控件 */
  const playable = Boolean(asset && (asset.bytes || asset.url));

  if (element.type === 'video') {
    group.add(new Konva.Rect({ width, height, fill: '#0F172A', cornerRadius: 4 }));
    const poster = element.posterMediaId ? ctx.media[element.posterMediaId] : undefined;
    if (poster) {
      const posterNode = new Konva.Image({
        width,
        height,
        image: undefined,
        cornerRadius: 4,
        opacity: 0.9,
      });
      // The cover frame can arrive after the card is built (worker import never blocks on decoding)
      posterNode.image(
        acquireImage(poster, (decoded) => {
          if (decoded) posterNode.image(decoded);
          ctx.onImageReady();
        }),
      );
      group.add(posterNode);
    }
    const radius = Math.min(width, height) * 0.16;
    group.add(
      new Konva.Circle({
        name: 'mediaPlay',
        x: width / 2,
        y: height / 2,
        radius,
        fill: 'rgba(15,23,42,0.55)',
        stroke: '#FFFFFF',
        strokeWidth: 1.5,
      }),
      new Konva.Line({
        name: 'mediaPlay',
        points: [
          width / 2 - radius * 0.28,
          height / 2 - radius * 0.45,
          width / 2 + radius * 0.45,
          height / 2,
          width / 2 - radius * 0.28,
          height / 2 + radius * 0.45,
        ],
        closed: true,
        fill: '#FFFFFF',
      }),
    );
    group.add(
      new Konva.Text({
        x: 8,
        y: height - 20,
        width: width - 16,
        text: label,
        fontSize: 11,
        fontFamily: DEFAULT_FONT,
        fill: '#E2E8F0',
        wrap: 'none',
        ellipsis: true,
        listening: false,
      }),
    );
  } else {
    group.add(
      new Konva.Rect({
        width,
        height,
        fill: '#F1F5F9',
        stroke: '#CBD5E1',
        strokeWidth: 1,
        cornerRadius: 6,
      }),
    );
    if (playable) {
      // 可播放：左边画一个圆形播放按钮，点击由交互层翻译成"试听"
      const radius = Math.max(3, Math.min(12, height / 2 - 6));
      const cx = 8 + radius;
      const cy = height / 2;
      const labelX = cx + radius + 7;
      group.add(
        new Konva.Circle({
          name: 'mediaPlay',
          x: cx,
          y: cy,
          radius,
          fill: '#475569',
          stroke: '#FFFFFF',
          strokeWidth: 1,
        }),
        new Konva.Line({
          name: 'mediaPlay',
          points: [
            cx - radius * 0.28,
            cy - radius * 0.5,
            cx + radius * 0.5,
            cy,
            cx - radius * 0.28,
            cy + radius * 0.5,
          ],
          closed: true,
          fill: '#FFFFFF',
        }),
        new Konva.Text({
          x: labelX,
          y: height / 2 - 8,
          width: Math.max(1, width - labelX - 6),
          text: `♪ ${label}`,
          fontSize: 12,
          fontFamily: DEFAULT_FONT,
          fill: '#334155',
          wrap: 'none',
          ellipsis: true,
          listening: false,
        }),
      );
    } else {
      group.add(
        new Konva.Text({
          x: 10,
          y: height / 2 - 12,
          text: '♪',
          fontSize: 20,
          fontFamily: DEFAULT_FONT,
          fill: '#475569',
          listening: false,
        }),
        new Konva.Text({
          x: 34,
          y: height / 2 - 8,
          width: width - 44,
          text: label,
          fontSize: 12,
          fontFamily: DEFAULT_FONT,
          fill: '#334155',
          wrap: 'none',
          ellipsis: true,
          listening: false,
        }),
      );
    }
  }
  group.setAttr('mediaId', element.mediaId);
}

/**
 * Flip the content **inside** the element box.
 *
 * Konva mirrors around the node origin, so `scaleX: -1` alone drew the shape to the left of its
 * x (a flipped picture landed on top of its neighbour). PowerPoint keeps the bounding box and
 * mirrors within it, which is exactly what the matching offset does.
 */
export { flipAttrs };

export function createElementNode(element: SlideElement, ctx: RenderContext): Konva.Group {
  const group = new Konva.Group({
    id: element.id,
    name: 'element',
    x: element.x,
    y: element.y,
    // Record the element box size: Transformer and transformend read node.width()/height()
    // to compute the landing size; unset, a Group reports 0 and a rotated element collapses to nothing.
    width: element.width,
    height: element.height,
    rotation: element.rotation ?? 0,
    ...flipAttrs(element),
    opacity: element.opacity ?? 1,
    listening: true,
    draggable: !element.locked,
    dragDistance: 3,
  });
  group.setAttr('elType', element.type);
  // The lock flag lives on the node: hit testing and rubber-band selection in pointer.ts read it to skip elements
  group.setAttr('elLocked', Boolean(element.locked));

  switch (element.type) {
    case 'text': {
      // A text box with no fill needs a transparent hit area, otherwise only the glyphs are clickable (and text is
      // listening:false), so the whole box can't be selected or dragged. A transparent fill still counts in the hit canvas.
      const hit = new Konva.Rect({
        width: element.width,
        height: element.height,
        fill: 'rgba(0,0,0,0)',
        listening: true,
      });
      group.add(hit);
      if (element.fill && element.fill.type !== 'none') {
        const bg = new Konva.Rect({
          width: element.width,
          height: element.height,
          cornerRadius: element.cornerRadius ?? 0,
          name: 'textBg',
        });
        // Same paint path as shapes: solid / gradient / pattern / picture all work on a text box
        applyFill(bg, element.fill, element.width, element.height, ctx.media, ctx.onImageReady);
        applyStroke(bg, element.stroke);
        applySoftEdge(bg, element.softEdge);
        addGlow(group, bg, element.glow);
        applyShadow(bg, element.shadow);
        group.add(bg);
        addInnerShadow(group, bg, element.innerShadow, element);
      }
      group.add(createTextNodes(element.body, element.width, element.height, ctx.spellcheck));
      break;
    }
    case 'shape': {
      const shape = createShapeNode(element);
      shape.name('shapeBody');
      applyFill(shape, element.fill, element.width, element.height, ctx.media, ctx.onImageReady);
      applyStroke(shape, element.stroke);
      applySoftEdge(shape, element.softEdge);
      addGlow(group, shape, element.glow);
      applyShadow(shape, element.shadow);
      group.add(shape);
      // Clipped to the body, so it must sit above the fill but below the shape's own text
      addInnerShadow(group, shape, element.innerShadow, element);
      if (element.body)
        group.add(createTextNodes(element.body, element.width, element.height, ctx.spellcheck));
      break;
    }
    case 'image': {
      const asset = ctx.media[element.mediaId];
      const softEdge = element.softEdge;
      const crop = element.crop;
      // The node is built before the bitmap is requested so the ready-callback can re-cache it: a
      // soft edge caches a raster, and a cache taken before decoding would stay a placeholder.
      const node = new Konva.Image({
        width: element.width,
        height: element.height,
        image: undefined,
        cornerRadius: element.cornerRadius ?? 0,
        listening: true,
      });
      if (asset) {
        node.image(
          acquireImage(asset, (decoded) => {
            // The bitmap was decoded after this node was built: attach it before re-caching, or the
            // raster would be taken from an empty image (worker import decodes off the main thread)
            if (decoded) node.image(decoded);
            if (hasImageAdjust(element.adjust) || softEdgeRadius(softEdge) > 0) {
              refreshImageRaster(node, element);
            }
            ctx.onImageReady();
          }),
        );
      }
      if (crop && asset) {
        node.crop({
          x: asset.width * crop.left,
          y: asset.height * crop.top,
          width: asset.width * (1 - crop.left - crop.right),
          height: asset.height * (1 - crop.top - crop.bottom),
        });
      }
      node.setAttr('mediaId', element.mediaId);
      applyStroke(node, element.stroke);
      // 亮度/对比度与软边缘共用同一次 cache：分开调用会让后一个 filters 覆盖前一个
      if (hasImageAdjust(element.adjust)) refreshImageRaster(node, element);
      else applySoftEdge(node, softEdge);
      addGlow(group, node, element.glow);
      applyShadow(node, element.shadow);
      group.add(node);
      // The bitmap may not be decoded yet, so an inner shadow uses the element box as its silhouette
      // (instead of a clone of the Image node, which would be empty until `onImageReady`)
      addInnerShadow(
        group,
        new Konva.Rect({
          width: element.width,
          height: element.height,
          cornerRadius: element.cornerRadius ?? 0,
          fill: '#000000',
        }),
        element.innerShadow,
        element,
      );
      // 裁剪为形状（M2-2）：裁在元素容器上，阴影 / 光晕跟着形状轮廓走（与 PowerPoint 一致）
      if (element.clipShape) {
        const points = clipPolygonOf(element.clipShape, element.width, element.height);
        if (points && points.length >= 3) {
          group.clipFunc((context) => {
            context.beginPath();
            context.moveTo(points[0][0], points[0][1]);
            for (const point of points.slice(1)) context.lineTo(point[0], point[1]);
            context.closePath();
            context.clip();
          });
        }
      }
      break;
    }
    case 'line': {
      const line = new Konva.Line({
        points: element.points,
        stroke: element.stroke?.color ?? '#000000',
        strokeWidth: element.stroke?.width ?? 1,
        dash: element.stroke?.dash ?? [],
        lineCap: 'round',
        hitStrokeWidth: Math.max(8, element.stroke?.width ?? 1),
      });
      line.name('lineBody');
      applySoftEdge(line, element.softEdge);
      // 线条没有填充：Konva 只从描边取阴影/光晕，必须显式打开 fromStroke
      addGlow(group, line, element.glow, true);
      applyShadow(line, element.shadow, true);
      group.add(line);
      // Keep the binding on the node so pointer.ts can make connectors follow a dragged shape
      // without a store round-trip (the store path would rebuild the node mid-drag).
      group.setAttrs({
        cxnStartId: element.startCxn?.shapeId ?? '',
        cxnEndId: element.endCxn?.shapeId ?? '',
        cxnStartSite: element.startCxn?.site ?? 0,
        cxnEndSite: element.endCxn?.site ?? 0,
        cxnStartOffset: element.startCxn?.offset ?? 0.5,
        cxnEndOffset: element.endCxn?.offset ?? 0.5,
        cxnRoute: element.route ?? 'straight',
      });
      const color = element.stroke?.color ?? '#000000';
      const width = element.stroke?.width ?? 1;
      addArrowHead(group, element.head, element.points, color, width, false);
      addArrowHead(group, element.tail, element.points, color, width, true);
      break;
    }
    case 'table': {
      group.add(createTableNode(element));
      break;
    }
    case 'group': {
      // Child coordinates are relative to the group origin (see the GroupElement comment), so they attach
      // directly to the already-positioned Group. Children listen only while the group is entered;
      // otherwise the group is selected as a whole (PowerPoint semantics).
      const entered = ctx.enteredGroups?.includes(element.id) ?? false;
      for (const child of element.children) {
        const node = createElementNode(child, ctx);
        // A nested group stays clickable even when it isn't entered, so double-click can enter it
        node.listening(entered || child.type === 'group');
        group.add(node);
      }
      if (!entered) {
        // Transparent rect keeps the group clickable/draggable/selectable as one object
        group.add(
          new Konva.Rect({
            width: element.width,
            height: element.height,
            fill: 'rgba(0,0,0,0)',
            listening: true,
          }),
        );
      }
      break;
    }
    case 'chart': {
      // Transparent hit area: chart nodes are listening:false but the box must still be selectable/draggable
      const hit = new Konva.Rect({
        width: element.width,
        height: element.height,
        fill: 'rgba(0,0,0,0)',
        listening: true,
      });
      group.add(hit);
      group.add(createChartNode(element));
      break;
    }
    case 'formula': {
      const hit = new Konva.Rect({
        width: element.width,
        height: element.height,
        fill: 'rgba(0,0,0,0)',
        listening: true,
      });
      group.add(hit);
      group.add(createFormulaNode(element));
      break;
    }
    case 'icon': {
      const hit = new Konva.Rect({
        width: element.width,
        height: element.height,
        fill: 'rgba(0,0,0,0)',
        listening: true,
      });
      group.add(hit);
      group.add(createIconNode(element));
      break;
    }
    case 'placeholder': {
      const rect = new Konva.Rect({
        width: element.width,
        height: element.height,
        fill: '#F1F5F9',
        stroke: '#94A3B8',
        strokeWidth: 1,
        dash: [6, 4],
      });
      group.add(rect);
      const label = new Konva.Text({
        width: element.width,
        height: element.height,
        text: element.label,
        fontSize: 14,
        fontFamily: DEFAULT_FONT,
        fill: '#64748B',
        align: 'center',
        verticalAlign: 'middle',
        wrap: 'word',
        listening: false,
      });
      group.add(label);
      break;
    }
    case 'video':
    case 'audio':
      // 画布不解码媒体，只画可识别的卡片；点卡片上的播放按钮会由页面挂 DOM 播放器试听（M2-1）
      addMediaPlaceholder(group, element, ctx);
      break;
  }
  return group;
}

/** Whether the element type changed (a change requires rebuilding the node) */
export function sameKind(node: Konva.Node, element: SlideElement): boolean {
  return node.getAttr('elType') === element.type;
}

/** Update geometry/visual properties only (fast path when the element type is unchanged) */
export function patchElementNode(
  node: Konva.Group,
  element: SlideElement,
  ctx: RenderContext,
): void {
  node.setAttrs({
    id: element.id,
    x: element.x,
    y: element.y,
    width: element.width,
    height: element.height,
    rotation: element.rotation ?? 0,
    ...flipAttrs(element),
    opacity: element.opacity ?? 1,
  });
  if (element.type === 'image') {
    const imageNode = node.findOne('Image') as Konva.Image | undefined;
    const asset = ctx.media[element.mediaId];
    if (imageNode && asset) {
      const image = acquireImage(asset, (decoded) => {
        if (decoded) imageNode.image(decoded);
        ctx.onImageReady();
      });
      if (image && imageNode.image() !== image) imageNode.image(image);
      imageNode.width(element.width);
      imageNode.height(element.height);
      // Images take the property fast path; corner radius and crop must be synced here or they won't refresh
      imageNode.cornerRadius(element.cornerRadius ?? 0);
      applyShadow(imageNode, element.shadow);
      const crop = element.crop;
      if (crop) {
        imageNode.crop({
          x: asset.width * crop.left,
          y: asset.height * crop.top,
          width: asset.width * (1 - crop.left - crop.right),
          height: asset.height * (1 - crop.top - crop.bottom),
        });
      } else {
        imageNode.crop({ x: 0, y: 0, width: 0, height: 0 });
      }
    }
  } else if (element.type === 'line') {
    const lineNode = node.findOne('Line') as Konva.Line | undefined;
    if (lineNode) {
      lineNode.points(element.points);
      lineNode.stroke(element.stroke?.color ?? '#000000');
      lineNode.strokeWidth(element.stroke?.width ?? 1);
      applyShadow(lineNode, element.shadow, true);
      // Live drag-follow reads these, so a re-bound connector must refresh them here too
      node.setAttrs({
        cxnStartId: element.startCxn?.shapeId ?? '',
        cxnEndId: element.endCxn?.shapeId ?? '',
        cxnStartSite: element.startCxn?.site ?? 0,
        cxnEndSite: element.endCxn?.site ?? 0,
        cxnStartOffset: element.startCxn?.offset ?? 0.5,
        cxnEndOffset: element.endCxn?.offset ?? 0.5,
        cxnRoute: element.route ?? 'straight',
      });
    }
  }
}

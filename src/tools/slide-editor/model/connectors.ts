import type { ConnectorEnd, LineElement, SlideElement } from './types';

/**
 * Connector geometry.
 *
 * A bound endpoint follows a shape's connection site; a free endpoint keeps its absolute
 * position. The line element stores a normalized bounding box plus `points` relative to it,
 * which is what Konva and the transformer expect.
 */

/** Connection sites, clockwise from the top edge. 0/2/4/6 are edge midpoints, odd values corners. */
export const CONNECTOR_SITES: { x: number; y: number }[] = [
  { x: 0.5, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 0.5 },
  { x: 1, y: 1 },
  { x: 0.5, y: 1 },
  { x: 0, y: 1 },
  { x: 0, y: 0.5 },
  { x: 0, y: 0 },
];

export interface ConnectorSiteHit {
  shapeId: string;
  site: number;
  x: number;
  y: number;
  distance: number;
}

/**
 * DrawingML preset connection sites.
 *
 * PowerPoint numbers the rectangle family clockwise from the top edge: 0 = top, 1 = left,
 * 2 = bottom, 3 = right (edge midpoints). The model lists sites clockwise from the top edge too
 * but inserts the four corners (0 top, 1 top-right, 2 right, 3 bottom-right …), so an imported
 * `a:stCxn/@idx` must be translated — reading it verbatim attached connectors to corners, e.g.
 * idx 3 (right) landed on the bottom-right corner and idx 1 (left) on the top-right one.
 */
const OOXML_SITE_TO_MODEL = [0, 6, 4, 2];

/** Preset site index (0–3) → model site index; unknown counts fall back to the rectangle order */
export function siteFromOoxml(idx: number | undefined): number {
  if (idx === undefined) return 0;
  return OOXML_SITE_TO_MODEL[((idx % 4) + 4) % 4];
}

/** Model site index → preset site index (corner sites collapse onto the following edge midpoint) */
export function siteToOoxml(site: number | undefined): number {
  const modelSite = (((site ?? 0) % 8) + 8) % 8;
  // 0 top → 0, 2 right → 3, 4 bottom → 2, 6 left → 1; corners take the next clockwise edge
  return [0, 3, 3, 2, 2, 1, 1, 0][modelSite];
}

export function connectorSitePoint(
  element: SlideElement,
  site: number | undefined,
  offset?: number,
): { x: number; y: number } {
  return sitePointInBox(element, site, offset);
}

/** A box the site point is evaluated against (element or live Konva node) */
export interface ConnectorBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Point of a connection site on a box.
 *
 * Edge sites (even indices) accept `offset` — the position along that edge, 0..1 clockwise from the
 * top-left corner of the edge's own axis: top/bottom run left→right, right/left run top→bottom. It
 * defaults to the midpoint, which is where PowerPoint's plain arrow-picking puts the endpoint; a
 * connector imported with its geometry at a corner keeps that corner (see `offsetAlongSite`).
 */
export function sitePointInBox(
  box: ConnectorBox,
  site: number | undefined,
  offset = 0.5,
): { x: number; y: number } {
  const index = (((site ?? 0) % 8) + 8) % 8;
  const t = Math.min(1, Math.max(0, offset));
  const normalized =
    index === 0
      ? { x: t, y: 0 }
      : index === 2
        ? { x: 1, y: t }
        : index === 4
          ? { x: t, y: 1 }
          : index === 6
            ? { x: 0, y: t }
            : CONNECTOR_SITES[index];
  return {
    x: box.x + normalized.x * box.width,
    y: box.y + normalized.y * box.height,
  };
}

/**
 * Inverse of `sitePointInBox`: where `point` sits along the given edge (0..1).
 *
 * Returns undefined for corner sites (no freedom along the edge) and for degenerate boxes. The
 * importer uses it to keep a connector's stored endpoint instead of collapsing it onto the edge
 * midpoint, which is what `a:stCxn/@idx` alone would imply.
 */
export function offsetAlongSite(
  box: ConnectorBox,
  site: number | undefined,
  point: { x: number; y: number },
): number | undefined {
  const index = (((site ?? 0) % 8) + 8) % 8;
  if (index % 2 === 1) return undefined;
  const length = index === 0 || index === 4 ? box.width : box.height;
  if (!Number.isFinite(length) || length <= 0) return undefined;
  const raw = index === 0 || index === 4 ? (point.x - box.x) / length : (point.y - box.y) / length;
  return Math.min(1, Math.max(0, raw));
}

/** Nearest connection site on any non-line element, used while dragging a connector endpoint. */
export function nearestConnectorSite(
  elements: SlideElement[],
  point: { x: number; y: number },
  excludeId?: string,
  threshold = 14,
): ConnectorSiteHit | null {
  let best: ConnectorSiteHit | null = null;
  for (const element of elements) {
    if (element.id === excludeId) continue;
    if (element.type === 'line' || element.type === 'group') continue;
    for (let site = 0; site < CONNECTOR_SITES.length; site += 1) {
      const candidate = connectorSitePoint(element, site);
      const distance = Math.hypot(candidate.x - point.x, candidate.y - point.y);
      if (distance > threshold) continue;
      if (!best || distance < best.distance) {
        best = { shapeId: element.id, site, x: candidate.x, y: candidate.y, distance };
      }
    }
  }
  return best;
}

/** Absolute endpoints, respecting bound sides and falling back to the stored free point. */
export function connectorEndpoints(
  line: LineElement,
  byId: Map<string, SlideElement>,
): { start: { x: number; y: number }; end: { x: number; y: number } } {
  const first = line.points[0] ?? 0;
  const second = line.points[1] ?? 0;
  const lastX = line.points[line.points.length - 2] ?? line.width;
  const lastY = line.points[line.points.length - 1] ?? line.height;

  const startShape = line.startCxn?.shapeId ? byId.get(line.startCxn.shapeId) : undefined;
  const endShape = line.endCxn?.shapeId ? byId.get(line.endCxn.shapeId) : undefined;

  return {
    start: startShape
      ? connectorSitePoint(startShape, line.startCxn?.site, line.startCxn?.offset)
      : { x: line.x + first, y: line.y + second },
    end: endShape
      ? connectorSitePoint(endShape, line.endCxn?.site, line.endCxn?.offset)
      : { x: line.x + lastX, y: line.y + lastY },
  };
}

/** Elbow route with one bend, matching PowerPoint's default orthogonal connector. */
function routePoints(
  start: { x: number; y: number },
  end: { x: number; y: number },
  route: LineElement['route'],
): number[] {
  if (route !== 'elbow') return [start.x, start.y, end.x, end.y];
  if (Math.abs(end.x - start.x) >= Math.abs(end.y - start.y)) {
    const mid = (start.x + end.x) / 2;
    return [start.x, start.y, mid, start.y, mid, end.y, end.x, end.y];
  }
  const mid = (start.y + end.y) / 2;
  return [start.x, start.y, start.x, mid, end.x, mid, end.x, end.y];
}

/** Normalize two absolute endpoints into a line element's box + relative points. */
export function lineGeometryFromPoints(
  start: { x: number; y: number },
  end: { x: number; y: number },
  route: LineElement['route'],
): Pick<LineElement, 'x' | 'y' | 'width' | 'height' | 'points' | 'rotation' | 'flipX' | 'flipY'> {
  const absolute = routePoints(start, end, route);
  const xs = absolute.filter((_, index) => index % 2 === 0);
  const ys = absolute.filter((_, index) => index % 2 === 1);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const width = Math.max(1, Math.max(...xs) - minX);
  const height = Math.max(1, Math.max(...ys) - minY);
  const points = absolute.map((value, index) => (index % 2 === 0 ? value - minX : value - minY));
  return {
    x: minX,
    y: minY,
    width,
    height,
    points,
    rotation: 0,
    flipX: false,
    flipY: false,
  };
}

/**
 * Recompute a connector's box/points. Returns null when the line has no bound sides, so
 * callers can skip free lines entirely.
 */
export function resolveConnectorGeometry(
  line: LineElement,
  byId: Map<string, SlideElement>,
): Pick<
  LineElement,
  'x' | 'y' | 'width' | 'height' | 'points' | 'rotation' | 'flipX' | 'flipY'
> | null {
  if (!line.startCxn?.shapeId && !line.endCxn?.shapeId) return null;
  const { start, end } = connectorEndpoints(line, byId);
  return lineGeometryFromPoints(start, end, line.route);
}

/**
 * Recompute every bound connector after a shape moved/resized.
 * Untouched lines are returned by reference so shallow comparisons keep working.
 */
export function withResolvedConnectors(elements: SlideElement[]): SlideElement[] {
  const byId = new Map(elements.map((element) => [element.id, element]));
  let changed = false;
  const next = elements.map((element) => {
    if (element.type !== 'line') return element;
    const geometry = resolveConnectorGeometry(element, byId);
    if (!geometry) return element;
    changed = true;
    return { ...element, ...geometry };
  });
  return changed ? next : elements;
}

/** Endpoint position in absolute page coordinates, for drawing endpoint handles. */
export function lineEndpoint(line: LineElement, which: 'start' | 'end'): { x: number; y: number } {
  if (which === 'start') {
    return { x: line.x + (line.points[0] ?? 0), y: line.y + (line.points[1] ?? 0) };
  }
  return {
    x: line.x + (line.points[line.points.length - 2] ?? line.width),
    y: line.y + (line.points[line.points.length - 1] ?? line.height),
  };
}

export type { ConnectorEnd };

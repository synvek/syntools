import {
  createParagraph,
  createShapeElement,
  createTableElement,
  createTextElement,
} from '../model/factory';
import type { ShapeElement, SlideDoc, SlideElement, TableCell, TableElement } from '../model/types';

/**
 * M2-10：跨应用剪贴板 HTML → 本工具的元素。
 *
 * 从 PowerPoint / Word / 浏览器复制一组内容时，剪贴板里的 `text/html` 才是结构信息
 * （`text/plain` 只剩纯文本）。这里只认三种能真正转换成可编辑元素的结构：
 *
 * 1. `<table>` —— Office 复制表格的默认形态，转成 `TableElement`（含 colspan / rowspan / 底色）；
 * 2. `position:absolute` 的块 —— 网页编辑器与设计工具复制形状组时的典型形态，转成矩形；
 * 3. `<p>` / 标题 / 列表项 —— 没有表格也没有绝对定位块时，逐段落成文本框。
 *
 * `svg` / `img` / `canvas` 目前没有矢量化能力，只记进 `unsupported` 交给保真提示，
 * 不假装"粘贴进来了"——它们会走 `text/plain` 的纯文本兜底。
 */

export interface HtmlPasteResult {
  elements: SlideElement[];
  /** 看见了但没转换的标签，用来提示用户"这部分内容没有保留" */
  unsupported: string[];
}

/** 没有显式尺寸时，按页宽的 60% 落位 */
const FALLBACK_WIDTH_RATIO = 0.6;
const DEFAULT_ROW_HEIGHT = 32;
const DEFAULT_TEXT_HEIGHT = 40;
const MIN_BOX_SIZE = 8;
const ORIGIN_RATIO = { x: 0.1, y: 0.15 };

/** `#abc` / `#aabbcc` / `rgb(r,g,b)` → `#AABBCC`；其余（transparent / 渐变 / 非法值）一律忽略 */
export function cssColorToHex(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
  if (hex) {
    const body = hex[1];
    const full =
      body.length === 3
        ? body
            .split('')
            .map((char) => char + char)
            .join('')
        : body;
    return `#${full.toUpperCase()}`;
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(trimmed);
  if (!rgb) return undefined;
  const channel = (raw: string) => Math.min(255, Number(raw)).toString(16).padStart(2, '0');
  return `#${channel(rgb[1])}${channel(rgb[2])}${channel(rgb[3])}`.toUpperCase();
}

/** 只解析 `px` 与纯数字：`em` / `%` / `calc()` 无法可靠换算，宁可放弃这个块 */
function px(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^(-?\d+(?:\.\d+)?)(px)?$/i.exec(value.trim());
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function cellText(node: Element): string {
  return (node.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * 表格 → TableElement。
 *
 * `colspan` / `rowspan` 必须同时把被覆盖的格子补成 `covered`，
 * 否则其它表格操作（合并、拆分、导出）会把这些位置当成独立单元格。
 */
function tableFrom(node: HTMLTableElement, doc: SlideDoc): TableElement | null {
  const rowNodes = [...node.querySelectorAll('tr')];
  if (rowNodes.length === 0) return null;

  const grid: (TableCell | null)[][] = rowNodes.map(() => []);
  for (const [rowIndex, rowNode] of rowNodes.entries()) {
    let column = 0;
    for (const cellNode of [...rowNode.children]) {
      if (!/^(TD|TH)$/i.test(cellNode.tagName)) continue;
      const cell = cellNode as HTMLTableCellElement;
      while (grid[rowIndex][column]) column += 1;
      const colspan = Math.max(1, cell.colSpan || 1);
      const rowspan = Math.max(1, cell.rowSpan || 1);
      const fill =
        cssColorToHex(cell.getAttribute('bgcolor')) ?? cssColorToHex(cell.style.backgroundColor);
      const color = cssColorToHex(cell.style.color);
      grid[rowIndex][column] = {
        text: cellText(cell),
        ...(fill ? { fill } : {}),
        ...(color ? { color } : {}),
        ...(cell.tagName === 'TH' ? { bold: true } : {}),
        ...(colspan > 1 ? { colSpan: colspan } : {}),
        ...(rowspan > 1 ? { rowSpan: rowspan } : {}),
      };
      for (let r = rowIndex; r < Math.min(rowIndex + rowspan, rowNodes.length); r += 1) {
        for (let c = column; c < column + colspan; c += 1) {
          if (r === rowIndex && c === column) continue;
          grid[r][c] = { text: '', covered: true, coveredBy: r > rowIndex ? 'v' : 'h' };
        }
      }
      column += colspan;
    }
  }

  const columnCount = Math.max(1, ...grid.map((row) => row.length));
  const rows: TableCell[][] = grid.map((row) => {
    const cells: TableCell[] = [];
    for (let index = 0; index < columnCount; index += 1) cells.push(row[index] ?? { text: '' });
    return cells;
  });

  const element = createTableElement(doc, rowNodes.length, columnCount);
  const declared = Number(node.getAttribute('width'));
  const width =
    Number.isFinite(declared) && declared > 0 ? declared : doc.width * FALLBACK_WIDTH_RATIO;

  element.rows = rows;
  element.width = Math.round(width);
  element.x = Math.round(doc.width * ORIGIN_RATIO.x);
  element.y = Math.round(doc.height * ORIGIN_RATIO.y);
  element.colWidths = Array.from({ length: columnCount }, () => Math.round(width / columnCount));
  element.rowHeights = Array.from({ length: rowNodes.length }, () => DEFAULT_ROW_HEIGHT);
  element.height = rowNodes.length * DEFAULT_ROW_HEIGHT;
  // 首行是 <th> 才认定表头：Office 复制普通表格时也会给第一行加底色，但那不是表头语义
  element.headerRow = Boolean(rowNodes[0]?.querySelector('th'));
  return element;
}

/** 绝对定位块 → 矩形（形状组粘贴的主路径） */
function absoluteBoxesFrom(body: HTMLElement, doc: SlideDoc): SlideElement[] {
  const boxes: SlideElement[] = [];
  for (const node of body.querySelectorAll<HTMLElement>('div, section, article, span')) {
    if (node.closest('table')) continue;
    const style = node.style;
    if (style.position !== 'absolute') continue;
    const left = px(style.left);
    const top = px(style.top);
    const width = px(style.width);
    const height = px(style.height);
    if (left === null || top === null || width === null || height === null) continue;
    if (width < MIN_BOX_SIZE || height < MIN_BOX_SIZE) continue;

    // createShapeElement 的返回类型是元素联合，这里一定是形状
    const element = createShapeElement(doc, { kind: 'rect', prst: 'rect' }) as ShapeElement;
    element.x = Math.round(left);
    element.y = Math.round(top);
    element.width = Math.round(width);
    element.height = Math.round(height);
    const fill = cssColorToHex(style.backgroundColor);
    // 无底色的块保持透明：它是"容器/占位"，硬给一个颜色反而盖住后面的内容
    element.fill = fill ? { type: 'solid', color: fill } : undefined;
    const text = cellText(node);
    if (text) {
      element.body = {
        paragraphs: [createParagraph(text)],
        anchor: 'middle',
        wrap: true,
        autoFit: 'none',
        margins: { left: 6, top: 3, right: 6, bottom: 3 },
      };
    }
    boxes.push(element);
  }
  return boxes;
}

/** 没有表格 / 绝对定位块时，逐段落成文本框，纵向排开 */
function textBlocksFrom(body: HTMLElement, doc: SlideDoc): SlideElement[] {
  const blocks = [...body.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, h5, h6, li')]
    .map((node) => cellText(node))
    .filter((text) => text.length > 0);
  if (blocks.length === 0) {
    const whole = (body.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!whole) return [];
    blocks.push(whole);
  }

  return blocks.map((text, index) => {
    const element = createTextElement(doc, text);
    element.x = Math.round(doc.width * ORIGIN_RATIO.x);
    element.y = Math.round(doc.height * ORIGIN_RATIO.y + index * (DEFAULT_TEXT_HEIGHT + 8));
    element.width = Math.round(doc.width * FALLBACK_WIDTH_RATIO);
    element.height = DEFAULT_TEXT_HEIGHT;
    return element;
  });
}

/** 返回 null 表示"这份 HTML 里没有能转换的内容"，调用方据此退回纯文本粘贴 */
export function parseClipboardHtml(html: string, doc: SlideDoc): HtmlPasteResult | null {
  if (!html.trim() || typeof DOMParser === 'undefined') return null;

  let body: HTMLElement;
  try {
    body = new DOMParser().parseFromString(html, 'text/html').body;
  } catch {
    return null;
  }
  if (!body) return null;

  const unsupported = new Set<string>();
  const elements: SlideElement[] = [];

  const table = body.querySelector('table');
  if (table) {
    const parsed = tableFrom(table, doc);
    if (parsed) elements.push(parsed);
  }

  const boxes = absoluteBoxesFrom(body, doc);
  elements.push(...boxes);

  if (!table && boxes.length === 0) elements.push(...textBlocksFrom(body, doc));

  for (const tag of ['svg', 'img', 'canvas']) {
    if (body.querySelector(tag)) unsupported.add(tag);
  }

  if (elements.length === 0) return null;
  return { elements, unsupported: [...unsupported] };
}

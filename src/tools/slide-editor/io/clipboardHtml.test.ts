import { describe, expect, it } from 'vitest';
import { createDoc } from '../model/factory';
import type { ShapeElement, TableElement } from '../model/types';
import { cssColorToHex, parseClipboardHtml } from './clipboardHtml';

/** M2-10：跨应用剪贴板 HTML → 可编辑元素 */

const doc = createDoc('clipboard-html');

describe('cssColorToHex', () => {
  it('三位 / 六位十六进制都展开成大写六位', () => {
    expect(cssColorToHex('#abc')).toBe('#AABBCC');
    expect(cssColorToHex('#4472c4')).toBe('#4472C4');
  });

  it('rgb() / rgba() 转成十六进制', () => {
    expect(cssColorToHex('rgb(68, 114, 196)')).toBe('#4472C4');
    expect(cssColorToHex('rgba(255,0,0,0.5)')).toBe('#FF0000');
  });

  it('无法换算的值返回 undefined（渐变 / 关键字 / 空）', () => {
    expect(cssColorToHex('transparent')).toBeUndefined();
    expect(cssColorToHex('linear-gradient(red, blue)')).toBeUndefined();
    expect(cssColorToHex(undefined)).toBeUndefined();
  });
});

describe('表格粘贴', () => {
  it('Office 风格表格转成 TableElement，th 行即为表头', () => {
    const html = `
      <table width="600">
        <tr><th bgcolor="#E7E6E6">季度</th><th>销量</th></tr>
        <tr><td>Q1</td><td>120</td></tr>
        <tr><td>Q2</td><td>150</td></tr>
      </table>`;
    const result = parseClipboardHtml(html, doc);

    expect(result).not.toBeNull();
    const table = result!.elements[0] as TableElement;
    expect(table.type).toBe('table');
    expect(table.rows).toHaveLength(3);
    expect(table.rows[0].map((cell) => cell.text)).toEqual(['季度', '销量']);
    expect(table.rows[0][0].bold).toBe(true);
    expect(table.rows[0][0].fill).toBe('#E7E6E6');
    expect(table.headerRow).toBe(true);
    expect(table.width).toBe(600);
    expect(table.colWidths).toHaveLength(2);
    expect(table.colWidths.reduce((sum, width) => sum + width, 0)).toBe(600);
  });

  it('colspan / rowspan 把被覆盖的位置标成 covered', () => {
    const html = `
      <table>
        <tr><td colspan="2">标题跨两列</td></tr>
        <tr><td rowspan="2">跨两行</td><td>右</td></tr>
        <tr><td>右 2</td></tr>
      </table>`;
    const result = parseClipboardHtml(html, doc);
    const table = result!.elements[0] as TableElement;

    expect(table.rows[0][0].colSpan).toBe(2);
    expect(table.rows[0][1].covered).toBe(true);
    expect(table.rows[0][1].coveredBy).toBe('h');
    expect(table.rows[1][0].rowSpan).toBe(2);
    expect(table.rows[2][0].covered).toBe(true);
    expect(table.rows[2][0].coveredBy).toBe('v');
    // 每行都要补满列数，否则表格操作会读到 undefined
    for (const row of table.rows) expect(row).toHaveLength(2);
  });

  it('没有 width 属性时按页宽比例落位', () => {
    const html = '<table><tr><td>只有一个格子</td></tr></table>';
    const table = parseClipboardHtml(html, doc)!.elements[0] as TableElement;
    expect(table.width).toBe(Math.round(doc.width * 0.6));
    expect(table.rows).toHaveLength(1);
  });

  it('首行不是 th 时不认定表头', () => {
    const html = '<table><tr><td>a</td><td>b</td></tr></table>';
    const table = parseClipboardHtml(html, doc)!.elements[0] as TableElement;
    expect(table.headerRow).toBe(false);
  });
});

describe('绝对定位块粘贴', () => {
  it('网页编辑器的形状组转成矩形，保留位置、尺寸与底色', () => {
    const html = `
      <div style="position:absolute; left:120px; top:80px; width:240px; height:60px; background-color:#4472C4">
        流程一
      </div>
      <div style="position:absolute; left:120px; top:160px; width:240px; height:60px; background-color:#ED7D31">
        流程二
      </div>`;
    const result = parseClipboardHtml(html, doc);

    expect(result!.unsupported).toEqual([]);
    expect(result!.elements).toHaveLength(2);
    const first = result!.elements[0] as ShapeElement;
    expect(first.type).toBe('shape');
    expect([first.x, first.y, first.width, first.height]).toEqual([120, 80, 240, 60]);
    expect(first.fill).toEqual({ type: 'solid', color: '#4472C4' });
    expect(first.body?.paragraphs[0].runs[0].text).toBe('流程一');
  });

  it('没有底色的块保持透明（不硬给颜色）', () => {
    const html =
      '<div style="position:absolute; left:10px; top:10px; width:100px; height:40px"></div>';
    const shape = parseClipboardHtml(html, doc)!.elements[0] as ShapeElement;
    expect(shape.fill).toBeUndefined();
  });

  it('em / 百分比等无法换算的单位直接跳过，不产生错位矩形', () => {
    const html =
      '<div style="position:absolute; left:2em; top:10px; width:100px; height:40px"></div>';
    expect(parseClipboardHtml(html, doc)).toBeNull();
  });

  it('尺寸过小的块被忽略（避免粘贴出一堆 1px 的装饰元素）', () => {
    const html =
      '<div style="position:absolute; left:10px; top:10px; width:2px; height:2px"></div>';
    expect(parseClipboardHtml(html, doc)).toBeNull();
  });
});

describe('纯文本块粘贴', () => {
  it('每个段落一个文本框，纵向错开', () => {
    const html = '<div><p>第一段</p><p>第二段</p></div>';
    const result = parseClipboardHtml(html, doc);

    expect(result!.elements).toHaveLength(2);
    expect(result!.elements[0].y).toBeLessThan(result!.elements[1].y);
    expect(result!.elements.every((element) => element.type === 'text')).toBe(true);
  });

  it('没有 p 标签时退化成整段文本', () => {
    const html = '<div>就一句话</div>';
    const result = parseClipboardHtml(html, doc);
    expect(result!.elements).toHaveLength(1);
    expect(result!.elements[0].type).toBe('text');
  });
});

describe('无法转换的内容', () => {
  it('svg / img 记进 unsupported，但不妨碍其它元素', () => {
    const html = `
      <div style="position:absolute; left:10px; top:10px; width:100px; height:40px"></div>
      <svg><rect width="10" height="10"/></svg>
      <img src="x.png">`;
    const result = parseClipboardHtml(html, doc);
    expect(result!.elements).toHaveLength(1);
    expect(result!.unsupported).toEqual(['svg', 'img']);
  });

  it('空 HTML 或只有空白返回 null（调用方退回纯文本）', () => {
    expect(parseClipboardHtml('', doc)).toBeNull();
    expect(parseClipboardHtml('   ', doc)).toBeNull();
    expect(parseClipboardHtml('<style>p{color:red}</style>', doc)).toBeNull();
  });
});

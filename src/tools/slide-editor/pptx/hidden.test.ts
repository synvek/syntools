import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { createDoc, createSlide, createTextElement } from '../model/factory';
import { exportPptx } from './export';
import { importPptxFile } from './import';

const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

function fileOf(bytes: Uint8Array, name: string): File {
  return new File([bytes], name, { type: PPTX_MIME });
}

describe('隐藏幻灯片（p:sld@show）', () => {
  it('导出写 show="0"，可见页不写', async () => {
    const doc = createDoc('hidden');
    doc.slides.push(createSlide());
    doc.slides[0].elements = [createTextElement(doc, 'a')];
    doc.slides[1].elements = [createTextElement(doc, 'b')];
    doc.slides[1].hidden = true;

    const exported = await exportPptx(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const zip = await JSZip.loadAsync(exported.value);
    const first = (await zip.file('ppt/slides/slide1.xml')?.async('string')) ?? '';
    const second = (await zip.file('ppt/slides/slide2.xml')?.async('string')) ?? '';
    expect(first).not.toContain('show="0"');
    expect(second).toContain('show="0"');
  });

  it('导入还原 hidden，可见页不带该字段', async () => {
    const doc = createDoc('hidden');
    doc.slides.push(createSlide());
    doc.slides[0].elements = [createTextElement(doc, 'a')];
    doc.slides[1].elements = [createTextElement(doc, 'b')];
    doc.slides[1].hidden = true;

    const exported = await exportPptx(doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const imported = await importPptxFile(fileOf(exported.value, 'hidden.pptx'));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    expect(imported.value.doc.slides).toHaveLength(2);
    expect(imported.value.doc.slides[0].hidden).toBeUndefined();
    expect(imported.value.doc.slides[1].hidden).toBe(true);
  });
});

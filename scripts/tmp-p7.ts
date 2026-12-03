import { readFileSync } from 'node:fs';

// 让 textLayout 走真实 measureText 路径（node 里没有 document，先造一个最小假 canvas）
const fakeContext = {
  font: '18px Arial',
  measureText(text: string) {
    const size = Number(/(\d+(?:\.\d+)?)px/.exec(this.font)?.[1] ?? 18);
    return { width: text.length * size * 0.5 } as TextMetrics;
  },
};
(globalThis as unknown as { document: unknown }).document = {
  createElement: () => ({ getContext: () => fakeContext }),
};

const { importPptxBytes } = await import('../src/tools/slide-editor/pptx/import');
const { fitTextBody } = await import('../src/tools/slide-editor/render/textLayout');

const bytes = new Uint8Array(readFileSync('samples/pptx-01-text.pptx'));
const result = await importPptxBytes(bytes, 'pptx-01-text.pptx');
if (!result.ok) throw new Error(result.error);
const slide = result.value.doc.slides[6];
console.log('slide size', result.value.doc.width, result.value.doc.height);
for (const element of slide.elements) {
  const body = 'body' in element ? element.body : undefined;
  console.log(
    `${element.type} @ (${Math.round(element.x)},${Math.round(element.y)}) ${Math.round(element.width)}x${Math.round(element.height)}`,
  );
  if (!body) continue;
  console.log(
    '  autoFit',
    body.autoFit,
    'wrap',
    body.wrap,
    'anchor',
    body.anchor,
    'margins',
    JSON.stringify(body.margins),
  );
  for (const paragraph of body.paragraphs) {
    console.log(
      '  p runs',
      JSON.stringify(paragraph.runs.map((run) => [run.text.slice(0, 40), run.style])),
    );
  }
  const boxes = [
    { w: element.width, h: element.height },
    { w: element.width, h: element.height * 3 },
    { w: element.width, h: element.height / 3 },
  ];
  for (const box of boxes) {
    const fit = fitTextBody(body, { width: box.w, height: box.h });
    const last = fit.layout.lines[fit.layout.lines.length - 1];
    console.log(
      `  box ${Math.round(box.w)}x${Math.round(box.h)} -> lines=${fit.layout.lines.length} height=${Math.round(fit.layout.height)} squash=${fit.squash.toFixed(2)} lastY=${Math.round(last?.y ?? 0)}`,
    );
  }
}

/**
 * M6-2 像素回归：以 PowerPoint 自己的渲染为真值，锁住效果（glow / softEdge / outerShdw）的真值特征。
 *
 * 真值管道：`pptx → PowerPoint 导出 PDF → pdfjs + @napi-rs/canvas 光栅化 → pngjs 逐像素`
 * （见 `scripts/pptx-render-ref.mjs`）。PDF 是唯一可信来源：`save as PNG` 在 PowerPoint 365 上是空操作，
 * Quick Look 缩略图不渲染 `effectLst`。
 *
 * 只断言**比例特征**而不是整幅 golden：跨 PowerPoint 版本、字体、DPI 都会变，整幅比对会天天红。
 * 现在锁的是「效果整块丢失」与「半径写错一个数量级」这两类——正是手工排查里 glow 边缘 alpha
 * 0.25 vs 0.60 那种差异。
 *
 * 没有 macOS + PowerPoint 的环境整组 skip，不影响 CI（计划里的回退点）。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { exportPptxWithDiagnostics } from '../slide-editor/pptx/export';
import { importPptxFile } from '../slide-editor/pptx/import';

/** samples/pptx-02-shape.pptx 第 6 页：四个形状分别挂 outerShdw / glow / softEdge / innerShdw */
const EFFECT_SLIDE = 6;
/** 第 6 页的形状填充（主题 accent1） */
const FILL = [68, 114, 196];
/** 真值基准宽度（96dpi 下的 16:9 幻灯片） */
const BASE_WIDTH = 1280;

const canRenderReference =
  process.platform === 'darwin' && existsSync('/Applications/Microsoft PowerPoint.app');

type ReferencePage = { slide: number; width: number; height: number; png: Buffer };

type ReferenceModule = {
  renderReferenceSlides: (
    path: string,
    options?: { dpi?: number; slides?: number[] },
  ) => Promise<ReferencePage[] | null>;
};

function loadReferenceModule(): Promise<ReferenceModule> {
  // 用 file:// URL 而不是字面量 specifier：脚本是纯 ESM（.mjs），tsc 没有它的声明，
  // 字面量 import 会报 TS7016（测试不该为此引一份和实现重复的 .d.ts）；
  // 而 vitest 里 `import.meta.url` 是 http://，node 的 ESM loader 只收 file:/data:
  const url = pathToFileURL(join(process.cwd(), 'scripts', 'pptx-render-ref.mjs')).href;
  return import(/* @vite-ignore */ url) as Promise<ReferenceModule>;
}

function pixelAt(png: PNG, x: number, y: number): [number, number, number] {
  const index = (Math.round(y) * png.width + Math.round(x)) * 4;
  return [png.data[index], png.data[index + 1], png.data[index + 2]];
}

const luminance = ([r, g, b]: [number, number, number]) => 0.299 * r + 0.587 * g + 0.114 * b;

/** 某一行的「实色段」：连续且颜色接近 FILL 的 run，用来定位四个形状（不依赖 XML 坐标换算） */
function fillRuns(png: PNG, y: number, tolerance = 26): { from: number; to: number }[] {
  const runs: { from: number; to: number }[] = [];
  let start = -1;
  for (let x = 0; x < png.width; x += 1) {
    const [r, g, b] = pixelAt(png, x, y);
    const isFill =
      Math.abs(r - FILL[0]) <= tolerance &&
      Math.abs(g - FILL[1]) <= tolerance &&
      Math.abs(b - FILL[2]) <= tolerance;
    if (isFill) {
      if (start < 0) start = x;
    } else if (start >= 0) {
      if (x - start > 20) runs.push({ from: start, to: x - 1 });
      start = -1;
    }
  }
  if (start >= 0 && png.width - start > 20) runs.push({ from: start, to: png.width - 1 });
  return runs;
}

describe.skipIf(!canRenderReference)('M6-2 像素回归（PowerPoint 真值）', () => {
  it('第 6 页四个效果在真值里有各自的像素特征', async () => {
    const bytes = new Uint8Array(
      readFileSync(join(process.cwd(), 'samples', 'pptx-02-shape.pptx')),
    );
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const imported = await importPptxFile({
      name: 'pptx-02-shape.pptx',
      size: bytes.byteLength,
      arrayBuffer: async () => buffer,
    } as unknown as File);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    const exported = await exportPptxWithDiagnostics(imported.value.doc);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const workDir = mkdtempSync(join(tmpdir(), 'pptx-visual-'));
    const pptxPath = join(workDir, 'effects.pptx');
    writeFileSync(pptxPath, exported.value.bytes);

    try {
      const reference = await loadReferenceModule();
      const pages = await reference.renderReferenceSlides(pptxPath, {
        dpi: 96,
        slides: [EFFECT_SLIDE],
      });
      expect(pages, '真值管道应返回页面').toBeTruthy();
      const page = pages?.[0];
      expect(page).toBeTruthy();
      if (!page) return;

      const png = PNG.sync.read(page.png);
      // PDF 的页尺寸由 slideSz 决定：16:9 幻灯片在 96dpi 下就是 1280×720
      expect(png.width).toBe(BASE_WIDTH);
      const scale = png.width / BASE_WIDTH;
      const midY = Math.round(png.height * 0.42);

      const runs = fillRuns(png, midY);
      expect(runs.length, '四个效果形状都应被实色填充').toBe(4);

      const [shadowRun, glowRun, softRun] = runs;
      const center = pixelAt(png, (glowRun.from + glowRun.to) / 2, midY);
      expect(luminance(center)).toBeLessThan(200);

      // outerShdw：右边缘外 4px 落着阴影（灰），20px 外回到纯白背景
      expect(luminance(pixelAt(png, shadowRun.to + 4 * scale, midY)), '外侧阴影').toBeLessThan(250);
      expect(
        luminance(pixelAt(png, shadowRun.to + 20 * scale, midY)),
        '阴影不该无限外扩',
      ).toBeGreaterThan(250);

      // glow：rad=13px —— 距边 5px 处有暖色光晕，20px 外（>1.5×rad）干净
      expect(
        luminance(pixelAt(png, glowRun.from - 5 * scale, midY)),
        'glow 应在边缘外侧上色',
      ).toBeLessThan(254);
      expect(
        luminance(pixelAt(png, glowRun.from - 20 * scale, midY)),
        'glow 不该超出 rad 太多',
      ).toBeGreaterThan(252);

      // softEdge：rad=7px —— 内侧 6px 处已明显淡化（向白底过渡）
      const softNear = pixelAt(png, softRun.from - 6 * scale, midY);
      const softCenter = pixelAt(png, (softRun.from + softRun.to) / 2, midY);
      expect(luminance(softNear) - luminance(softCenter), 'softEdge 内部渐隐').toBeGreaterThan(20);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }, 240_000);
});

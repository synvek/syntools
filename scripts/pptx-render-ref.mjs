#!/usr/bin/env node
/**
 * PowerPoint 真值管道（M6-1）：pptx → PDF（AppleScript 驱动 PowerPoint）→ PNG（pdfjs + @napi-rs/canvas）。
 *
 * 只在 macOS 且装了 Microsoft PowerPoint 时可用；其他环境返回 `null` 并让调用方 skip，
 * 这样 `baseline/visual.test.ts` 可以默认参与 CI 而不引入不稳定因素。
 *
 * CLI：
 *   node scripts/pptx-render-ref.mjs <file.pptx> [--out <dir>] [--dpi 96] [--slide 3]
 *   输出 `<out>/slide-<n>.png` 与一份 `<out>/manifest.json`（页尺寸 / 是否被 PowerPoint 修复）。
 *
 * 为什么不用「另存为 PNG」或 Quick Look 缩略图：PowerPoint 365 的 `save as PNG` 是空操作，
 * Quick Look 缩略图不渲染 `effectLst`（glow/softEdge/shadow 全丢），只有 PDF 才是真值。
 */
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const POWERPOINT_APP = '/Applications/Microsoft PowerPoint.app';
const POWERPOINT_BIN = 'Microsoft PowerPoint';

/** PDF 的 1/72 inch 单位 → 目标 dpi 的缩放比 */
const scaleFor = (dpi) => dpi / 72;

export function hasPowerPoint() {
  return process.platform === 'darwin' && existsSync(POWERPOINT_APP);
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * PowerPoint 是沙盒应用，`save … in POSIX file` 只能写进自己的容器目录；
 * 写到 `/var/folders/...` 会直接失败。所以中间产物先落在容器 tmp，再复制出来。
 */
function powerPointTmpDir() {
  const container = join(homedir(), 'Library/Containers/com.microsoft.Powerpoint/Data/tmp');
  return existsSync(container) ? container : tmpdir();
}

function osascript(lines) {
  return execFileSync(
    'osascript',
    lines.flatMap((line) => ['-e', line]),
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    },
  ).trim();
}

function quitPowerPoint() {
  try {
    osascript(['tell application "Microsoft PowerPoint" to quit saving no']);
  } catch {
    /* 没在运行 */
  }
  try {
    execFileSync('killall', [POWERPOINT_BIN], { stdio: 'ignore' });
  } catch {
    /* 已经退出 */
  }
}

/**
 * 打开 pptx 并导出 PDF。返回 PowerPoint 报告的文稿名（带 ` - Repaired` 说明这一页被"修复"过，
 * 真值不可信，调用方应把它当噪声而不是基线）。
 */
function exportPdf(pptxPath, pdfPath) {
  const base = basename(pptxPath, '.pptx');
  quitPowerPoint();
  sleep(1500);
  execFileSync('open', ['-a', 'Microsoft PowerPoint', pptxPath]);

  let title = '';
  for (let attempt = 0; attempt < 30; attempt += 1) {
    sleep(2000);
    try {
      title = osascript([
        'with timeout of 10 seconds',
        'tell application "Microsoft PowerPoint"',
        'if (count of presentations) is 1 then return name of presentation 1',
        'return ""',
        'end tell',
        'end timeout',
      ]);
    } catch {
      title = '';
    }
    if (title.startsWith(base)) break;
    title = '';
  }
  if (!title) throw new Error('PowerPoint 没能确认打开文稿（可能有弹窗/恢复提示）');

  osascript([
    'with timeout of 180 seconds',
    'tell application "Microsoft PowerPoint"',
    // 必须显式指定格式：只给 `.pdf` 扩展名时 PowerPoint 会按"当前格式"存成 pptx（文件头是 PK）
    `save presentation 1 in POSIX file "${pdfPath}" as save as PDF`,
    'end tell',
    'end timeout',
  ]);
  // `save` 返回时 PDF 可能还没写完（导出走后台队列），要等大小稳定再收工，
  // 否则拿到的是残缺文件，pdfjs 会报 "Invalid PDF structure"
  const deadline = Date.now() + 30_000;
  let lastSize = -1;
  while (Date.now() < deadline) {
    sleep(500);
    if (!existsSync(pdfPath)) continue;
    const { size } = statSync(pdfPath);
    if (size > 0 && size === lastSize) break;
    lastSize = size;
  }
  quitPowerPoint();
  if (!existsSync(pdfPath) || statSync(pdfPath).size === 0) {
    throw new Error('PowerPoint 没有产出 PDF');
  }
  return title;
}

/** PDF → 每页一张 PNG（node 侧光栅化，不依赖浏览器） */
export async function pdfToPngs(pdfPath, { dpi = 96, slides } = {}) {
  const data = new Uint8Array(readFileSync(pdfPath));
  const loadingTask = getDocument({
    data,
    useSystemFonts: true,
    // pdfjs 要求这个 URL 以斜杠结尾，否则会直接抛错
    standardFontDataUrl: `${join(
      dirname(new URL(import.meta.url).pathname),
      '..',
      'node_modules',
      'pdfjs-dist',
      'standard_fonts',
    )}/`,
  });
  const doc = await loadingTask.promise;

  const pages = [];
  const wanted = slides ?? Array.from({ length: doc.numPages }, (_, index) => index + 1);
  for (const number of wanted) {
    if (number < 1 || number > doc.numPages) continue;
    const page = await doc.getPage(number);
    const viewport = page.getViewport({ scale: scaleFor(dpi) });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const canvasContext = canvas.getContext('2d');
    await page.render({ canvas, canvasContext, viewport }).promise;
    pages.push({
      slide: number,
      width: canvas.width,
      height: canvas.height,
      png: canvas.toBuffer('image/png'),
    });
  }
  await loadingTask.destroy();
  return pages;
}

/**
 * PowerPoint 真值 PNG。环境不满足时返回 `null`（调用方 skip）。
 * @returns {Promise<{ slide: number, width: number, height: number, png: Buffer }[] | null>}
 */
export async function renderReferenceSlides(pptxPath, { dpi = 96, slides, keepDir = false } = {}) {
  if (!hasPowerPoint()) return null;
  if (!existsSync(pptxPath)) throw new Error(`找不到文件：${pptxPath}`);

  const workDir = mkdtempSync(join(tmpdir(), 'pptx-ref-'));
  const sandboxDir = mkdtempSync(join(powerPointTmpDir(), 'pptx-ref-'));
  const pdfPath = join(workDir, 'ref.pdf');
  const sandboxPdf = join(sandboxDir, 'ref.pdf');
  try {
    const title = exportPdf(pptxPath, sandboxPdf);
    copyFileSync(sandboxPdf, pdfPath);
    const pages = await pdfToPngs(pdfPath, { dpi, slides });
    Object.defineProperty(pages, 'title', { value: title, enumerable: false });
    return pages;
  } finally {
    rmSync(sandboxDir, { recursive: true, force: true });
    if (!keepDir) rmSync(workDir, { recursive: true, force: true });
  }
}

function parseArgs(argv) {
  const options = { out: undefined, dpi: 96, slides: undefined, file: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--out') options.out = argv[++index];
    else if (arg === '--dpi') options.dpi = Number(argv[++index]) || 96;
    else if (arg === '--slide') options.slides = [Number(argv[++index])];
    else if (!arg.startsWith('--')) options.file = arg;
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.file) {
    console.error(
      '用法：node scripts/pptx-render-ref.mjs <file.pptx> [--out <dir>] [--dpi 96] [--slide N]',
    );
    process.exit(2);
  }
  if (!hasPowerPoint()) {
    console.log('[skip] 需要 macOS + Microsoft PowerPoint，当前环境不具备');
    return;
  }

  const outDir = options.out ?? join(dirname(options.file), 'ref-png');
  mkdirSync(outDir, { recursive: true });
  const pages = await renderReferenceSlides(options.file, {
    dpi: options.dpi,
    slides: options.slides,
  });
  const repaired = pages.title?.includes('Repaired') ?? false;
  for (const page of pages) {
    writeFileSync(join(outDir, `slide-${page.slide}.png`), page.png);
  }
  writeFileSync(
    join(outDir, 'manifest.json'),
    `${JSON.stringify(
      {
        source: options.file,
        dpi: options.dpi,
        title: pages.title,
        repaired,
        pages: pages.map(({ slide, width, height }) => ({ slide, width, height })),
      },
      null,
      2,
    )}\n`,
  );
  console.log(
    `[pptx-render-ref] ${pages.length} 页 → ${outDir}${repaired ? '（注意：PowerPoint 判定为需要修复）' : ''}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[pptx-render-ref] ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  });
}

/**
 * Rasterization helpers for generated insert content (icons / charts / formulas).
 *
 * The word processor's docx export and the spreadsheet's image parts only understand bitmap data
 * URLs, so SVG / KaTeX output is converted to PNG once at insert time. Browser-only: callers on
 * the insert path receive a rejected promise when no DOM/canvas is available.
 */

export interface RasterOptions {
  /** Output pixel density (2 keeps charts/icons crisp on high-DPI screens) */
  pixelRatio?: number;
  /** Background fill; pass null for a transparent background */
  background?: string | null;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('image decode failed'));
    image.src = src;
  });
}

/** Render an SVG document string to a PNG data URL at the given logical size */
export async function svgToPngDataUrl(
  svg: string,
  width: number,
  height: number,
  options: RasterOptions = {},
): Promise<string> {
  if (typeof document === 'undefined') throw new Error('rasterization requires a document');
  const pixelRatio = Math.max(1, options.pixelRatio ?? 2);
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * pixelRatio);
  canvas.height = Math.round(h * pixelRatio);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 2d context unavailable');
  if (options.background !== null) {
    ctx.fillStyle = options.background ?? '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/png');
  if (!dataUrl.startsWith('data:image/png;base64,')) throw new Error('canvas produced no png');
  return dataUrl;
}

/** Rasterize a LaTeX formula with KaTeX so editors without math nodes can insert it as a picture */
export async function latexToPngDataUrl(
  latex: string,
  display = true,
  pixelRatio = 2,
): Promise<{ dataUrl: string; width: number; height: number }> {
  if (typeof document === 'undefined') throw new Error('rasterization requires a document');
  const [{ default: katex }, { toPng }] = await Promise.all([
    import('katex'),
    import('html-to-image'),
  ]);
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText =
    'position:fixed;left:-10000px;top:0;background:#ffffff;z-index:-1;pointer-events:none;';
  document.body.appendChild(host);
  try {
    const node = document.createElement('div');
    node.style.cssText =
      'display:inline-block;background:#ffffff;padding:8px;font-size:24px;color:#111827;';
    node.innerHTML = katex.renderToString(latex, {
      displayMode: display,
      throwOnError: true,
      strict: false,
    });
    host.appendChild(node);
    const width = Math.max(24, node.offsetWidth);
    const height = Math.max(24, node.offsetHeight);
    const dataUrl = await toPng(node, {
      pixelRatio,
      backgroundColor: '#ffffff',
      cacheBust: true,
    });
    node.remove();
    return { dataUrl, width, height };
  } finally {
    host.remove();
  }
}

import { createCanvas } from '@napi-rs/canvas';
import { expect, test } from '@playwright/test';

test.use({ locale: 'en-US' });

function textPng(text: string): Buffer {
  const canvas = createCanvas(1100, 320);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000000';
  ctx.font = 'bold 110px sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 70, canvas.height / 2);
  return canvas.toBuffer('image/png');
}

test('image OCR recognizes a batch in a worker, keeps going after a broken image, and stays same-origin', async ({
  page,
}) => {
  test.setTimeout(240_000);

  const expectedOrigin = 'http://localhost:4173';
  const externalRequests: string[] = [];
  const assetPaths: string[] = [];
  const workerUrls: string[] = [];

  page.on('request', (request) => {
    const url = request.url();
    if (!url.startsWith('http')) return;
    const parsed = new URL(url);
    if (parsed.origin !== expectedOrigin) externalRequests.push(url);
    if (parsed.pathname.startsWith('/ocr/') || parsed.pathname.startsWith('/ort/')) {
      assetPaths.push(parsed.pathname);
    }
  });
  page.on('worker', (worker) => workerUrls.push(worker.url()));

  await page.goto('/tools/image-ocr');
  await expect(page.getByText('Recognition runs entirely in this browser')).toBeVisible();

  await page.locator('input[type="file"]').setInputFiles([
    { name: 'one.png', mimeType: 'image/png', buffer: textPng('HELLO 123') },
    { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not an image') },
    { name: 'two.png', mimeType: 'image/png', buffer: textPng('WORLD 456') },
  ]);

  await expect(page.getByText('Queue (3 / 20)')).toBeVisible();
  await page.getByRole('button', { name: 'Recognize pending images (3)' }).click();

  await expect(page.getByRole('textbox', { name: 'one.png' })).toHaveValue(/HELLO\s*123/i, {
    timeout: 180_000,
  });

  await page.getByTitle('broken.png').click();
  await expect(page.getByRole('alert')).toContainText('This image could not be read');

  await page.getByTitle('two.png').click();
  await expect(page.getByRole('textbox', { name: 'two.png' })).toHaveValue(/WORLD\s*456/i, {
    timeout: 180_000,
  });

  await expect(
    page.getByText('Finished 2 images, 1 failed, and 0 produced no text.'),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Copy all' }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('HELLO');
  expect(copied).toContain('WORLD');
  expect(copied).not.toContain('broken.png');

  const cached = await page.evaluate(async () => {
    const cache = await caches.open('syntools-ocr-assets-v1');
    return (await cache.keys()).map((request) => new URL(request.url).pathname);
  });
  expect(cached.some((path) => path.includes('/ocr/v1/models/tiny/det.onnx'))).toBe(true);
  expect(cached.some((path) => path.includes('/ocr/v1/models/tiny/rec.onnx'))).toBe(true);
  expect(cached.some((path) => path.includes('/ocr/v1/models/tiny/dict.txt'))).toBe(true);

  const runtimeCached = await page.evaluate(async () => {
    const cache = await caches.open('syntools-ort-runtime-v1.31.1');
    return (await cache.keys()).map((request) => new URL(request.url).pathname);
  });
  expect(
    runtimeCached.some((path) => path.includes('/ort/1.31.1/') && path.includes('.wasm.part')),
  ).toBe(true);
  expect(assetPaths.some((path) => path.includes('/ort/') && path.includes('.wasm.part'))).toBe(
    true,
  );
  expect(workerUrls.some((url) => url.includes('ocr.worker'))).toBe(true);
  expect(externalRequests).toEqual([]);
});

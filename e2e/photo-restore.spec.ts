import { readFile } from 'node:fs/promises';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { expect, test } from '@playwright/test';

test.use({ locale: 'en-US' });

function photoPng(width = 96, height = 64): Buffer {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  const gradient = context.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, 'rgb(48, 40, 30)');
  gradient.addColorStop(1, 'rgb(205, 176, 130)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);
  context.fillStyle = 'rgba(240, 240, 240, 0.85)';
  context.fillRect(10, 8, width - 20, 2);
  context.fillStyle = 'rgba(255, 255, 255, 0.9)';
  context.fillRect(Math.round(width * 0.35), Math.round(height * 0.2), 24, 20);
  return canvas.toBuffer('image/png');
}

// Real-model checks for the heavy downloads (LaMa ~35 MB, NAFNet ~88 MB).
// Opt in with PHOTO_RESTORE_HEAVY=1 locally before a release; CI keeps the default suite lightweight.
const heavy = process.env.PHOTO_RESTORE_HEAVY === '1';

test('heavy models: LaMa inpaints a painted selection', async ({ page }) => {
  test.skip(!heavy, 'set PHOTO_RESTORE_HEAVY=1 to run the heavy model checks');
  test.setTimeout(600_000);

  await page.goto('/tools/photo-restore');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'photo.png',
    mimeType: 'image/png',
    buffer: photoPng(),
  });
  await expect(page.getByText('96×64').first()).toBeVisible();

  // LaMa inpainting: explicitly choose the large-area model and repair a painted stroke.
  await page.getByRole('button', { name: 'Paint mask' }).click();
  const canvas = page.getByLabel('Photo restoration canvas');
  await canvas.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  const box = await canvas.boundingBox();
  if (!box) throw new Error('canvas is not rendered');
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.4, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.55, y, { steps: 4 });
  await page.mouse.up();

  await page.getByLabel('Inpainting model').selectOption('lama');
  await page.getByRole('button', { name: 'Repair selection' }).click();
  const lamaDialog = page.getByRole('dialog');
  await expect(lamaDialog.getByText('LaMa large-area inpainting')).toBeVisible();
  await lamaDialog.getByRole('button', { name: 'Download and continue' }).click();
  await expect(page.getByRole('button', { name: 'Scratch repair', exact: true })).toBeVisible({
    timeout: 420_000,
  });
});

async function decodePng(bytes: Buffer) {
  const image = await loadImage(bytes);
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  return {
    width: image.width,
    height: image.height,
    data: context.getImageData(0, 0, image.width, image.height).data,
  };
}

test('heavy models: NAFNet deblurs a soft photo without changing its size', async ({ page }) => {
  test.skip(!heavy, 'set PHOTO_RESTORE_HEAVY=1 to run the heavy model checks');
  test.setTimeout(600_000);

  const originalPng = photoPng();
  await page.goto('/tools/photo-restore');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'blurry.png',
    mimeType: 'image/png',
    buffer: originalPng,
  });
  await expect(page.getByText('96×64').first()).toBeVisible();

  await page.getByRole('button', { name: 'Deblur photo' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('NAFNet deblurring')).toBeVisible();
  await dialog.getByRole('button', { name: 'Download and continue' }).click();
  await expect(page.getByRole('button', { name: 'Deblur', exact: true })).toBeVisible({
    timeout: 420_000,
  });
  await expect(page.getByText('96×64').first()).toBeVisible();

  // Export and check pixels: guards against a backend silently returning garbage output.
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export PNG (lossless)' }).click();
  const download = await downloadPromise;
  const resultPath = await download.path();
  const result = await decodePng(await readFile(resultPath as string));
  const expected = await decodePng(originalPng);
  expect(result.width).toBe(96);
  expect(result.height).toBe(64);
  let diff = 0;
  const colors = new Set<number>();
  for (let i = 0; i < result.data.length; i += 4) {
    for (let c = 0; c < 3; c += 1) {
      diff += Math.abs(result.data[i + c] - expected.data[i + c]);
    }
    colors.add((result.data[i] << 16) | (result.data[i + 1] << 8) | result.data[i + 2]);
  }
  expect(diff / (96 * 64 * 3)).toBeLessThan(20);
  expect(colors.size).toBeGreaterThan(100);
});

test('photo restore upscales with Swin2SR in a worker, caches chunks, supports undo/redo and exports', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const expectedOrigin = 'http://localhost:4173';
  const externalRequests: string[] = [];
  const assetPaths: string[] = [];
  const workerUrls: string[] = [];

  page.on('request', (request) => {
    const url = request.url();
    if (!url.startsWith('http')) return;
    const parsed = new URL(url);
    if (parsed.origin !== expectedOrigin) externalRequests.push(url);
    if (parsed.pathname.startsWith('/photo-restore/') || parsed.pathname.startsWith('/ort/')) {
      assetPaths.push(parsed.pathname);
    }
  });
  page.on('worker', (worker) => workerUrls.push(worker.url()));

  await page.goto('/tools/photo-restore');
  await expect(page.getByText('All restoration runs locally in this browser')).toBeVisible();

  await page.locator('input[type="file"]').setInputFiles({
    name: 'old-photo.png',
    mimeType: 'image/png',
    buffer: photoPng(),
  });
  await expect(page.getByText('96×64').first()).toBeVisible();

  // Pure-TS auto color correction with undo/redo and compare.
  await page.getByRole('button', { name: 'Apply auto correction' }).click();
  await expect(page.getByRole('button', { name: 'Auto color', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Original', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Auto color', exact: true })).toBeDisabled();

  const compare = page.getByRole('button', { name: 'Compare', exact: true });
  await compare.click();
  await expect(compare).toHaveAttribute('aria-pressed', 'true');
  await compare.click();
  await expect(compare).toHaveAttribute('aria-pressed', 'false');

  // 2x Swin2SR needs the shared runtime + the lightweight model.
  await page.getByRole('button', { name: /2× \(fast model/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('ONNX inference runtime')).toBeVisible();
  await expect(dialog.getByText('Swin2SR fast 2× upscale')).toBeVisible();
  await dialog.getByRole('button', { name: 'Download and continue' }).click();

  await expect(page.getByRole('button', { name: 'Upscale 2×', exact: true })).toBeVisible({
    timeout: 180_000,
  });
  await expect(page.getByText('192×128').first()).toBeVisible();

  // Export PNG and JPEG; Canvas re-encoding produces clean files at the new size.
  const pngDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export PNG (lossless)' }).click();
  const pngDownload = await pngDownloadPromise;
  expect(pngDownload.suggestedFilename()).toBe('old-photo-restored.png');
  const pngPath = await pngDownload.path();
  expect(pngPath).toBeTruthy();
  const pngBytes = await readFile(pngPath as string);
  expect(pngBytes.subarray(0, 4).toString('latin1')).toBe('\x89PNG');
  expect(pngBytes.readUInt32BE(16)).toBe(192);
  expect(pngBytes.readUInt32BE(20)).toBe(128);

  const jpegDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export JPEG (92%)' }).click();
  const jpegDownload = await jpegDownloadPromise;
  expect(jpegDownload.suggestedFilename()).toBe('old-photo-restored.jpg');
  const jpegPath = await jpegDownload.path();
  expect(jpegPath).toBeTruthy();
  const jpegBytes = await readFile(jpegPath as string);
  expect(jpegBytes[0]).toBe(0xff);
  expect(jpegBytes[1]).toBe(0xd8);
  expect(jpegBytes.includes(Buffer.from('Exif'))).toBe(false);

  const cached = await page.evaluate(async () => {
    const modelCache = await caches.open('syntools-photo-restore-assets-v1');
    const runtimeCache = await caches.open('syntools-ort-runtime-v1.31.1');
    return {
      models: (await modelCache.keys()).map((request) => new URL(request.url).pathname),
      runtime: (await runtimeCache.keys()).map((request) => new URL(request.url).pathname),
    };
  });
  expect(
    cached.models.some((path) =>
      path.includes('/photo-restore/v1/models/swin2sr-lightweight-x2/model.onnx.part000'),
    ),
  ).toBe(true);
  expect(
    cached.runtime.some((path) => path.includes('/ort/1.31.1/') && path.includes('.wasm.part')),
  ).toBe(true);

  expect(
    assetPaths.some((path) => path.includes('/photo-restore/') && path.endsWith('.part000')),
  ).toBe(true);
  expect(assetPaths.some((path) => path.includes('/ort/') && path.includes('.wasm.part'))).toBe(
    true,
  );
  expect(workerUrls.some((url) => /worker.*\.js/.test(url))).toBe(true);
  expect(externalRequests).toEqual([]);

  // Reload: the cached chunks are reused with no preflight dialog and no network chunk fetch.
  await page.reload();
  await expect(page.getByText('All restoration runs locally in this browser')).toBeVisible();
  const chunkRequestsBeforeReload = assetPaths.filter((path) => path.includes('.part')).length;
  await page.locator('input[type="file"]').setInputFiles({
    name: 'old-photo.png',
    mimeType: 'image/png',
    buffer: photoPng(),
  });
  await page.getByRole('button', { name: /2× \(fast model/ }).click();
  await expect(page.getByRole('button', { name: 'Upscale 2×', exact: true })).toBeVisible({
    timeout: 120_000,
  });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('192×128').first()).toBeVisible();
  expect(assetPaths.filter((path) => path.includes('.part')).length).toBe(
    chunkRequestsBeforeReload,
  );
  expect(externalRequests).toEqual([]);
});

test('paint a mask and repair it with MI-GAN inpainting', async ({ page }) => {
  test.setTimeout(300_000);

  await page.goto('/tools/photo-restore');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'scratched.png',
    mimeType: 'image/png',
    buffer: photoPng(),
  });
  await expect(page.getByText('96×64').first()).toBeVisible();
  await page.getByRole('button', { name: 'Paint mask' }).click();
  const repair = page.getByRole('button', { name: 'Repair selection' });
  await expect(repair).toBeDisabled();

  const canvas = page.getByLabel('Photo restoration canvas');
  await canvas.scrollIntoViewIfNeeded();
  // Let the stage measure itself and paint its first frame so pointer geometry is ready.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  const box = await canvas.boundingBox();
  if (!box) throw new Error('canvas is not rendered');
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.4, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, y, { steps: 4 });
  await page.mouse.move(box.x + box.width * 0.6, y, { steps: 4 });
  await page.mouse.up();
  await expect(repair).toBeEnabled();

  await repair.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('MI-GAN fast inpainting')).toBeVisible();
  await dialog.getByRole('button', { name: 'Download and continue' }).click();
  await expect(page.getByRole('button', { name: 'Scratch repair', exact: true })).toBeVisible({
    timeout: 240_000,
  });
  await expect(repair).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
});

test('cancel stops a running upscale during model download without adding history', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'CDP network throttling is Chromium-only');
  test.setTimeout(120_000);

  await page.goto('/tools/photo-restore');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'old-photo.png',
    mimeType: 'image/png',
    buffer: photoPng(),
  });
  await page.getByRole('button', { name: /2× \(fast model/ }).click();
  await expect(page.getByRole('dialog')).toBeVisible();

  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 100,
    downloadThroughput: 20 * 1024,
    uploadThroughput: 20 * 1024,
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Download and continue' }).click();
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Operation cancelled.');
  await expect(page.getByRole('button', { name: 'Upscale 2×', exact: true })).toHaveCount(0);
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
});

test('corrupted model chunk fails SHA-256 verification, is evicted and can be retried', async ({
  page,
}) => {
  test.setTimeout(240_000);
  let corruptedOnce = false;
  await page.route(
    '**/photo-restore/v1/models/swin2sr-lightweight-x2/model.onnx.part000',
    async (route) => {
      if (corruptedOnce) {
        await route.continue();
        return;
      }
      corruptedOnce = true;
      const response = await route.fetch();
      const body = await response.body();
      const corrupted = Buffer.from(body);
      for (let i = 0; i < 1024 && i < corrupted.length; i += 1) corrupted[i] = 0;
      await route.fulfill({
        status: 200,
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(corrupted.length),
        },
        body: corrupted,
      });
    },
  );

  await page.goto('/tools/photo-restore');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'old-photo.png',
    mimeType: 'image/png',
    buffer: photoPng(),
  });
  await page.getByRole('button', { name: /2× \(fast model/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Download and continue' }).click();
  await expect(page.getByRole('alert')).toContainText('Model download or verification failed', {
    timeout: 120_000,
  });

  const cachedModelChunks = await page.evaluate(async () => {
    const cache = await caches.open('syntools-photo-restore-assets-v1');
    return (await cache.keys())
      .map((request) => new URL(request.url).pathname)
      .filter((path) => path.includes('/swin2sr-lightweight-x2/'));
  });
  expect(cachedModelChunks).toEqual([]);

  await page.getByRole('button', { name: /2× \(fast model/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Download and continue' }).click();
  await expect(page.getByRole('button', { name: 'Upscale 2×', exact: true })).toBeVisible({
    timeout: 180_000,
  });
  await expect(page.getByText('192×128').first()).toBeVisible();
});

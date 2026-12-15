import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { expect, test, type Page } from '@playwright/test';

// Assertions rely on Simplified Chinese copy; the UI language follows the browser locale
test.use({ locale: 'zh-CN' });

/**
 * Office P3 e2e (shape plan §5, acceptance 1–6 / 10).
 *
 * Only a real browser can prove the parts the unit tests stub out: the SVG body actually renders,
 * the selection overlay exposes resize / adjustment handles, and the exported package contains a
 * `wps:wsp` drawing instead of the export-time placeholder.
 */

async function openEditor(page: Page): Promise<void> {
  await page.goto('/tools/rich-text-editor');
  await expect(page.locator('.tiptap')).toBeVisible();
}

/** The ⋯ dropdown holds only the commands the ribbon has no button for (import / export / …) */
async function pickMoreMenu(page: Page, label: string): Promise<void> {
  await page.getByTestId('menubar-more').click();
  // Scope to the open dropdown: other surfaces on the page can hold an entry with the same label
  await page.getByRole('menu').getByRole('menuitem', { name: label }).first().click();
}

async function readDocumentXml(path: string): Promise<string> {
  const zip = await JSZip.loadAsync(await readFile(path));
  return (await zip.file('word/document.xml')?.async('string')) ?? '';
}

/**
 * A synthetic touch gesture on one handle. Playwright's mouse API cannot produce `pointerType: 'touch'`,
 * and that type is exactly what the handles used to ignore.
 */
async function touchDrag(page: Page, selector: string, dx: number, dy: number): Promise<void> {
  await page
    .locator(selector)
    .first()
    .evaluate(
      (element, delta) => {
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const init = {
          pointerId: 11,
          pointerType: 'touch',
          isPrimary: true,
          bubbles: true,
          cancelable: true,
        } as const;
        const fire = (type: string, cx: number, cy: number) =>
          window.dispatchEvent(new PointerEvent(type, { ...init, clientX: cx, clientY: cy }));
        element.dispatchEvent(new PointerEvent('pointerdown', { ...init, clientX: x, clientY: y }));
        fire('pointermove', x + delta.dx, y + delta.dy);
        fire('pointerup', x + delta.dx, y + delta.dy);
      },
      { dx, dy },
    );
}

/** Draw a shape on the editor surface after the shared insert panel armed the preset */
async function drawShapeOnEditor(page: Page): Promise<void> {
  const surface = await page.locator('.tiptap').boundingBox();
  if (!surface) throw new Error('editor is not laid out');
  await page.mouse.move(surface.x + 120, surface.y + 120);
  await page.mouse.down();
  await page.mouse.move(surface.x + 320, surface.y + 240, { steps: 8 });
  await page.mouse.up();
}

/** Insert a roundRect through the ribbon's shared insert panel and draw it on the page */
async function insertRoundRect(page: Page): Promise<void> {
  const shape = page.locator('.tiptap .rte-shape-node');
  // Retried as one unit: a drag that lands while the panel is still dismissing consumes the preset
  // without inserting anything, so re-arming needs the whole sequence again.
  await expect(async () => {
    if ((await shape.count()) === 0) {
      await page.getByRole('tab', { name: '插入', exact: true }).click();
      await page.getByRole('button', { name: '形状', exact: true }).click();
      const panel = page.getByTestId('insert-panel');
      await expect(panel).toBeVisible();
      await panel.locator('[data-shape-preset="roundRect"]').click();
      await expect(panel).toHaveCount(0);
      await drawShapeOnEditor(page);
    }
    await expect(shape).toHaveCount(1, { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

test('rich text: a touch drag on a shape handle resizes it (P1-7)', async ({ page }) => {
  await openEditor(page);
  await page.locator('.tiptap').click();
  await insertRoundRect(page);

  const shape = page.locator('.tiptap .rte-shape-node');
  await expect(shape).toHaveCount(1);
  await shape.click();
  await expect(page.getByTestId('rich-text-shape-frame')).toBeVisible();

  const widthOf = async () => Number(await shape.getAttribute('data-shape-w'));
  const before = await widthOf();
  expect(before).toBeGreaterThan(0);

  // The old mousedown/mousemove path ignored this entirely (the shape stayed put)
  await touchDrag(page, '[data-handle="se"]', 60, 40);
  await expect.poll(widthOf).toBeGreaterThan(before);
  const grown = await widthOf();

  // A second gesture in the other direction shrinks it again: the handles stay attached to the new box
  await touchDrag(page, '[data-handle="se"]', -40, -20);
  await expect.poll(widthOf).toBeLessThan(grown);
});

test('rich text: inserted shape renders as SVG and exports as a native wps:wsp', async ({
  page,
}) => {
  await openEditor(page);
  await page.locator('.tiptap').click();
  await page.keyboard.type('形状测试');

  // 1) Insert from the ribbon's 插入 tab: the shared panel arms the preset, then draw on the page
  await page.getByRole('tab', { name: '插入', exact: true }).click();
  await page.getByRole('button', { name: '形状', exact: true }).click();
  const insertPanel = page.getByTestId('insert-panel');
  await expect(insertPanel).toBeVisible();
  await expect(insertPanel.locator('[data-shape-preset]').first()).toBeVisible();
  await insertPanel.locator('[data-shape-preset="roundRect"]').click();
  await expect(insertPanel).toHaveCount(0);
  await drawShapeOnEditor(page);

  // 2) The node renders its own SVG body (no image placeholder involved)
  const shape = page.locator('.tiptap .rte-shape-node');
  await expect(shape).toHaveCount(1);
  await expect(shape.locator('svg path')).toHaveAttribute('d', /^M /);

  // 3) Selected shape exposes the interaction overlay: frame + adjustment handle for roundRect
  await shape.click();
  await expect(page.getByTestId('rich-text-shape-frame')).toBeVisible();
  await expect(page.locator('[data-shape-adjust="adj1"]')).toBeVisible();
  await expect(page.locator('[data-shape-handle="rotate"]')).toBeVisible();

  // Open the full shape panel from the contextual tab's dialog launcher
  await page.getByRole('button', { name: '形状样式 ▾' }).click();
  const panel = page.getByTestId('rich-text-shapes');
  await expect(panel).toBeVisible();

  // 4) Panel edits flow into the node attributes (fill + text)
  // Fill is canonicalised as lowercase `#rrggbb` across the app (`normalizeHex`, docx import); the
  // exporter upper-cases it for `a:srgbClr@val`, so the node attribute stays lowercase.
  await panel.locator('input[type="color"]').first().fill('#ff8800');
  await expect(shape).toHaveAttribute('data-shape-fill', '#ff8800');
  await panel.getByLabel('形状文字').fill('图内文字');
  await expect(shape).toHaveAttribute('data-shape-text', '图内文字');

  // 5) Export: the placeholder paragraph must be gone, the drawing present
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    pickMoreMenu(page, '导出 Word (.docx)'),
  ]);
  const target = test.info().outputPath('shape.docx');
  await download.saveAs(target);

  const xml = await readDocumentXml(target);
  expect(xml).not.toContain('@@SHAPE:');
  expect(xml).toContain('<wps:wsp>');
  expect(xml).toContain('xmlns:wps=');
  expect(xml).toContain('<a:prstGeom prst="roundRect">');
  expect(xml).toContain('<wps:txbx>');
  expect(xml).toContain('图内文字');
  expect(xml).toContain('形状测试');
});

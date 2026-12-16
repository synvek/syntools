import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { expect, test, type Page } from '@playwright/test';

// Assertions rely on Simplified Chinese copy; the UI language follows the browser locale
test.use({ locale: 'zh-CN' });

/**
 * Office P4 e2e (sheet shape plan §5).
 *
 * The unit tests pin the anchor / projection math; only a real browser can prove the two things that
 * were actually broken here:
 *
 * 1. a shape lands **inside the grid** (the overlay used to start at the container's top-left, so a
 *    shape anchored to A1 was painted over the ribbon / formula bar);
 * 2. the shape follows the grid when the sheet scrolls, instead of staying glued to the viewport.
 */

async function openEditor(page: Page): Promise<void> {
  await page.goto('/tools/spreadsheet-editor');
  await expect(page.locator('canvas').first()).toBeVisible();
  // Univer paints after its own async plugin bootstrapping
  await page.waitForTimeout(1500);
}

async function insertShape(page: Page, preset = 'roundRect'): Promise<void> {
  // 形状 has a ribbon button on the 插入 tab; the ⋯ menu no longer repeats it
  await page.getByRole('tab', { name: '插入', exact: true }).click();
  await page.getByTestId('ribbon-illustrations-insertShape').click();
  const panel = page.getByTestId('insert-panel');
  await expect(panel).toBeVisible();
  await panel.locator(`[data-shape-preset="${preset}"]`).click();
  await expect(panel).toHaveCount(0);

  // The preset only arms the draw tool (Excel behaviour): drag a box on the grid to create it
  const grid = await page.locator('canvas[id^="univer-sheet-main-canvas"]').boundingBox();
  if (!grid) throw new Error('sheet grid is not laid out');
  const startX = grid.x + 160;
  const startY = grid.y + 120;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 220, startY + 140, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByTestId('sheet-shape')).toHaveCount(1);
}

/** Grid canvas box and shape box, both relative to the tool surface */
async function geometry(page: Page): Promise<{
  grid: { left: number; top: number };
  shape: { left: number; top: number } | null;
}> {
  return page.evaluate(() => {
    const surface = document.querySelector('.sheet-canvas')?.parentElement as HTMLElement;
    const bounds = surface.getBoundingClientRect();
    const canvas = [...document.querySelectorAll('canvas')].find((item) =>
      item.id.startsWith('univer-sheet-main-canvas'),
    ) as HTMLCanvasElement;
    const grid = canvas.getBoundingClientRect();
    const el = document.querySelector('[data-testid="sheet-shape"]') as HTMLElement | null;
    const rect = el?.getBoundingClientRect();
    return {
      grid: { left: grid.left - bounds.left, top: grid.top - bounds.top },
      shape: rect ? { left: rect.left - bounds.left, top: rect.top - bounds.top } : null,
    };
  });
}

test('spreadsheet: inserted shape sits inside the grid, not over the ribbon', async ({ page }) => {
  await openEditor(page);
  await insertShape(page);

  const { grid, shape } = await geometry(page);
  expect(shape).not.toBeNull();
  // The grid origin already includes the row / column headers, so "inside the grid" is the strict test
  expect(shape!.left).toBeGreaterThan(grid.left);
  expect(shape!.top).toBeGreaterThan(grid.top);
});

test('spreadsheet: shape follows the sheet when it scrolls', async ({ page }) => {
  await openEditor(page);
  await insertShape(page);

  const before = await geometry(page);
  const canvas = await page.locator('canvas[id^="univer-sheet-main-canvas"]').boundingBox();
  expect(canvas).not.toBeNull();
  await page.mouse.move(canvas!.x + canvas!.width / 2, canvas!.y + canvas!.height / 2);

  // Scroll down 120px: the shape must move up by the same amount (content-anchored, not viewport-pinned)
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(400);
  const afterY = await geometry(page);
  expect(afterY.shape).not.toBeNull();
  expect(Math.round(before.shape!.top - afterY.shape!.top)).toBeGreaterThan(60);

  // Scroll right 80px: same story on the horizontal axis
  await page.mouse.wheel(80, 0);
  await page.waitForTimeout(400);
  const afterX = await geometry(page);
  expect(afterX.shape).not.toBeNull();
  expect(Math.round(before.shape!.left - afterX.shape!.left)).toBeGreaterThan(40);

  // Back to the origin: the anchor is the source of truth, so the shape returns to where it started
  await page.mouse.wheel(-80, -120);
  await page.waitForTimeout(400);
  const restored = await geometry(page);
  expect(restored.shape).not.toBeNull();
  expect(Math.round(restored.shape!.left)).toBe(Math.round(before.shape!.left));
  expect(Math.round(restored.shape!.top)).toBe(Math.round(before.shape!.top));
});

test('spreadsheet: selecting a shape opens the contextual 形状格式 tab, not a second toolbar', async ({
  page,
}) => {
  await openEditor(page);
  await insertShape(page);

  // Both old surfaces are gone: no bar above the grid, no floating inspector inside the shape
  await expect(page.getByTestId('sheet-shape-format-bar')).toHaveCount(0);
  await expect(page.getByTestId('sheet-shape').locator('button')).toHaveCount(0);
  await expect(page.getByTestId('sheet-shape').locator('[data-shape-handle]')).toHaveCount(9);
  await expect(page.getByRole('tab', { name: '形状格式', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );

  const shape = page.getByTestId('sheet-shape');
  const strokeWidth = page.getByTestId('ribbon-shape-style-shape-stroke-width').locator('input');
  await strokeWidth.fill('4');
  await strokeWidth.press('Enter');
  await expect(shape.locator('svg path')).toHaveAttribute('stroke-width', '4');

  const rotate = page.getByTestId('ribbon-shape-style-shape-rotate').locator('input');
  await rotate.fill('90');
  await rotate.press('Enter');
  await expect(shape).toHaveAttribute('style', /rotate\(90deg\)/);

  // 更改形状 opens the same visual shape library as the word processor
  const changeShape = page.getByTestId('ribbon-shape-change-change-shape');
  await changeShape.click();
  const gallery = page.getByTestId('shape-change-menu');
  await expect(gallery).toBeVisible();
  await expect(changeShape).toHaveAttribute('aria-pressed', 'true');
  // The gallery floats over the grid: shape / chart overlays must never paint above it
  const stacking = await page.evaluate(() => {
    const menu = document.querySelector('[data-testid="shape-change-menu"]') as HTMLElement | null;
    const shapeEl = document.querySelector('[data-testid="sheet-shape"]') as HTMLElement | null;
    if (!menu || !shapeEl) return null;
    const a = menu.getBoundingClientRect();
    const b = shapeEl.getBoundingClientRect();
    const left = Math.max(a.left, b.left);
    const right = Math.min(a.right, b.right);
    const top = Math.max(a.top, b.top);
    const bottom = Math.min(a.bottom, b.bottom);
    if (right <= left || bottom <= top) return { overlap: false, topmost: 'none' };
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    return { overlap: true, insideMenu: Boolean(hit && menu.contains(hit)) };
  });
  expect(stacking?.overlap).toBe(true);
  expect(stacking?.insideMenu).toBe(true);
  const beforePath = await shape.locator('svg path').getAttribute('d');
  await gallery.locator('[data-shape-preset="ellipse"]').click();
  await expect(gallery).toHaveCount(0);
  await expect(changeShape).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => shape.locator('svg path').getAttribute('d')).not.toBe(beforePath);

  // Text content is edited by double-clicking the shape, not through a ribbon text field;
  // text styling buttons live in the contextual 文本样式 group
  await expect(page.getByTestId('ribbon-shape-text-shape-text')).toHaveCount(0);
  await expect(page.locator('[data-ribbon-group="shape-text"]')).toHaveCount(1);
  await expect(page.getByTestId('ribbon-shape-text-font-size')).toBeVisible();
  await expect(page.getByTestId('ribbon-shape-text-color')).toBeVisible();
  await expect(page.getByTestId('ribbon-shape-text-bold')).toBeVisible();
  await expect(page.getByTestId('ribbon-shape-text-italic')).toBeVisible();
  await expect(page.getByTestId('ribbon-shape-text-underline')).toBeVisible();
  await expect(page.getByTestId('ribbon-shape-text-align-center')).toBeVisible();

  await page.getByTestId('ribbon-shape-style-shape-fill').click();
  await page.getByRole('button', { name: '#C00000' }).click();
  await expect(shape.locator('svg path')).toHaveAttribute('fill', /#c00000/i);

  // Deleting from the ribbon drops the selection, the contextual tab, and restores 插入
  await page.getByTestId('ribbon-shape-arrange-shape-remove').click();
  await expect(page.getByTestId('sheet-shape')).toHaveCount(0);
  await expect(page.getByRole('tab', { name: '形状格式', exact: true })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: '插入', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('spreadsheet: double-clicking a shape edits its text in place', async ({ page }) => {
  await openEditor(page);
  await insertShape(page);

  const shape = page.getByTestId('sheet-shape');
  const box = await shape.boundingBox();
  if (!box) throw new Error('shape is not laid out');
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

  // Double-click the shape body → inline editor (not the ribbon text box)
  await page.mouse.dblclick(center.x, center.y);
  const editor = page.getByTestId('sheet-shape-text-editor');
  await expect(editor).toBeVisible();
  await expect(editor).toBeFocused();
  await page.keyboard.type('季度汇总');
  await page.keyboard.press('Enter');
  await expect(editor).toHaveCount(0);
  await expect(shape).toContainText('季度汇总');

  // Shape text styling from the contextual ribbon: bold / italic / underline paint the text
  await page.getByTestId('ribbon-shape-text-bold').click();
  await expect(page.getByTestId('ribbon-shape-text-bold')).toHaveAttribute('aria-pressed', 'true');
  const shapeText = shape.getByTestId('sheet-shape-text');
  await expect(shapeText).toHaveCSS('font-weight', '700');
  await page.getByTestId('ribbon-shape-text-italic').click();
  await expect(shapeText).toHaveCSS('font-style', 'italic');
  await page.getByTestId('ribbon-shape-text-underline').click();
  await expect(shapeText).toHaveCSS('text-decoration-line', 'underline');

  // Reopening shows the committed text; Escape also finishes editing with the new text
  await page.mouse.dblclick(center.x, center.y);
  await expect(editor).toBeVisible();
  await expect(editor).toHaveText('季度汇总');
  await page.keyboard.type('（修订）');
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(shape).toContainText('季度汇总（修订）');
});

test('spreadsheet: ribbon bold formats only the selected shape text while editing in place', async ({
  page,
}) => {
  await openEditor(page);
  await insertShape(page);

  const shape = page.getByTestId('sheet-shape');
  const box = await shape.boundingBox();
  if (!box) throw new Error('shape is not laid out');
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.dblclick(center.x, center.y);
  const editor = page.getByTestId('sheet-shape-text-editor');
  await expect(editor).toBeVisible();
  await page.keyboard.type('红绿');
  await page.keyboard.press('Shift+ArrowLeft');

  const bold = page.getByTestId('ribbon-shape-text-bold');
  await bold.click();
  await expect(editor).toBeVisible();
  await expect(editor).toBeFocused();
  await expect(editor.locator('span', { hasText: /^绿$/ })).toHaveCSS('font-weight', '700');
  await expect(editor.locator('span', { hasText: /^红$/ })).toHaveCSS('font-weight', '400');

  await page.keyboard.press('Enter');
  await expect(editor).toHaveCount(0);
  const shapeText = shape.getByTestId('sheet-shape-text');
  await expect(shapeText.locator('span', { hasText: /^绿$/ })).toHaveCSS('font-weight', '700');
  await expect(shapeText.locator('span', { hasText: /^红$/ })).toHaveCSS('font-weight', '400');
});

test('spreadsheet: shape underline stays in sync and formats only newly typed text', async ({
  page,
}) => {
  await openEditor(page);
  await insertShape(page);

  const shape = page.getByTestId('sheet-shape');
  const box = await shape.boundingBox();
  if (!box) throw new Error('shape is not laid out');
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.dblclick(center.x, center.y);
  const editor = page.getByTestId('sheet-shape-text-editor');
  await expect(editor).toBeVisible();
  const toolbar = page.getByRole('toolbar', { name: 'rich text' });
  const ribbonUnderline = page.getByTestId('ribbon-shape-text-underline');
  const ribbonBold = page.getByTestId('ribbon-shape-text-bold');
  const floatUnderline = toolbar.getByRole('button', { name: '下划线' });
  const floatBold = toolbar.getByRole('button', { name: '加粗' });

  await page.keyboard.type('红绿');
  await page.keyboard.press('Shift+ArrowLeft');

  // Floating toolbar first: the ribbon follows the same selection state
  await floatUnderline.click();
  await expect(floatUnderline).toHaveAttribute('aria-pressed', 'true');
  await expect(ribbonUnderline).toHaveAttribute('aria-pressed', 'true');
  await expect(editor.locator('span', { hasText: /^绿$/ })).toHaveCSS(
    'text-decoration-line',
    'underline',
  );
  await expect(editor.locator('span', { hasText: /^红$/ })).toHaveCSS(
    'text-decoration-line',
    'none',
  );

  // Toggling off / on from the ribbon keeps the floating toolbar in sync
  await ribbonUnderline.click();
  await expect(floatUnderline).toHaveAttribute('aria-pressed', 'false');
  await expect(ribbonUnderline).toHaveAttribute('aria-pressed', 'false');
  await ribbonUnderline.click();
  await expect(floatUnderline).toHaveAttribute('aria-pressed', 'true');
  await expect(ribbonUnderline).toHaveAttribute('aria-pressed', 'true');

  // Collapsed caret: bold becomes a pending style for the next typed characters only
  await page.keyboard.press('ArrowRight');
  await ribbonBold.click();
  await expect(ribbonBold).toHaveAttribute('aria-pressed', 'true');
  await expect(floatBold).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.type('新');
  await expect(editor.locator('span', { hasText: /^新$/ })).toHaveCSS('font-weight', '700');
  await expect(editor.locator('span', { hasText: /^新$/ })).toHaveCSS(
    'text-decoration-line',
    'underline',
  );
  await expect(editor.locator('span', { hasText: /^红$/ })).toHaveCSS('font-weight', '400');
  await expect(editor.locator('span', { hasText: /^红$/ })).toHaveCSS(
    'text-decoration-line',
    'none',
  );

  await page.keyboard.press('Enter');
  await expect(editor).toHaveCount(0);
  const shapeText = shape.getByTestId('sheet-shape-text');
  await expect(shapeText.locator('span', { hasText: /^新$/ })).toHaveCSS('font-weight', '700');
  await expect(shapeText.locator('span', { hasText: /^新$/ })).toHaveCSS(
    'text-decoration-line',
    'underline',
  );
  await expect(shapeText.locator('span', { hasText: /^绿$/ })).toHaveCSS(
    'text-decoration-line',
    'underline',
  );
  await expect(shapeText.locator('span', { hasText: /^红$/ })).toHaveCSS(
    'text-decoration-line',
    'none',
  );
});

test('spreadsheet: imported charts do not show the old import notice', async ({ page }) => {
  await page.goto('/tools/spreadsheet-editor?template=sales');
  await expect(page.locator('canvas').first()).toBeVisible();
  await page.waitForTimeout(1500);
  await page.getByTestId('sheet-tabs').getByRole('tab', { name: 'Summary' }).click();
  await page.waitForTimeout(500);

  await expect(page.getByTestId('sheet-chart-overlay')).toHaveCount(1);
  await expect(page.getByText(/已导入.*图表/)).toHaveCount(0);
});

test('spreadsheet: chart settings live in the contextual 图表设置 tab', async ({ page }) => {
  await page.goto('/tools/spreadsheet-editor?template=sales');
  await expect(page.locator('canvas').first()).toBeVisible();
  await page.waitForTimeout(1500);
  await page.getByTestId('sheet-tabs').getByRole('tab', { name: 'Summary' }).click();
  await page.waitForTimeout(500);

  const chart = page.getByTestId('sheet-chart-overlay');
  await expect(chart).toHaveCount(1);
  const before = await chart.boundingBox();
  if (!before) throw new Error('chart is not laid out');
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 + 40, before.y + before.height / 2 + 30, {
    steps: 6,
  });
  await page.mouse.up();
  const after = await chart.boundingBox();
  expect(Math.round(after!.x - before.x)).toBe(40);
  expect(Math.round(after!.y - before.y)).toBe(30);

  await expect(page.getByRole('tab', { name: '图表设置', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  // The overlay renders only the chart: no buttons / inputs / settings popover anymore
  await expect(chart.locator('button')).toHaveCount(0);
  await expect(chart.locator('input')).toHaveCount(0);
  await expect(page.getByTestId('sheet-chart-settings')).toHaveCount(0);

  const title = page.getByTestId('ribbon-chart-text-title').locator('input');
  await title.fill('销售趋势');
  await title.press('Enter');
  await expect(title).toHaveValue('销售趋势');

  const legend = page.getByTestId('ribbon-chart-text-legend').getByRole('combobox');
  await legend.click();
  await page.getByRole('option', { name: '顶部' }).click();
  await expect(legend).toContainText('顶部');

  const gridlines = page.getByTestId('ribbon-chart-labels-gridlines');
  await expect(gridlines).toHaveAttribute('aria-pressed', 'true');
  await gridlines.click();
  await expect(gridlines).toHaveAttribute('aria-pressed', 'false');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('ribbon-chart-actions-export-png').click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^chart-.*\.png$/);

  await page.getByTestId('ribbon-chart-actions-remove').click();
  await expect(chart).toHaveCount(0);
  await expect(page.getByRole('tab', { name: '图表设置', exact: true })).toHaveCount(0);
});

test('spreadsheet: shapes export as native xdr:sp anchors', async ({ page }) => {
  await openEditor(page);
  await insertShape(page, 'ellipse');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    (async () => {
      await page.getByTestId('menubar-more').click();
      await page
        .getByRole('menu')
        .getByRole('menuitem', { name: '导出 Excel (.xlsx)' })
        .first()
        .click();
    })(),
  ]);
  const target = test.info().outputPath('shapes.xlsx');
  await download.saveAs(target);

  const zip = await JSZip.loadAsync(await readFile(target));
  const drawingPath = Object.keys(zip.files).find(
    (name) => name.startsWith('xl/drawings/drawing') && name.endsWith('.xml'),
  );
  expect(drawingPath).toBeDefined();
  const drawing = (await zip.file(drawingPath!)?.async('string')) ?? '';
  expect(drawing).toContain('<xdr:oneCellAnchor>');
  expect(drawing).toContain('<xdr:sp ');
  expect(drawing).toContain('<a:prstGeom prst="ellipse"');
});

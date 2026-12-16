import { expect, test, type Page } from '@playwright/test';

// The UI follows the browser locale; assertions rely on Simplified Chinese copy
test.use({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });

/**
 * Office-style ribbon e2e.
 *
 * Proves the three things that only a browser can prove:
 * 1. Univer's built-in ribbon is really gone (not merely hidden) while the formula bar survives.
 * 2. The custom ribbon drives the grid: toggles reflect the selection format through the facade.
 * 3. The Office collapse behaviour works (tab strip only + flyout panel).
 */

async function openSheet(page: Page): Promise<void> {
  await page.goto('/tools/spreadsheet-editor');
  await expect(page.locator('.sheet-canvas')).toBeVisible();
  await expect(page.locator('canvas[id^="univer-sheet-main-canvas"]').first()).toBeVisible();
  // Give the grid a real selection (A1 is selected by default, but the facade only reports a range
  // once the render unit has received a pointer event)
  await page.locator('.sheet-canvas').click({ position: { x: 220, y: 160 } });
}

/** Toggle a command and read back its pressed state after the mutation round-trip */
async function expectToggle(page: Page, testId: string, pressed: 'true' | 'false'): Promise<void> {
  await expect(page.getByTestId(testId)).toHaveAttribute('aria-pressed', pressed);
}

test.describe('word processor ribbon', () => {
  test('six Office tabs replace the flat toolbar', async ({ page }) => {
    await page.goto('/tools/rich-text-editor');
    await expect(page.locator('.tiptap')).toBeVisible();

    await expect(page.getByTestId('word-ribbon')).toBeVisible();
    for (const tab of ['开始', '插入', '页面布局', '引用', '审阅', '视图']) {
      await expect(page.getByRole('tab', { name: tab, exact: true })).toBeVisible();
    }
    // Group captions use the Office vocabulary
    await expect(page.getByText('字体', { exact: true })).toBeVisible();
    await expect(page.getByText('段落', { exact: true })).toBeVisible();
  });

  test('bold is a toggle that reflects the caret', async ({ page }) => {
    await page.goto('/tools/rich-text-editor');
    await page.locator('.tiptap').click();
    await page.keyboard.type('Ribbon');

    // Select the typed text: bolding with a collapsed caret only arms the mark for the next characters
    await page.keyboard.press('ControlOrMeta+a');
    const bold = page.getByTestId('ribbon-font-bold');
    await expect(bold).toHaveAttribute('aria-pressed', 'false');
    await bold.click();
    await expect(bold).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.tiptap strong')).toHaveCount(1);
    await bold.click();
    await expect(bold).toHaveAttribute('aria-pressed', 'false');
  });

  test('the view tab owns the ruler and the zoom level', async ({ page }) => {
    await page.goto('/tools/rich-text-editor');
    await expect(page.locator('.tiptap')).toBeVisible();

    await page.getByRole('tab', { name: '视图', exact: true }).click();
    const ruler = page.getByRole('button', { name: '标尺', exact: true });
    await expect(ruler).toHaveAttribute('aria-pressed', 'true');
    await ruler.click();
    await expect(page.getByTestId('rich-text-ruler')).toHaveCount(0);
  });

  test('selecting a shape opens the contextual 形状格式 tab, not a second toolbar', async ({
    page,
  }) => {
    await page.goto('/tools/rich-text-editor');
    await expect(page.locator('.tiptap')).toBeVisible();

    // Preset in the shared insert panel → drag on the page (the panel only arms the draw layer).
    const shape = page.locator('.tiptap .rte-shape-node');
    const armShape = async () => {
      await page.getByRole('tab', { name: '插入', exact: true }).click();
      await page.getByRole('button', { name: '形状', exact: true }).click();
      const panel = page.getByTestId('insert-panel');
      await expect(panel).toBeVisible();
      await panel.locator('[data-shape-preset="roundRect"]').click();
      await expect(panel).toHaveCount(0);
    };
    const drawShape = async () => {
      const surface = await page.locator('.tiptap').boundingBox();
      if (!surface) throw new Error('editor is not laid out');
      await page.mouse.move(surface.x + 120, surface.y + 120);
      await page.mouse.down();
      await page.mouse.move(surface.x + 320, surface.y + 240, { steps: 8 });
      await page.mouse.up();
    };
    await expect(async () => {
      if ((await shape.count()) === 0) {
        await armShape();
        await drawShape();
      }
      await expect(shape).toHaveCount(1, { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    // No leftover flat toolbar: shape formatting lives on the ribbon
    await expect(page.getByTestId('rich-text-shape-format-bar')).toHaveCount(0);
    await expect(page.getByRole('tab', { name: '形状格式', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    // The context tab drives the node attributes (fill lives in the colour item's swatch)
    await page.getByTestId('ribbon-shape-style-shape-fill').click();
    await page.getByRole('button', { name: '#C00000' }).click();
    await expect(shape).toHaveAttribute('data-shape-fill', '#c00000');

    // 更改形状 opens the same visual gallery as 插入 → 形状 (no preset codes in a text menu)
    await page.getByRole('button', { name: '更改形状', exact: true }).click();
    // 更改形状 opens the shared visual shape library, matching the word processor
    const gallery = page.getByTestId('shape-change-menu');
    await expect(gallery).toBeVisible();
    await gallery.locator('[data-shape-preset="ellipse"]').click();
    await expect(shape).toHaveAttribute('data-shape-prst', 'ellipse');
    await expect(gallery).toHaveCount(0);

    // Text is edited in place: double-click the shape, type, commit by clicking outside
    const box = await shape.boundingBox();
    if (!box) throw new Error('shape is not laid out');
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    const textEditor = page.getByTestId('rich-text-shape-text-editor');
    await expect(textEditor).toBeVisible();
    await page.keyboard.type('季度汇总');
    await page.locator('.tiptap p').first().click();
    await expect(textEditor).toHaveCount(0);
    await expect(shape).toHaveAttribute('data-shape-text', '季度汇总');

    // Leaving the shape drops the tab and returns to the tab the user was on (插入), not a hard-coded 开始
    await expect(page.getByRole('tab', { name: '形状格式', exact: true })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: '插入', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  test('word processor shape inline editor formats selected text as rich runs', async ({
    page,
  }) => {
    await page.goto('/tools/rich-text-editor');
    await expect(page.locator('.tiptap')).toBeVisible();
    await page.getByRole('tab', { name: '插入', exact: true }).click();
    await page.getByRole('button', { name: '形状', exact: true }).click();
    const panel = page.getByTestId('insert-panel');
    await panel.locator('[data-shape-preset="roundRect"]').click();
    const shape = page.locator('.tiptap .rte-shape-node');
    await expect(async () => {
      const surface = await page.locator('.tiptap').boundingBox();
      if (!surface) throw new Error('editor is not laid out');
      if ((await shape.count()) === 0) {
        await page.mouse.move(surface.x + 120, surface.y + 120);
        await page.mouse.down();
        await page.mouse.move(surface.x + 320, surface.y + 240, { steps: 8 });
        await page.mouse.up();
      }
      await expect(shape).toHaveCount(1, { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await shape.click();
    await expect(page.getByTestId('rich-text-shape-frame')).toBeVisible();
    await expect(page.getByRole('tab', { name: '形状格式', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    const box = await shape.boundingBox();
    if (!box) throw new Error('shape is not laid out');
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    const editor = page.getByTestId('rich-text-shape-text-editor');
    await expect(editor).toBeVisible();
    await page.keyboard.type('红绿');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.locator('[data-rich-text-toolbar="true"] button').first().click();
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(editor).toHaveCount(0);

    await expect(shape).toHaveAttribute('data-shape-text', '红绿');
    const raw = await shape.getAttribute('data-shape-text-runs');
    expect(raw).toBeTruthy();
    const runs = JSON.parse(raw!) as { text: string; bold?: boolean }[];
    expect(runs[0]).toMatchObject({ text: '红' });
    expect(runs[0]?.bold).toBeFalsy();
    expect(runs[1]).toMatchObject({ text: '绿', bold: true });
    await expect(shape.locator('.rte-shape-run').nth(1)).toHaveCSS('font-weight', '700');
    await expect(shape.locator('.rte-shape-run').nth(0)).toHaveCSS('font-weight', '400');
  });

  test('word processor shape inline editor keeps editing while bold is applied from the ribbon', async ({
    page,
  }) => {
    await page.goto('/tools/rich-text-editor');
    await expect(page.locator('.tiptap')).toBeVisible();
    await page.getByRole('tab', { name: '插入', exact: true }).click();
    await page.getByRole('button', { name: '形状', exact: true }).click();
    const panel = page.getByTestId('insert-panel');
    await panel.locator('[data-shape-preset="roundRect"]').click();
    const shape = page.locator('.tiptap .rte-shape-node');
    await expect(async () => {
      const surface = await page.locator('.tiptap').boundingBox();
      if (!surface) throw new Error('editor is not laid out');
      if ((await shape.count()) === 0) {
        await page.mouse.move(surface.x + 120, surface.y + 120);
        await page.mouse.down();
        await page.mouse.move(surface.x + 320, surface.y + 240, { steps: 8 });
        await page.mouse.up();
      }
      await expect(shape).toHaveCount(1, { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await shape.click();
    await expect(page.getByTestId('rich-text-shape-frame')).toBeVisible();
    const box = await shape.boundingBox();
    if (!box) throw new Error('shape is not laid out');
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    const editor = page.getByTestId('rich-text-shape-text-editor');
    await expect(editor).toBeVisible();
    await page.keyboard.type('红绿');
    await page.keyboard.press('Shift+ArrowLeft');

    const ribbonBold = page.getByTestId('ribbon-shape-text-shape-bold');
    await expect(ribbonBold).toBeVisible();
    await ribbonBold.click();
    await expect(editor).toBeVisible();
    await expect(editor.locator('.rte-shape-text-editor__body')).toBeFocused();
    await expect(editor.locator('span', { hasText: /^绿$/ })).toHaveCSS('font-weight', '700');
    await expect(editor.locator('span', { hasText: /^红$/ })).toHaveCSS('font-weight', '400');

    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(editor).toHaveCount(0);
    const raw = await shape.getAttribute('data-shape-text-runs');
    expect(raw).toBeTruthy();
    const runs = JSON.parse(raw!) as { text: string; bold?: boolean }[];
    expect(runs[0]).toMatchObject({ text: '红' });
    expect(runs[0]?.bold).toBeFalsy();
    expect(runs[1]).toMatchObject({ text: '绿', bold: true });
  });

  test('word processor shape underline stays in sync and formats only newly typed text', async ({
    page,
  }) => {
    await page.goto('/tools/rich-text-editor');
    await expect(page.locator('.tiptap')).toBeVisible();
    await page.getByRole('tab', { name: '插入', exact: true }).click();
    await page.getByRole('button', { name: '形状', exact: true }).click();
    const panel = page.getByTestId('insert-panel');
    await panel.locator('[data-shape-preset="roundRect"]').click();
    const shape = page.locator('.tiptap .rte-shape-node');
    await expect(async () => {
      const surface = await page.locator('.tiptap').boundingBox();
      if (!surface) throw new Error('editor is not laid out');
      if ((await shape.count()) === 0) {
        await page.mouse.move(surface.x + 120, surface.y + 120);
        await page.mouse.down();
        await page.mouse.move(surface.x + 320, surface.y + 240, { steps: 8 });
        await page.mouse.up();
      }
      await expect(shape).toHaveCount(1, { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await shape.click();
    await expect(page.getByTestId('rich-text-shape-frame')).toBeVisible();
    const box = await shape.boundingBox();
    if (!box) throw new Error('shape is not laid out');
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    const editor = page.getByTestId('rich-text-shape-text-editor');
    await expect(editor).toBeVisible();
    const body = editor.locator('.rte-shape-text-editor__body');
    const toolbar = editor.locator('[data-rich-text-toolbar="true"]');
    const ribbonUnderline = page.getByTestId('ribbon-shape-text-shape-underline');
    const ribbonBold = page.getByTestId('ribbon-shape-text-shape-bold');
    const floatUnderline = toolbar.getByRole('button', { name: '下划线' });
    const floatBold = toolbar.getByRole('button', { name: '加粗' });

    await page.keyboard.type('红绿');
    await page.keyboard.press('Shift+ArrowLeft');

    // Ribbon underline formats the selected range and the floating toolbar reflects it
    await ribbonUnderline.click();
    await expect(ribbonUnderline).toHaveAttribute('aria-pressed', 'true');
    await expect(floatUnderline).toHaveAttribute('aria-pressed', 'true');
    await expect(body.locator('span', { hasText: /^绿$/ })).toHaveCSS(
      'text-decoration-line',
      'underline',
    );
    await expect(body.locator('span', { hasText: /^红$/ })).toHaveCSS(
      'text-decoration-line',
      'none',
    );

    // The floating toolbar toggles the same state back, and the ribbon follows
    await floatUnderline.click();
    await expect(ribbonUnderline).toHaveAttribute('aria-pressed', 'false');
    await expect(floatUnderline).toHaveAttribute('aria-pressed', 'false');
    await expect(body.locator('span')).toHaveCount(1);
    await expect(body.locator('span')).toHaveText('红绿');
    await expect(body.locator('span')).toHaveCSS('text-decoration-line', 'none');
    await floatUnderline.click();
    await expect(ribbonUnderline).toHaveAttribute('aria-pressed', 'true');
    await expect(floatUnderline).toHaveAttribute('aria-pressed', 'true');

    // Collapsed caret: bold only styles what is typed next, never the existing text
    await page.keyboard.press('ArrowRight');
    await ribbonBold.click();
    await expect(ribbonBold).toHaveAttribute('aria-pressed', 'true');
    await expect(floatBold).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.type('新');
    await expect(body.locator('span', { hasText: /^新$/ })).toHaveCSS('font-weight', '700');
    await expect(body.locator('span', { hasText: /^新$/ })).toHaveCSS(
      'text-decoration-line',
      'underline',
    );
    await expect(body.locator('span', { hasText: /^红$/ })).toHaveCSS('font-weight', '400');
    await expect(body.locator('span', { hasText: /^红$/ })).toHaveCSS(
      'text-decoration-line',
      'none',
    );

    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(editor).toHaveCount(0);
    const raw = await shape.getAttribute('data-shape-text-runs');
    expect(raw).toBeTruthy();
    const runs = JSON.parse(raw!) as { text: string; bold?: boolean; underline?: boolean }[];
    expect(runs.find((run) => run.text === '红')?.bold).toBeFalsy();
    expect(runs.find((run) => run.text === '红')?.underline).toBeFalsy();
    expect(runs.find((run) => run.text === '绿')?.underline).toBe(true);
    expect(runs.find((run) => run.text === '绿')?.bold).toBeFalsy();
    expect(runs.find((run) => run.text === '新')).toMatchObject({ bold: true, underline: true });
    await expect(shape.locator('.rte-shape-run', { hasText: /^绿$/ })).toHaveCSS(
      'text-decoration-line',
      'underline',
    );
  });

  test('word processor 开始 tab font commands format the shape inline selection', async ({
    page,
  }) => {
    await page.goto('/tools/rich-text-editor');
    await expect(page.locator('.tiptap')).toBeVisible();
    await page.getByRole('tab', { name: '插入', exact: true }).click();
    await page.getByRole('button', { name: '形状', exact: true }).click();
    const panel = page.getByTestId('insert-panel');
    await panel.locator('[data-shape-preset="roundRect"]').click();
    const shape = page.locator('.tiptap .rte-shape-node');
    await expect(async () => {
      const surface = await page.locator('.tiptap').boundingBox();
      if (!surface) throw new Error('editor is not laid out');
      if ((await shape.count()) === 0) {
        await page.mouse.move(surface.x + 120, surface.y + 120);
        await page.mouse.down();
        await page.mouse.move(surface.x + 320, surface.y + 240, { steps: 8 });
        await page.mouse.up();
      }
      await expect(shape).toHaveCount(1, { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await shape.click();
    await expect(page.getByTestId('rich-text-shape-frame')).toBeVisible();
    const box = await shape.boundingBox();
    if (!box) throw new Error('shape is not laid out');
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    const editor = page.getByTestId('rich-text-shape-text-editor');
    await expect(editor).toBeVisible();
    const body = editor.locator('.rte-shape-text-editor__body');
    await page.keyboard.type('红绿');
    await page.keyboard.press('Shift+ArrowLeft');

    // Leaving the contextual tab for 开始 must keep editing and format the shape selection
    await page.getByRole('tab', { name: '开始', exact: true }).click();
    await expect(editor).toBeVisible();
    const underline = page.getByTestId('ribbon-font-underline');
    const bold = page.getByTestId('ribbon-font-bold');
    await underline.click();
    await expect(underline).toHaveAttribute('aria-pressed', 'true');
    await bold.click();
    await expect(bold).toHaveAttribute('aria-pressed', 'true');
    await expect(body).toBeFocused();
    await expect(body.locator('span', { hasText: /^绿$/ })).toHaveCSS(
      'text-decoration-line',
      'underline',
    );
    await expect(body.locator('span', { hasText: /^绿$/ })).toHaveCSS('font-weight', '700');
    await expect(body.locator('span', { hasText: /^红$/ })).toHaveCSS(
      'text-decoration-line',
      'none',
    );
    await expect(body.locator('span', { hasText: /^红$/ })).toHaveCSS('font-weight', '400');

    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(editor).toHaveCount(0);
    const raw = await shape.getAttribute('data-shape-text-runs');
    expect(raw).toBeTruthy();
    const runs = JSON.parse(raw!) as { text: string; bold?: boolean; underline?: boolean }[];
    expect(runs.find((run) => run.text === '绿')).toMatchObject({
      bold: true,
      underline: true,
    });
    expect(runs.find((run) => run.text === '红')?.underline).toBeFalsy();
    // The body paragraph itself was never touched by the shape formatting commands
    await expect(page.locator('.tiptap p u')).toHaveCount(0);
    await expect(page.locator('.tiptap p strong')).toHaveCount(0);
  });

  test('word processor rich shape runs keep partial underline when the shape base is underlined', async ({
    page,
  }) => {
    await page.goto('/tools/rich-text-editor');
    await expect(page.locator('.tiptap')).toBeVisible();
    await page.getByRole('tab', { name: '插入', exact: true }).click();
    await page.getByRole('button', { name: '形状', exact: true }).click();
    const panel = page.getByTestId('insert-panel');
    await panel.locator('[data-shape-preset="roundRect"]').click();
    const shape = page.locator('.tiptap .rte-shape-node');
    await expect(async () => {
      const surface = await page.locator('.tiptap').boundingBox();
      if (!surface) throw new Error('editor is not laid out');
      if ((await shape.count()) === 0) {
        await page.mouse.move(surface.x + 120, surface.y + 120);
        await page.mouse.down();
        await page.mouse.move(surface.x + 320, surface.y + 240, { steps: 8 });
        await page.mouse.up();
      }
      await expect(shape).toHaveCount(1, { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await shape.click();
    await page.getByTestId('ribbon-shape-text-shape-underline').click();
    const box = await shape.boundingBox();
    if (!box) throw new Error('shape is not laid out');
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    const editor = page.getByTestId('rich-text-shape-text-editor');
    await expect(editor).toBeVisible();
    const body = editor.locator('.rte-shape-text-editor__body');
    await page.keyboard.type('红绿');
    await page.keyboard.press('Shift+ArrowLeft');
    const floatUnderline = editor
      .locator('[data-rich-text-toolbar="true"]')
      .getByRole('button', { name: '下划线' });
    await expect(floatUnderline).toHaveAttribute('aria-pressed', 'true');
    await floatUnderline.click();
    await expect(floatUnderline).toHaveAttribute('aria-pressed', 'false');
    // Only 红 stays underlined: the editable root must not propagate the base decoration
    await expect(body).toHaveCSS('text-decoration-line', 'none');
    await expect(body.locator('span', { hasText: /^红$/ })).toHaveCSS(
      'text-decoration-line',
      'underline',
    );
    await expect(body.locator('span', { hasText: /^绿$/ })).toHaveCSS(
      'text-decoration-line',
      'none',
    );

    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(editor).toHaveCount(0);
    await expect(shape.locator('.rte-shape-text')).toHaveCSS('text-decoration-line', 'none');
    await expect(shape.locator('.rte-shape-run', { hasText: /^红$/ })).toHaveCSS(
      'text-decoration-line',
      'underline',
    );
    await expect(shape.locator('.rte-shape-run', { hasText: /^绿$/ })).toHaveCSS(
      'text-decoration-line',
      'none',
    );
  });

  test('word processor body typing keeps the pending underline after a ribbon click', async ({
    page,
  }) => {
    await page.goto('/tools/rich-text-editor');
    const body = page.locator('.tiptap');
    await expect(body).toBeVisible();
    await body.click();
    await page.keyboard.type('红');
    const underline = page.getByTestId('ribbon-font-underline');
    await underline.click();
    await expect(underline).toHaveAttribute('aria-pressed', 'true');
    await expect(body).toBeFocused();
    await page.keyboard.type('绿');
    await expect(body.locator('u', { hasText: '绿' })).toHaveCount(1);
    await expect(body.locator('u', { hasText: '红' })).toHaveCount(0);
  });

  test('a table opens the contextual 表格工具 tab and restores the previous tab (P0-6)', async ({
    page,
  }) => {
    await page.goto('/tools/rich-text-editor');
    await page.locator('.tiptap').click();
    await page.keyboard.type('表格前的段落');
    await page.keyboard.press('Enter');

    await page.getByRole('tab', { name: '插入', exact: true }).click();
    await page.getByTestId('ribbon-tables-insert-table').click();
    await expect(page.locator('.tiptap table')).toHaveCount(1);
    const tableTab = page.getByRole('tab', { name: '表格工具', exact: true });
    await expect(tableTab).toHaveAttribute('aria-selected', 'true');

    // The commands left 开始 but keep working from their own tab
    await page.getByTestId('ribbon-table-row-below').click();
    await expect(page.locator('.tiptap table tr')).toHaveCount(4);

    // Caret back in the paragraph before the table → contextual tab disappears, 插入 restored.
    // Retried as a unit: under load the click can land while the row-insert dispatch is still
    // settling, leaving the caret inside the table and the contextual tab legitimately open.
    await expect(async () => {
      await page.locator('.tiptap p').first().click();
      await expect(tableTab).toHaveCount(0, { timeout: 1_500 });
    }).toPass({ timeout: 15_000 });
    await expect(page.getByRole('tab', { name: '插入', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  test('a picture opens the contextual 图片格式 tab and restores the previous tab (P0-6)', async ({
    page,
  }) => {
    await page.goto('/tools/rich-text-editor');
    await page.locator('.tiptap').click();
    await page.keyboard.type('图片前的段落');
    await page.keyboard.press('Enter');

    await page.setInputFiles('input[type="file"][accept="image/*"]', {
      name: 'dot.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAKUlEQVR42u3NMQEAAAgDoC251a3gLwSgcyfTVFVVVVVVVVVVVVVVVVVV1S8DLQABAVXMpwAAAABJRU5ErkJggg==',
        'base64',
      ),
    });
    await page.locator('.tiptap img').first().waitFor();
    const pictureTab = page.getByRole('tab', { name: '图片格式', exact: true });
    await expect(pictureTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('ribbon-image-layout-image-align-center')).toBeVisible();

    // Caret back in the paragraph without the image → contextual tab disappears, 开始 restored
    await page.locator('.tiptap p').first().click();
    await expect(pictureTab).toHaveCount(0);
    await expect(page.getByRole('tab', { name: '开始', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });
});

test.describe('slide editor ribbon', () => {
  test('eight Office tabs and an insert tab that really inserts', async ({ page }) => {
    await page.goto('/tools/slide-editor');
    await expect(page.getByLabel('slide canvas')).toBeVisible();

    await expect(page.getByTestId('slide-ribbon')).toBeVisible();
    for (const tab of ['开始', '插入', '绘图', '设计', '动画', '幻灯片放映', '审阅', '视图']) {
      await expect(page.getByRole('tab', { name: tab, exact: true })).toBeVisible();
    }

    await page.getByRole('tab', { name: '插入', exact: true }).click();
    await page.getByRole('button', { name: '文本框' }).click();
    await expect(page.getByText('已选中 1 个元素')).toBeVisible();
  });

  test('formatting commands stay on the home tab and disable without a selection', async ({
    page,
  }) => {
    await page.goto('/tools/slide-editor');
    await expect(page.getByLabel('slide canvas')).toBeVisible();

    const bold = page.getByTestId('ribbon-font-bold');
    await expect(bold).toBeDisabled();

    await page.getByRole('tab', { name: '插入', exact: true }).click();
    await page.getByRole('button', { name: '文本框' }).click();
    await page.getByRole('tab', { name: '开始', exact: true }).click();
    await expect(bold).toBeEnabled();
    await bold.click();
    await expect(bold).toHaveAttribute('aria-pressed', 'true');
  });

  test('shape selection opens the contextual 形状格式 tab and double-click edits text', async ({
    page,
  }) => {
    await page.goto('/tools/slide-editor');
    const canvas = page.getByLabel('slide canvas');
    await expect(canvas).toBeVisible();
    await expect.poll(() => page.locator('canvas').count()).toBeGreaterThanOrEqual(3);

    // Insert a preset shape by drawing on the canvas (pick-then-draw)
    await page.getByRole('tab', { name: '插入', exact: true }).click();
    await page.getByRole('button', { name: '形状', exact: true }).click();
    const panel = page.getByTestId('insert-panel');
    await expect(panel).toBeVisible();
    await panel.locator('[data-shape-preset="rect"]').click();
    await expect(panel).toHaveCount(0);

    const box = await canvas.boundingBox();
    if (!box) throw new Error('slide canvas is not laid out');
    const centerX = box.x + box.width / 2;
    const centerY = box.y + box.height / 2;
    await page.mouse.move(centerX - 110, centerY - 70);
    await page.mouse.down();
    await page.mouse.move(centerX + 110, centerY + 70, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByText('已选中 1 个元素')).toBeVisible();

    // Selecting the shape activates the contextual 形状格式 tab (not a second toolbar)
    const shapeTab = page.getByRole('tab', { name: '形状格式', exact: true });
    await expect(shapeTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('ribbon-shape-change-change-shape')).toBeVisible();
    await expect(page.getByTestId('ribbon-shape-style-stroke-width')).toBeVisible();
    await expect(page.getByTestId('ribbon-shape-text-bold')).toBeVisible();
    // The generic arrange / grouping / lock buttons stay on 开始, not in shape properties
    await expect(page.locator('[data-ribbon-group="arrange"]')).toHaveCount(0);
    await expect(page.getByTestId('ribbon-arrange-bring-front')).toHaveCount(0);
    await expect(page.getByTestId('ribbon-arrange-group')).toHaveCount(0);
    await expect(page.getByTestId('ribbon-arrange-lock')).toHaveCount(0);

    // 更改形状 swaps the preset geometry through the same visual gallery as the word processor
    const changeShape = page.getByTestId('ribbon-shape-change-change-shape');
    await changeShape.click();
    const gallery = page.getByTestId('shape-change-menu');
    await expect(gallery).toBeVisible();
    await expect(changeShape).toHaveAttribute('aria-pressed', 'true');
    await gallery.locator('[data-shape-preset="ellipse"]').click();
    await expect(gallery).toHaveCount(0);
    await expect(changeShape).toHaveAttribute('aria-pressed', 'false');

    // 形状样式: fill / outline width / opacity / shadow
    await page.getByTestId('ribbon-shape-style-fill').click();
    await page.getByRole('button', { name: '#C00000' }).click();
    await expect(
      page.getByTestId('ribbon-shape-style-fill').locator('span[aria-hidden="true"]'),
    ).toHaveCSS('background-color', 'rgb(192, 0, 0)');

    const strokeWidth = page.getByTestId('ribbon-shape-style-stroke-width').getByRole('combobox');
    await strokeWidth.click();
    await page.getByRole('listbox').getByRole('option', { name: '4', exact: true }).click();
    await expect(strokeWidth).toContainText('4');

    const opacity = page.getByTestId('ribbon-shape-style-opacity').getByRole('combobox');
    await opacity.click();
    await page.getByRole('listbox').getByRole('option', { name: '50', exact: true }).click();
    await expect(opacity).toContainText('50');

    const shadow = page.getByTestId('ribbon-shape-style-shadow');
    await expect(shadow).toHaveAttribute('aria-pressed', 'false');
    await shadow.click();
    await expect(shadow).toHaveAttribute('aria-pressed', 'true');

    // Double-click the empty shape → inline text editing, commit with Cmd/Ctrl+Enter
    await page.mouse.dblclick(centerX, centerY);
    const editor = page.getByLabel('edit text');
    await expect(editor).toBeVisible();
    await expect(editor).toBeFocused();
    await page.keyboard.type('季度汇总');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(editor).toHaveCount(0);

    // The text now belongs to the shape body: reopening shows it
    await page.mouse.dblclick(centerX, centerY);
    await expect(editor).toBeVisible();
    await expect(editor).toBeFocused();
    await expect(editor).toHaveText('季度汇总');
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);

    // Contextual text formatting still drives the shape text
    const bold = page.getByTestId('ribbon-shape-text-bold');
    await bold.click();
    await expect(bold).toHaveAttribute('aria-pressed', 'true');

    // Clicking blank canvas drops the shape tab and restores the previous base tab (插入)
    await page.mouse.click(box.x + box.width - 30, box.y + box.height / 2);
    await expect(shapeTab).toHaveCount(0);
    await expect(page.getByRole('tab', { name: '插入', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  test('slide inline editor keeps per-selection rich formatting after commit', async ({ page }) => {
    await page.goto('/tools/slide-editor');
    const canvas = page.getByLabel('slide canvas');
    await expect(canvas).toBeVisible();
    await expect.poll(() => page.locator('canvas').count()).toBeGreaterThanOrEqual(3);

    await page.getByRole('tab', { name: '插入', exact: true }).click();
    await page.getByRole('button', { name: '形状', exact: true }).click();
    const panel = page.getByTestId('insert-panel');
    await panel.locator('[data-shape-preset="rect"]').click();
    const box = await canvas.boundingBox();
    if (!box) throw new Error('slide canvas is not laid out');
    const centerX = box.x + box.width / 2;
    const centerY = box.y + box.height / 2;
    await page.mouse.move(centerX - 110, centerY - 70);
    await page.mouse.down();
    await page.mouse.move(centerX + 110, centerY + 70, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByText('已选中 1 个元素')).toBeVisible();

    await page.mouse.dblclick(centerX, centerY);
    const editor = page.getByLabel('edit text');
    await expect(editor).toBeVisible();
    await expect(editor).toBeFocused();
    await page.keyboard.type('红绿');
    // Select only the second character and make it bold through the inline toolbar
    await page.keyboard.press('Shift+ArrowLeft');
    const toolbar = page.getByRole('toolbar', { name: 'text format' });
    await toolbar.getByRole('button', { name: '加粗' }).click();
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(editor).toHaveCount(0);

    // Reopening shows the committed runs with only the selected range bold
    await page.mouse.dblclick(centerX, centerY);
    await expect(editor).toBeVisible();
    await expect(editor.locator('span', { hasText: /^绿$/ })).toHaveCSS('font-weight', '700');
    await expect(editor.locator('span', { hasText: /^红$/ })).toHaveCSS('font-weight', '400');
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
  });

  test('slide shape inline editor keeps editing while bold is applied from the ribbon', async ({
    page,
  }) => {
    await page.goto('/tools/slide-editor');
    const canvas = page.getByLabel('slide canvas');
    await expect(canvas).toBeVisible();
    await expect.poll(() => page.locator('canvas').count()).toBeGreaterThanOrEqual(3);

    await page.getByRole('tab', { name: '插入', exact: true }).click();
    await page.getByRole('button', { name: '形状', exact: true }).click();
    const panel = page.getByTestId('insert-panel');
    await panel.locator('[data-shape-preset="rect"]').click();
    const box = await canvas.boundingBox();
    if (!box) throw new Error('slide canvas is not laid out');
    const centerX = box.x + box.width / 2;
    const centerY = box.y + box.height / 2;
    await page.mouse.move(centerX - 110, centerY - 70);
    await page.mouse.down();
    await page.mouse.move(centerX + 110, centerY + 70, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByText('已选中 1 个元素')).toBeVisible();

    await page.mouse.dblclick(centerX, centerY);
    const editor = page.getByLabel('edit text');
    await expect(editor).toBeVisible();
    await expect(editor).toBeFocused();
    await page.keyboard.type('红绿');
    await page.keyboard.press('Shift+ArrowLeft');

    const ribbonBold = page.getByTestId('ribbon-shape-text-bold');
    await expect(ribbonBold).toBeVisible();
    await ribbonBold.click();
    await expect(editor).toBeVisible();
    await expect(editor).toBeFocused();
    await expect(editor.locator('span', { hasText: /^绿$/ })).toHaveCSS('font-weight', '700');
    await expect(editor.locator('span', { hasText: /^红$/ })).toHaveCSS('font-weight', '400');

    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(editor).toHaveCount(0);

    await page.mouse.dblclick(centerX, centerY);
    await expect(editor).toBeVisible();
    await expect(editor).toBeFocused();
    await expect(editor.locator('span', { hasText: /^绿$/ })).toHaveCSS('font-weight', '700');
    await expect(editor.locator('span', { hasText: /^红$/ })).toHaveCSS('font-weight', '400');
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
  });
  test('slide shape underline stays in sync and formats only newly typed text', async ({
    page,
  }) => {
    await page.goto('/tools/slide-editor');
    const canvas = page.getByLabel('slide canvas');
    await expect(canvas).toBeVisible();
    await expect.poll(() => page.locator('canvas').count()).toBeGreaterThanOrEqual(3);

    await page.getByRole('tab', { name: '插入', exact: true }).click();
    await page.getByRole('button', { name: '形状', exact: true }).click();
    const panel = page.getByTestId('insert-panel');
    await panel.locator('[data-shape-preset="rect"]').click();
    const box = await canvas.boundingBox();
    if (!box) throw new Error('slide canvas is not laid out');
    const centerX = box.x + box.width / 2;
    const centerY = box.y + box.height / 2;
    await page.mouse.move(centerX - 110, centerY - 70);
    await page.mouse.down();
    await page.mouse.move(centerX + 110, centerY + 70, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByText('已选中 1 个元素')).toBeVisible();

    await page.mouse.dblclick(centerX, centerY);
    const editor = page.getByLabel('edit text');
    await expect(editor).toBeVisible();
    const toolbar = page.getByRole('toolbar', { name: 'text format' });
    const ribbonUnderline = page.getByTestId('ribbon-shape-text-underline');
    const ribbonBold = page.getByTestId('ribbon-shape-text-bold');
    const floatUnderline = toolbar.getByRole('button', { name: '下划线' });
    const floatBold = toolbar.getByRole('button', { name: '加粗' });

    await page.keyboard.type('红绿');
    await page.keyboard.press('Shift+ArrowLeft');

    await ribbonUnderline.click();
    await expect(ribbonUnderline).toHaveAttribute('aria-pressed', 'true');
    await expect(floatUnderline).toHaveAttribute('aria-pressed', 'true');
    await expect(editor.locator('span', { hasText: /^绿$/ })).toHaveCSS(
      'text-decoration-line',
      'underline',
    );
    await expect(editor.locator('span', { hasText: /^红$/ })).toHaveCSS(
      'text-decoration-line',
      'none',
    );

    await floatUnderline.click();
    await expect(ribbonUnderline).toHaveAttribute('aria-pressed', 'false');
    await expect(floatUnderline).toHaveAttribute('aria-pressed', 'false');
    await floatUnderline.click();
    await expect(ribbonUnderline).toHaveAttribute('aria-pressed', 'true');
    await expect(floatUnderline).toHaveAttribute('aria-pressed', 'true');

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

    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(editor).toHaveCount(0);
    await page.mouse.dblclick(centerX, centerY);
    await expect(editor).toBeVisible();
    await expect(editor.locator('span', { hasText: /^新$/ })).toHaveCSS('font-weight', '700');
    await expect(editor.locator('span', { hasText: /^新$/ })).toHaveCSS(
      'text-decoration-line',
      'underline',
    );
    await expect(editor.locator('span', { hasText: /^绿$/ })).toHaveCSS(
      'text-decoration-line',
      'underline',
    );
    await expect(editor.locator('span', { hasText: /^红$/ })).toHaveCSS(
      'text-decoration-line',
      'none',
    );
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
  });
});

test.describe('spreadsheet ribbon', () => {
  test('replaces the built-in Univer toolbar but keeps the formula bar', async ({ page }) => {
    await openSheet(page);
    await expect(page.locator('[data-u-comp="ribbon-toolbar"]')).toHaveCount(0);
    await expect(page.getByTestId('sheet-ribbon')).toBeVisible();
    await expect(page.getByRole('tab', { name: '开始' })).toHaveAttribute('aria-selected', 'true');
    // Group captions are part of the Office language and are rendered under each group
    await expect(page.getByText('剪贴板', { exact: true })).toBeVisible();
    await expect(page.getByText('字体', { exact: true })).toBeVisible();
  });

  test('switches tabs and exposes the command groups of each tab', async ({ page }) => {
    await openSheet(page);
    await page.getByRole('tab', { name: '插入' }).click();
    await expect(page.getByTestId('ribbon-tables-pivotTable')).toBeVisible();

    await page.getByRole('tab', { name: '数据' }).click();
    await expect(page.getByTestId('ribbon-data-tools-dataValidation')).toBeVisible();

    await page.getByRole('tab', { name: '视图' }).click();
    await expect(page.getByTestId('ribbon-freeze-group-freeze')).toBeVisible();
  });

  test('drives cell formatting through the Univer facade', async ({ page }) => {
    await openSheet(page);
    // The default selection is A1; toggling bold must stick and be reported back to the ribbon
    await page.getByTestId('ribbon-font-bold').click();
    await expectToggle(page, 'ribbon-font-bold', 'true');

    await page.getByTestId('ribbon-font-italic').click();
    await expectToggle(page, 'ribbon-font-italic', 'true');

    // Clicking bold again clears it (mixed/off → on → off)
    await page.getByTestId('ribbon-font-bold').click();
    await expectToggle(page, 'ribbon-font-bold', 'false');

    // Alignment toggles are mutually exclusive
    await page.getByTestId('ribbon-align-alignCenter').click();
    await expectToggle(page, 'ribbon-align-alignCenter', 'true');
    await expectToggle(page, 'ribbon-align-alignLeft', 'false');
  });

  test('applies number formats and border presets', async ({ page }) => {
    await openSheet(page);
    // The number-format box is an Office-style combo: open it and pick by the formatted sample
    const numberFormat = page.getByTestId('ribbon-number-number-format').getByRole('combobox');
    await numberFormat.click();
    await page.getByRole('option', { name: /百分比/ }).click();
    await expect(numberFormat).toHaveText(/百分比/);
    await expect(page.getByRole('listbox')).toHaveCount(0);

    await page.getByRole('button', { name: '边框 ▾' }).click();
    await page.getByRole('menu').getByRole('menuitem', { name: '所有框线' }).click();
    await expect(page.getByRole('menu')).toHaveCount(0);
  });

  test('freezes panes, hides gridlines and keeps the toggles in sync', async ({ page }) => {
    await openSheet(page);
    await page.getByRole('tab', { name: '视图' }).click();

    await page.getByTestId('ribbon-freeze-group-toggleGridlines').click();
    await expectToggle(page, 'ribbon-freeze-group-toggleGridlines', 'false');
    await page.getByTestId('ribbon-freeze-group-toggleGridlines').click();
    await expectToggle(page, 'ribbon-freeze-group-toggleGridlines', 'true');

    await page.getByTestId('ribbon-freeze-group-freeze').click();
    await expectToggle(page, 'ribbon-freeze-group-freeze', 'true');
  });

  test('collapses to the tab strip and reopens a flyout panel', async ({ page }) => {
    await openSheet(page);
    await page.getByTestId('ribbon-collapse-toggle').click();
    await expect(page.getByRole('tabpanel')).toHaveCount(0);
    await expect(page.getByRole('tab', { name: '开始' })).toBeVisible();

    await page.getByRole('tab', { name: '开始' }).click();
    await expect(page.getByRole('tabpanel')).toBeVisible();
    await expect(page.getByTestId('ribbon-font-bold')).toBeVisible();

    // Running a command from the flyout closes it again
    await page.getByTestId('ribbon-font-bold').click();
    await expect(page.getByRole('tabpanel')).toHaveCount(0);

    await page.getByTestId('ribbon-collapse-toggle').click();
    await expect(page.getByRole('tabpanel')).toBeVisible();
  });

  test('keeps one ⋯ menu holding only the commands the ribbon does not have', async ({ page }) => {
    await openSheet(page);

    // One trigger, three dots, no per-menu buttons left over from the old menu bar
    await expect(page.getByTestId('menubar-more')).toBeVisible();
    await expect(page.getByTestId('menubar-file')).toHaveCount(0);
    await expect(page.getByTestId('menubar-edit')).toHaveCount(0);
    await expect(page.getByTestId('menubar-insert')).toHaveCount(0);

    await page.getByTestId('menubar-more').click();
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: '新建' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: '导出 Excel (.xlsx)' })).toBeVisible();

    // …and the duplicates are gone: undo/redo, insert chart and print all live on the ribbon
    await expect(menu.getByRole('menuitem', { name: '撤销' })).toHaveCount(0);
    await expect(menu.getByRole('menuitem', { name: '插入图表' })).toHaveCount(0);
    await expect(menu.getByRole('menuitem', { name: '打印' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
  });
});

test.describe('narrow ribbon (implementation plan P0-4.5)', () => {
  test.describe('trimmed groups between full width and collapse', () => {
    test.use({ locale: 'zh-CN', viewport: { width: 760, height: 900 } });

    test('select / colour commands stay reachable from the overflow menu', async ({ page }) => {
      await page.goto('/tools/rich-text-editor');
      await expect(page.locator('.tiptap')).toBeVisible();

      // Which group gets trimmed depends on measured widths, so walk down until the overflow menu
      // actually offers a control entry; this also covers the window just above auto-collapse.
      let found = false;
      let widthUsed = 0;
      for (const width of [1000, 900, 820, 760, 700, 680, 660, 650]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForTimeout(250);
        const overflow = page.getByTestId('word-ribbon-overflow');
        if ((await overflow.count()) === 0) continue;
        await overflow.click();
        const entry = page.locator('[role="menuitem"][data-ribbon-control="true"]').first();
        if ((await entry.count()) > 0) {
          found = true;
          widthUsed = width;
          await entry.click();
          break;
        }
        await page.keyboard.press('Escape');
      }
      expect(found, `no width exposed a select / colour control (last: ${widthUsed})`).toBe(true);

      const controls = page.getByTestId('word-ribbon-controls');
      await expect(controls).toBeVisible();
      await expect(
        controls.getByRole('combobox').or(controls.getByRole('button')).first(),
      ).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(controls).toHaveCount(0);
    });
  });

  test.describe('below the 640px auto-collapse threshold', () => {
    test.use({ locale: 'zh-CN', viewport: { width: 600, height: 900 } });

    test('font / size / colour / zoom stay reachable in the collapsed flyout', async ({ page }) => {
      await page.goto('/tools/rich-text-editor');
      await expect(page.locator('.tiptap')).toBeVisible();

      await page.getByRole('tab', { name: '开始', exact: true }).click();
      await expect(page.getByRole('tabpanel')).toBeVisible();
      for (const id of [
        'ribbon-font-font-family',
        'ribbon-font-font-size',
        'ribbon-font-font-color',
        'ribbon-font-highlight',
      ]) {
        await expect(page.getByTestId(id)).toBeVisible();
      }

      await page.getByRole('tab', { name: '视图', exact: true }).click();
      await expect(page.getByTestId('ribbon-zoom-zoom')).toBeVisible();
    });
  });
});

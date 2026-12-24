import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * Regression cases for the flowchart editor's "next-stage enhancements" (P0):
 * multi-select batch editing, keyboard shortcuts (select all / nudge / create node),
 * grid snapping toggle, Mermaid import, export range and margin options.
 */

const NODE = '.react-flow__node';
const EDGE = '.react-flow__edge';
/** Only real shapes (detached connector endpoints use invisible helper nodes with `.react-flow__node`) */
const SHAPE = '.react-flow__node-shape';

async function dropProcess(page: Page, x: number, y: number) {
  const canvas = page.locator('.react-flow');
  await page.getByRole('button', { name: '矩形', exact: true }).dragTo(canvas, {
    targetPosition: { x, y },
  });
}

/** Drag from the right handle of node `from` to node `to` to create an edge */
async function connectNodes(page: Page, from: number, to: number) {
  const source = page.locator(NODE).nth(from);
  await source.hover();
  const handle = (await source.locator('.react-flow__handle-right').boundingBox())!;
  const target = (await page.locator(NODE).nth(to).boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 10 });
  await page.mouse.up();
}

/** Select the edge by clicking the midpoint of its path */
async function selectFirstEdge(page: Page) {
  const mid = await page
    .locator('.react-flow__edge-interaction')
    .first()
    .evaluate((el) => {
      const path = el as SVGPathElement;
      const p = path.getPointAtLength(path.getTotalLength() / 2);
      const m = path.getScreenCTM();
      if (!m) return null;
      const sp = new DOMPoint(p.x, p.y).matrixTransform(m);
      return { x: sp.x, y: sp.y };
    });
  await page.mouse.click(mid!.x, mid!.y);
}

/** Switch a node's shape through the right-click context menu */
async function changeShape(page: Page, node: Locator, category: string, shapeTestId: string) {
  await node.click({ button: 'right' });
  await page
    .getByTestId('flow-context-menu')
    .getByRole('button', { name: category, exact: true })
    .click();
  await page.getByTestId(shapeTestId).click();
}

/** Screen coordinates of the first edge path's start / end point */
async function edgeEndpointScreen(page: Page, end: 'start' | 'end') {
  return page
    .locator('.react-flow__edge-path')
    .first()
    .evaluate((el, which) => {
      const path = el as SVGPathElement;
      const m = path.getScreenCTM()!;
      const p = path.getPointAtLength(which === 'start' ? 0 : path.getTotalLength());
      const sp = new DOMPoint(p.x, p.y).matrixTransform(m);
      return { x: sp.x, y: sp.y };
    }, end);
}

/** Screen coordinates of a point at the given ratio along the first edge path */
async function edgePathPointScreen(page: Page, ratio: number) {
  return page
    .locator('.react-flow__edge-path')
    .first()
    .evaluate((el, r) => {
      const path = el as SVGPathElement;
      const m = path.getScreenCTM()!;
      const p = path.getPointAtLength(path.getTotalLength() * r);
      const sp = new DOMPoint(p.x, p.y).matrixTransform(m);
      return { x: sp.x, y: sp.y };
    }, ratio);
}

/** Two shapes → connector → delete both shapes, leaving a fully detached (standalone) connector */
async function createStandaloneConnector(page: Page) {
  await dropProcess(page, 140, 120);
  await dropProcess(page, 520, 120);
  await expect(page.locator(SHAPE)).toHaveCount(2);
  await connectNodes(page, 0, 1);
  await expect(page.locator(EDGE)).toHaveCount(1);
  await page.locator(SHAPE).first().click({ button: 'right' });
  await page.getByTestId('context-delete').click();
  await expect(page.locator(SHAPE)).toHaveCount(1);
  await page.locator(SHAPE).first().click({ button: 'right' });
  await page.getByTestId('context-delete').click();
  await expect(page.locator(SHAPE)).toHaveCount(0);
  await expect(page.locator(EDGE)).toHaveCount(1);
}

/** Resize a selected shape through the property panel geometry inputs */
async function resizeSelected(page: Page, width: number, height: number) {
  const w = page.getByTestId('flowchart-geo-width');
  await w.fill(String(width));
  await w.blur();
  const h = page.getByTestId('flowchart-geo-height');
  await h.fill(String(height));
  await h.blur();
  await expect(w).toHaveValue(String(width));
  await expect(h).toHaveValue(String(height));
}

/** Fixed (non-dynamic) anchor centers of a node in screen coordinates */
async function fixedHandleCenters(node: Locator) {
  return node.locator('.react-flow__handle:not(.flow-outline-handle)').evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }),
  );
}

/** Switch the ribbon to a tab (commands are grouped under 开始 / 排列 / 连线 / 视图) */
async function openRibbonTab(page: Page, tab: 'home' | 'arrange' | 'connector' | 'view') {
  await page.getByTestId(`ribbon-tab-${tab}`).click();
}

/** Pick an option from a ribbon combo box (role=combobox trigger opens a listbox of role=option rows) */
async function selectRibbonOption(page: Page, testId: string, option: string) {
  await page.getByTestId(testId).getByRole('combobox').click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

test.describe('flowchart editor enhancements (zh-CN)', () => {
  test.use({ locale: 'zh-CN' });
  // Larger viewport: the shape library and properties panel flank the canvas, so nodes/handles need room to be clicked
  test.use({ viewport: { width: 1600, height: 1000 } });

  test('multi-select batch edit: properties panel aggregates and writes all selected nodes at once', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 110, 90);
    await dropProcess(page, 380, 90);
    await expect(page.locator(NODE)).toHaveCount(2);

    // Ctrl/⌘+A selects all
    await page.keyboard.press('Control+a');
    await expect(page.getByText(/已选中 2 个元素/)).toBeVisible();

    // The panel title becomes "已选中 2 个节点"
    await expect(page.getByText('已选中 2 个节点')).toBeVisible();

    // Changing the fill color → both nodes update
    // Note: controlled inputs need the native setter so React's value tracker sees the change
    const fill = page.getByLabel('填充色');
    await fill.evaluate((el: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, '#ffcc00');
    // The first <g> inside each node's svg is the shape itself (later <g>s are decorations/arrowheads)
    const shapeGroup = (index: number) => page.locator(NODE).nth(index).locator('svg g').first();
    await expect(shapeGroup(0)).toHaveAttribute('fill', '#ffcc00');
    await expect(shapeGroup(1)).toHaveAttribute('fill', '#ffcc00');
  });

  test('shortcuts: Ctrl+A select all, arrow keys nudge, Tab creates a connected node', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 140, 120);
    await expect(page.locator(NODE)).toHaveCount(1);

    const node = page.locator(NODE).first();
    await node.click();
    await expect(page.getByText(/已选中 1 个元素/)).toBeVisible();
    const before = (await node.boundingBox())!;

    // Nudge with arrow keys (1px by default, 10px with ⇧ held)
    await page.keyboard.press('Shift+ArrowRight');
    await expect
      .poll(async () => (await node.boundingBox())?.x ?? before.x)
      .toBeGreaterThan(before.x + 5);

    // Ctrl+A selects all: the status bar shows "已选中 1 个元素"
    await page.keyboard.press('Control+a');
    await expect(page.getByText(/已选中 1 个元素/)).toBeVisible();

    // Tab: create a connected node to the right
    await page.keyboard.press('Tab');
    await expect(page.locator(NODE)).toHaveCount(2);
    await expect(page.locator(EDGE)).toHaveCount(1);
  });

  test('grid snapping can be toggled and the grid size is selectable', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await openRibbonTab(page, 'view');
    const toggle = page.getByTestId('flowchart-grid-toggle');
    await expect(toggle).toBeVisible();
    // On by default (toggle active state)
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');

    const gridSize = page.getByTestId('flowchart-grid-size');
    await selectRibbonOption(page, 'flowchart-grid-size', '20');
    await expect(gridSize.getByRole('combobox')).toContainText('20');
  });

  test('importing Mermaid text creates shapes and edges', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    const source = ['flowchart TD', '  A[开始] --> B{判断}', '  B -->|是| C([结束])'].join('\n');
    await page.setInputFiles('input[type=file]', {
      name: 'sample.mmd',
      mimeType: 'text/plain',
      buffer: Buffer.from(source, 'utf-8'),
    });

    await expect(page.getByText(/节点:\s*3/)).toBeVisible();
    await expect(page.getByText(/连线:\s*2/)).toBeVisible();
    await expect(page.locator(NODE).filter({ hasText: '开始' })).toHaveCount(1);
    await expect(page.locator(NODE).filter({ hasText: '判断' })).toHaveCount(1);
  });

  test('export panel offers range / scale / margin options', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 140, 120);

    await page.getByRole('button', { name: '导出' }).click();
    const range = page.getByTestId('flowchart-export-range');
    await expect(range).toBeVisible();
    await expect(range).toHaveValue('current');
    // With a single page, "全部页" cannot be selected
    const allDisabled = await range
      .locator('option[value="all"]')
      .evaluate((el) => (el as HTMLOptionElement).disabled);
    expect(allDisabled).toBe(true);
    await expect(page.getByText('边距', { exact: true })).toBeVisible();
    await expect(page.getByTestId('flowchart-export-png')).toBeVisible();
  });

  test('with multiple pages "全部页" is selectable and exports a ZIP', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 140, 120);
    await page.getByRole('button', { name: '新建页面' }).click();
    await dropProcess(page, 200, 160);
    await expect(page.getByText(/节点:\s*1/)).toBeVisible();

    await page.getByRole('button', { name: '导出' }).click();
    const range = page.getByTestId('flowchart-export-range');
    await range.selectOption('all');

    const download = page.waitForEvent('download');
    await page.getByTestId('flowchart-export-png').click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.zip$/);
  });

  test('edge waypoints: orthogonal auto-routing creates bends, double-click deletes one', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 110, 80);
    await dropProcess(page, 400, 240);
    await expect(page.locator(NODE)).toHaveCount(2);

    await connectNodes(page, 0, 1);
    await expect(page.locator(EDGE)).toHaveCount(1);
    await selectFirstEdge(page);
    await expect(page.getByTestId('edge-endpoint')).toHaveCount(2);

    // Auto-routing: generates orthogonal waypoints and draggable handles
    await page.getByTestId('flowchart-auto-route').click();
    const waypoints = page.getByTestId('edge-waypoint');
    await expect(waypoints.first()).toBeVisible();
    const count = await waypoints.count();
    expect(count).toBeGreaterThan(0);

    // Double-click deletes one waypoint
    await waypoints.first().dblclick();
    await expect.poll(() => page.getByTestId('edge-waypoint').count()).toBeLessThan(count);

    // After re-routing "清除折点" is enabled and clears all waypoints at once
    // (routing follows the fewest bends along endpoint normals: diagonally adjacent nodes may only need one bend)
    await page.getByTestId('flowchart-auto-route').click();
    await expect(page.getByTestId('edge-waypoint').first()).toBeVisible();
    await page.getByTestId('flowchart-clear-waypoints').click();
    await expect(page.getByTestId('edge-waypoint')).toHaveCount(0);
  });

  test('edge labels: double-click to edit in place', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 110, 80);
    await dropProcess(page, 400, 240);
    await connectNodes(page, 0, 1);
    await selectFirstEdge(page);
    await expect(page.getByTestId('edge-endpoint')).toHaveCount(2);

    // When selected, a "＋" placeholder label appears; double-click to edit
    await page.getByTestId('edge-label').first().dblclick();
    await page.keyboard.type('同意');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('edge-label').first()).toHaveText('同意');
  });

  test('layers panel: container tree, search filtering and drag-to-reparent entry', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    // Exact match: the shape library also has a "模板类" shape button
    await page.getByRole('button', { name: '模板', exact: true }).click();
    await page.getByRole('button', { name: '横向泳道流程' }).click();
    await expect(page.getByText(/节点:\s*5/)).toBeVisible();

    await page.getByRole('button', { name: '图层' }).click();
    // 1 swimlane + 4 inner nodes
    await expect(page.getByTestId('layer-row')).toHaveCount(5);
    // Child nodes provide a "移出容器" button
    await expect(page.getByTestId('layer-move-out').first()).toBeVisible();

    // Search filtering
    await page.getByTestId('layer-search').fill('步骤 1');
    await expect(page.getByTestId('layer-row')).toHaveCount(1);
    await page.getByTestId('layer-search').fill('');

    // Clicking a row selects the node, syncing with the canvas selection
    await page.getByTestId('layer-row').first().click();
    await expect(page.getByText(/已选中 1 个元素/)).toBeVisible();
  });

  test('insert icon and formula nodes, and edit the formula in the properties panel', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await page.getByTestId('insert-icon').click();
    await page.getByTestId('icon-star').click();
    await expect(page.locator(NODE)).toHaveCount(1);

    await page.getByTestId('insert-formula').click();
    await expect(page.locator(NODE)).toHaveCount(2);
    // The newly inserted formula node is selected; once KaTeX renders, the source editor appears in the panel
    await expect(page.getByTestId('formula-content')).toBeVisible();
    const input = page.getByTestId('flowchart-formula-input');
    await expect(input).toBeVisible();
    await input.fill('a^2 + b^2 = c^2');
    await expect(input).toHaveValue('a^2 + b^2 = c^2');
  });

  test('auto layout: direction is selectable and swimlane hierarchy is preserved', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    // Exact match: the shape library also has a "模板类" shape button
    await page.getByRole('button', { name: '模板', exact: true }).click();
    await page.getByRole('button', { name: '横向泳道流程' }).click();
    await expect(page.getByText(/节点:\s*5/)).toBeVisible();

    await selectRibbonOption(page, 'flowchart-layout-direction', '自左向右');
    await selectRibbonOption(page, 'flowchart-layout-density', '宽松');
    await page.getByRole('button', { name: '自动布局' }).click();

    // The swimlane is still a container (the old implementation detached swimlanes before layout and re-laid them out as plain nodes)
    await expect(page.getByText(/节点:\s*5/)).toBeVisible();
    await expect(page.locator(NODE).filter({ hasText: '横向泳道' })).toHaveCount(1);
    await page.getByRole('button', { name: '图层' }).click();
    await expect(page.getByTestId('layer-move-out').first()).toBeVisible();
  });

  test('geometry editing: X and width/height inputs write to the node', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 220, 150);
    await page.locator(NODE).first().click();

    const posX = page.getByTestId('flowchart-geo-x');
    await expect(posX).toBeVisible();
    await posX.fill('320');
    await posX.blur();
    await expect(posX).toHaveValue('320');

    const width = page.getByTestId('flowchart-geo-width');
    await width.fill('260');
    await width.blur();
    await expect(width).toHaveValue('260');
    await expect
      .poll(async () => Math.round((await page.locator(NODE).first().boundingBox())!.width))
      .toBe(260);
  });

  test("uniform size: selected nodes adopt the first node's size", async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 130, 110);
    await page.locator(NODE).first().click();
    const width = page.getByTestId('flowchart-geo-width');
    await width.fill('300');
    await width.blur();
    await expect(width).toHaveValue('300');

    await dropProcess(page, 470, 110);
    await page.keyboard.press('Control+a');
    await expect(page.getByText(/已选中 2 个元素/)).toBeVisible();

    await openRibbonTab(page, 'arrange');
    await page.getByTestId('flowchart-uniform-size').click();
    await expect
      .poll(async () => Math.round((await page.locator(NODE).nth(1).boundingBox())!.width))
      .toBe(300);
  });

  test('align to grid: selected node positions snap to grid multiples', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 173, 137);
    await page.locator(NODE).first().click();

    await openRibbonTab(page, 'arrange');
    await page.getByTestId('flowchart-snap-selection-grid').click();
    const x = Number(await page.getByTestId('flowchart-geo-x').inputValue());
    const y = Number(await page.getByTestId('flowchart-geo-y').inputValue());
    expect(x % 10).toBe(0);
    expect(y % 10).toBe(0);
  });

  test('Esc deselects; Ctrl+X cuts and Ctrl+V pastes back', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 160, 130);
    await page.locator(NODE).first().click();
    await expect(page.getByText(/已选中 1 个元素/)).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.getByText('未选中元素')).toBeVisible();

    await page.locator(NODE).first().click();
    await page.keyboard.press('Control+x');
    await expect(page.locator(NODE)).toHaveCount(0);

    await page.keyboard.press('Control+v');
    await expect(page.locator(NODE)).toHaveCount(1);
  });

  test('ribbon edit group: cut removes the selected node and paste restores it', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 160, 130);
    await page.locator(NODE).first().click();
    await expect(page.getByText(/已选中 1 个元素/)).toBeVisible();

    await page.getByRole('button', { name: '剪切', exact: true }).click();
    await expect(page.locator(NODE)).toHaveCount(0);

    await page.getByRole('button', { name: '粘贴', exact: true }).click();
    await expect(page.locator(NODE)).toHaveCount(1);
  });

  test('Esc closes the page overview (the global Esc does not steal keys from overlays)', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 150, 120);
    await page.getByRole('button', { name: '新建页面' }).click();
    await dropProcess(page, 200, 160);

    await page.getByTestId('page-overview-open').click();
    const overview = page.getByTestId('page-overview');
    await expect(overview).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(overview).toHaveCount(0);
  });

  test('template dialog: focus trap and Esc to close', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    // Exact match: the shape library also has a "模板类" shape button
    await page.getByRole('button', { name: '模板', exact: true }).click();
    const dialog = page.getByTestId('flowchart-template-dialog');
    await expect(dialog).toBeVisible();
    // Focus moves into the dialog on open
    await expect(dialog.locator(':focus')).toHaveCount(1);

    // Focus stays inside the dialog after repeated Tab presses (focus trap)
    for (let i = 0; i < 8; i += 1) await page.keyboard.press('Tab');
    await expect(dialog.locator(':focus')).toHaveCount(1);

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('multi-page Mermaid export produces multiple flowchart sections', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 140, 120);
    await page.getByRole('button', { name: '新建页面' }).click();
    await dropProcess(page, 210, 170);
    await expect(page.getByText(/节点:\s*1/)).toBeVisible();

    await page.getByRole('button', { name: '导出' }).click();
    await page.getByTestId('flowchart-export-range').selectOption('all');

    const download = page.waitForEvent('download');
    await page.getByTestId('flowchart-export-mermaid').click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.mmd$/);

    const stream = await file.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf-8');
    expect(text.match(/flowchart TD/g)?.length).toBe(2);
  });

  test('right-click node: switch shape (expands the category it belongs to by default)', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 190, 140);
    const node = page.locator(NODE).first();
    await expect(node.locator('[data-kind]')).toHaveAttribute('data-kind', 'rect');

    await node.click({ button: 'right' });
    await expect(page.getByTestId('flow-context-menu')).toBeVisible();
    await expect(page.getByTestId('context-shape-grid')).toBeVisible();

    // Switch to "圆角矩形": the menu closes and the node shape changes
    await page.getByTestId('context-shape-roundRect').click();
    await expect(page.getByTestId('flow-context-menu')).toHaveCount(0);
    await expect(page.locator(NODE).first().locator('[data-kind]')).toHaveAttribute(
      'data-kind',
      'roundRect',
    );
  });

  test('right-click node: switch category then pick a shape, duplicate and delete work', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 170, 130);
    await expect(page.locator(NODE)).toHaveCount(1);

    // Switch to the "流程图" category and pick "判断" (the shape library has a button with the same name, so scope to the menu)
    await page.locator(NODE).first().click({ button: 'right' });
    const menu = page.getByTestId('flow-context-menu');
    await menu.getByRole('button', { name: '流程图', exact: true }).click();
    await page.getByTestId('context-shape-decision').click();
    await expect(page.locator(NODE).first().locator('[data-kind]')).toHaveAttribute(
      'data-kind',
      'decision',
    );

    await page.locator(NODE).first().click({ button: 'right' });
    await page.getByTestId('context-duplicate').click();
    await expect(page.locator(NODE)).toHaveCount(2);

    // The copy is offset by only 24px and covers the original, so right-click it via page coordinates (higher z-order) to delete
    const copy = (await page.locator(NODE).nth(1).boundingBox())!;
    await page.mouse.click(copy.x + copy.width / 2, copy.y + copy.height / 2, { button: 'right' });
    await page.getByTestId('context-delete').click();
    await expect(page.locator(NODE)).toHaveCount(1);
  });

  test('right-click empty canvas: paste clipboard contents', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 140, 110);
    await page.locator(NODE).first().click();
    await page.keyboard.press('Control+c');

    // Right-click an empty spot (away from nodes and the bottom-right minimap, dispatch via page coordinates)
    const pane = (await page.locator('.react-flow__pane').boundingBox())!;
    await page.mouse.click(pane.x + 120, pane.y + pane.height - 60, { button: 'right' });
    await expect(page.getByTestId('flow-context-menu')).toBeVisible();
    await page.getByTestId('context-paste').click();
    await expect(page.locator(NODE)).toHaveCount(2);
  });

  test('context menu: Esc closes it without clearing the canvas selection', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 170, 130);
    await page.locator(NODE).first().click();
    await expect(page.getByText(/已选中 1 个元素/)).toBeVisible();

    await page.locator(NODE).first().click({ button: 'right' });
    await expect(page.getByTestId('flow-context-menu')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.getByTestId('flow-context-menu')).toHaveCount(0);
    // The menu intercepts Esc during the capture phase, so it must not reach the editor's "deselect"
    await expect(page.getByText(/已选中 1 个元素/)).toBeVisible();
  });

  test('right-click edge: orthogonal auto-routing creates waypoints', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 110, 80);
    await dropProcess(page, 400, 240);
    await connectNodes(page, 0, 1);
    await expect(page.locator(EDGE)).toHaveCount(1);

    const mid = await page
      .locator('.react-flow__edge-interaction')
      .first()
      .evaluate((el) => {
        const path = el as SVGPathElement;
        const p = path.getPointAtLength(path.getTotalLength() / 2);
        const m = path.getScreenCTM();
        if (!m) return null;
        const sp = new DOMPoint(p.x, p.y).matrixTransform(m);
        return { x: sp.x, y: sp.y };
      });
    await page.mouse.click(mid!.x, mid!.y, { button: 'right' });
    await expect(page.getByTestId('flow-context-menu')).toBeVisible();

    await page.getByTestId('context-auto-route').click();
    await expect(page.getByTestId('flow-context-menu')).toHaveCount(0);
    await expect(page.getByTestId('edge-waypoint').first()).toBeVisible();
  });

  test('shape adjust handles: the sticky-note fold can be dragged and syncs with the panel', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await page
      .getByRole('button', { name: '便签', exact: true })
      .dragTo(page.locator('.react-flow'), { targetPosition: { x: 300, y: 200 } });
    await expect(page.locator(NODE)).toHaveCount(1);

    const node = page.locator(NODE).first();
    await node.click();
    const handle = page.getByTestId('flowchart-adjust-foldSize');
    await expect(handle).toBeVisible();

    const slider = page.getByTestId('flowchart-param-foldSize');
    await expect(slider).toBeVisible();
    const before = Number(await slider.inputValue());
    const pathBefore = await node.locator('svg path').first().getAttribute('d');

    // Drag the fold vertex left: the fold grows (value = w - x)
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 40, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();

    await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(before);
    // The shape itself (fold path) changes accordingly
    await expect
      .poll(async () => node.locator('svg path').first().getAttribute('d'))
      .not.toBe(pathBefore);

    // Double-click the vertex to restore the default value
    await handle.dblclick();
    await expect.poll(async () => Number(await slider.inputValue())).toBe(before);
  });

  test('shape adjust handles: predefined-process side bars are draggable', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await page
      .getByRole('button', { name: '预定义过程', exact: true })
      .dragTo(page.locator('.react-flow'), { targetPosition: { x: 300, y: 220 } });
    await expect(page.locator(NODE)).toHaveCount(1);
    await page.locator(NODE).first().click();

    const handle = page.getByTestId('flowchart-adjust-barWidth');
    await expect(handle).toBeVisible();
    const slider = page.getByTestId('flowchart-param-barWidth');
    const before = Number(await slider.inputValue());

    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 24, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();

    await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(before);
  });

  test('adjust handles are hidden for multi-selection (to avoid stacking)', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await page
      .getByRole('button', { name: '便签', exact: true })
      .dragTo(page.locator('.react-flow'), { targetPosition: { x: 220, y: 160 } });
    await page
      .getByRole('button', { name: '便签', exact: true })
      .dragTo(page.locator('.react-flow'), { targetPosition: { x: 480, y: 160 } });
    await expect(page.locator(NODE)).toHaveCount(2);
    await page.keyboard.press('Control+a');
    await expect(page.getByText(/已选中 2 个元素/)).toBeVisible();
    await expect(page.getByTestId('flowchart-adjust-foldSize')).toHaveCount(0);
  });

  test('import a compressed (base64 + deflate) .drawio file', async ({ page }) => {
    const { deflateRaw } = await import('pako');
    const inner =
      '<mxGraphModel dx="0" dy="0" grid="1" page="1"><root>' +
      '<mxCell id="0"/><mxCell id="1" parent="0"/>' +
      '<mxCell id="n1" value="开始" style="rounded=0;html=1;" vertex="1" parent="1">' +
      '<mxGeometry x="40" y="60" width="120" height="60" as="geometry"/></mxCell>' +
      '</root></mxGraphModel>';
    const compressed = Buffer.from(deflateRaw(encodeURIComponent(inner))).toString('base64');
    const xml = `<mxfile host="x"><diagram name="页 1" id="p1">${compressed}</diagram></mxfile>`;

    await page.goto('/tools/flowchart-editor');
    await page.setInputFiles('input[type=file]', {
      name: 'compressed.drawio',
      mimeType: 'application/xml',
      buffer: Buffer.from(xml, 'utf-8'),
    });

    await expect(page.getByText(/节点:\s*1/)).toBeVisible();
    await expect(page.locator(NODE).filter({ hasText: '开始' })).toHaveCount(1);
  });

  test('rotation handle: drag to rotate, synced with the panel, double-click resets', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 300, 220);
    await page.locator(NODE).first().click();

    const handle = page.getByTestId('flowchart-rotate-handle');
    await expect(handle).toBeVisible();
    const slider = page.getByTestId('flowchart-param-rotation');
    await expect(slider).toHaveValue('0');

    // Drag from the top handle to the right side: the angle should change noticeably and show a live readout while dragging
    const box = (await handle.boundingBox())!;
    const node = (await page.locator(NODE).first().boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(node.x + node.width + 10, node.y + node.height / 2, { steps: 12 });
    await page.mouse.up();

    const rotated = Number(await slider.inputValue());
    expect(rotated).toBeGreaterThan(0);
    await expect(page.getByTestId('flowchart-node-transform').first()).toHaveAttribute(
      'data-rotation',
      String(rotated),
    );

    // Double-click the handle to reset
    await handle.dblclick();
    await expect(slider).toHaveValue('0');
  });

  test('container collapse: hides children and shows a badge, can be expanded again', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await page.getByRole('button', { name: '模板', exact: true }).click();
    await page.getByRole('button', { name: '横向泳道流程' }).click();
    await expect(page.locator(NODE)).toHaveCount(5);

    const toggle = page.getByTestId('flowchart-collapse-toggle');
    await expect(toggle).toHaveCount(1);
    await toggle.click();
    // After collapsing only the swimlane itself remains visible (children are hidden)
    await expect(page.locator(NODE)).toHaveCount(1);
    await expect(page.getByTestId('flowchart-collapsed-count')).toHaveText('4');

    await page.getByTestId('flowchart-collapse-toggle').click();
    await expect(page.locator(NODE)).toHaveCount(5);
  });

  test('edge dual labels and label position: panel input applies immediately', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 110, 80);
    await dropProcess(page, 400, 240);
    await connectNodes(page, 0, 1);
    await selectFirstEdge(page);

    const source = page.getByTestId('edge-source-label-input');
    await expect(source).toBeVisible();
    await source.fill('请求');
    await source.blur();
    await expect(page.getByTestId('edge-label-source')).toHaveText('请求');

    const target = page.getByTestId('edge-target-label-input');
    await target.fill('响应');
    await target.blur();
    await expect(page.getByTestId('edge-label-target')).toHaveText('响应');

    await page.getByTestId('edge-label-position').selectOption('nearTarget');
    await expect(page.getByTestId('edge-label-position')).toHaveValue('nearTarget');
  });

  test('UML relation presets: switch an edge to an aggregation relation in one click', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 110, 80);
    await dropProcess(page, 400, 240);
    await connectNodes(page, 0, 1);
    await selectFirstEdge(page);

    await page.getByTestId('edge-relation-aggregation').click();
    // Aggregation: hollow diamond at the source + arrow at the target
    await expect(page.getByTestId('edge-jump')).toBeVisible();
    const startArrow = page.getByLabel('起点箭头');
    await expect(startArrow).toHaveValue('diamondHollow');
  });

  test('multi-select resize: the bounding box handle is visible and changes the size', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 180, 140);
    await dropProcess(page, 520, 140);
    await page.keyboard.press('Control+a');
    await expect(page.getByText(/已选中 2 个元素/)).toBeVisible();

    const resizer = page.getByTestId('flowchart-selection-resizer');
    await expect(resizer).toBeVisible();
    // Read the real store value from the panel width input (.react-flow__node's box comes from React Flow's measurement cache)
    const widthInput = page.getByTestId('flowchart-geo-width');
    const before = Number(await widthInput.inputValue());

    const handle = (await page.getByTestId('flowchart-selection-handle-e').boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 + 120, handle.y + handle.height / 2, {
      steps: 10,
    });
    await page.mouse.up();

    await expect
      .poll(async () => Number(await widthInput.inputValue()))
      .toBeGreaterThan(before + 10);
  });

  test('pages and canvas: duplicate page, paper boundary and grid style', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 140, 120);

    await page.getByTestId('flowchart-duplicate-page').click();
    await expect(page.getByText(/节点:\s*1/)).toBeVisible();
    await expect(page.locator(NODE)).toHaveCount(1);

    await openRibbonTab(page, 'view');
    await selectRibbonOption(page, 'flowchart-paper-size', 'A4 横向');
    await expect(page.getByTestId('flowchart-page-boundary')).toBeVisible();

    await selectRibbonOption(page, 'flowchart-grid-style', '网格线');
    const gridStyle = page.getByTestId('flowchart-grid-style').getByRole('combobox');
    // The trigger keeps only the pattern glyph; the value stays available via tooltip
    await expect(gridStyle).toHaveAttribute('title', '网格: 网格线');
    await expect(gridStyle).not.toContainText('网格线');
    await selectRibbonOption(page, 'flowchart-wheel-mode', '滚轮缩放');
    const wheelMode = page.getByTestId('flowchart-wheel-mode').getByRole('combobox');
    await expect(wheelMode).toHaveAttribute('title', '滚轮: 滚轮缩放');
    await expect(wheelMode).not.toContainText('滚轮缩放');
  });

  test('rulers and guides: drag a guide out of the ruler and double-click to delete', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 200, 160);
    await openRibbonTab(page, 'view');
    await page.getByTestId('flowchart-rulers-toggle').click();
    await expect(page.getByTestId('flowchart-ruler-top')).toBeVisible();

    const ruler = (await page.getByTestId('flowchart-ruler-top').boundingBox())!;
    await page.mouse.move(ruler.x + 200, ruler.y + ruler.height / 2);
    await page.mouse.down();
    await page.mouse.move(ruler.x + 200, ruler.y + 160, { steps: 6 });
    await page.mouse.up();

    const guide = page.getByTestId('flowchart-guide-y').first();
    await expect(guide).toBeVisible();
    await guide.dblclick();
    await expect(page.getByTestId('flowchart-guide-y')).toHaveCount(0);
  });

  test('shortcut help overlay: F1 opens, Esc closes', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await page.getByTestId('flowchart-canvas').click();
    await page.keyboard.press('F1');
    const dialog = page.getByTestId('flowchart-shortcut-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('撤销');

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // The toolbar button opens it too
    await page.getByTestId('flowchart-shortcut-help').click();
    await expect(dialog).toBeVisible();
    await page.getByTestId('flowchart-shortcut-close').click();
    await expect(dialog).toHaveCount(0);
  });

  test('canvas-wide search: locate and select a node by text', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await page.getByRole('button', { name: '模板', exact: true }).click();
    await page.getByRole('button', { name: '横向泳道流程' }).click();
    await expect(page.locator(NODE)).toHaveCount(5);

    await page.getByRole('button', { name: '搜索', exact: true }).click();
    await page.getByTestId('flowchart-node-search').fill('步骤 2');
    await expect(page.getByTestId('flowchart-node-search-item')).toHaveCount(1);
    await page.getByTestId('flowchart-node-search-item').first().click();
    await expect(page.getByText(/已选中 1 个元素/)).toBeVisible();
  });

  test('paste mxGraph from draw.io: parsed, inserted and selected', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    const xml =
      '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
      '<mxCell id="n1" value="粘贴节点" style="rounded=0;html=1;" vertex="1" parent="1">' +
      '<mxGeometry x="10" y="20" width="120" height="60" as="geometry"/></mxCell>' +
      '</root></mxGraphModel>';

    await page.getByTestId('flowchart-canvas').click();
    await page.evaluate((payload) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', payload);
      window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt }));
    }, xml);

    await expect(page.locator(NODE)).toHaveCount(1);
    await expect(page.locator(NODE).filter({ hasText: '粘贴节点' })).toHaveCount(1);
    await expect(page.getByText(/已选中 1 个元素/)).toBeVisible();
  });

  test('insert a table and edit a cell in place', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await page.getByTestId('insert-table').click();

    await expect(page.getByTestId('flowchart-table')).toHaveCount(1);
    // 3×3 by default: the last cell exists
    await expect(page.getByTestId('table-cell-2-2')).toHaveCount(1);

    // Double-click the first cell → type text → ⌘/Ctrl+Enter commits (Enter inserts a newline)
    await page.getByTestId('table-cell-0-0').dblclick();
    const editor = page.getByTestId('table-cell-0-0').getByTestId('flowchart-table-cell-editor');
    await expect(editor).toBeVisible();
    await editor.fill('表头');
    await page.keyboard.press('Control+Enter');
    await expect(page.getByTestId('table-cell-0-0')).toHaveText('表头');
  });

  test('table cell text supports inline rich formatting', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    await page.getByTestId('insert-table').click();
    await expect(page.getByTestId('flowchart-table')).toHaveCount(1);

    await page.getByTestId('table-cell-0-0').dblclick();
    const editor = page.getByTestId('table-cell-0-0').getByTestId('flowchart-table-cell-editor');
    await expect(editor).toBeVisible();
    await page.keyboard.type('AB');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.getByTestId('flowchart-text-bold').click();

    // The ribbon command formats the live cell selection without ending editing
    await expect(editor).toBeVisible();
    await expect(page.getByTestId('flowchart-text-bold')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Control+Enter');

    const cell = page.getByTestId('table-cell-0-0');
    await expect(cell).toHaveText('AB');
    const runs = cell.getByTestId('table-cell-rich-0-0').locator('span');
    await expect(runs).toHaveCount(2);
    await expect(runs.nth(0)).toHaveText('A');
    await expect(runs.nth(0)).not.toHaveCSS('font-weight', '700');
    await expect(runs.nth(1)).toHaveText('B');
    await expect(runs.nth(1)).toHaveCSS('font-weight', '700');
  });

  test('node text: Enter inserts a newline for multiple lines and does not create a connected node', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 140, 120);
    await expect(page.locator(NODE)).toHaveCount(1);

    await page.locator(NODE).first().dblclick();
    const editor = page.locator('.react-flow__node [data-testid="flowchart-label-editor"]');
    await expect(editor).toBeVisible();

    await editor.fill('第一行');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('第二行');
    await page.keyboard.press('Control+Enter');

    // Key regression point: Enter only inserts a newline and must not trigger "create node below"
    await expect(page.locator(NODE)).toHaveCount(1);
    await expect(page.locator(NODE).first()).toContainText('第一行');
    await expect(page.locator(NODE).first()).toContainText('第二行');
  });

  test('node text: rich formatting buttons on the ribbon format the inline selection or the selected node', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    // Text color is an icon-only button with its label as tooltip; only the dynamic colour bar
    // under the "A" remains (the glyph itself carries no second, baked-in line)
    const textColorButton = page.getByTestId('flowchart-text-color');
    await expect(textColorButton).toHaveAttribute('title', '文字颜色');
    await expect(textColorButton).toHaveText('');
    await expect(textColorButton.locator('svg path')).toHaveCount(1);
    const colorBar = textColorButton.locator('span[aria-hidden="true"]');
    await expect(colorBar).toHaveCount(1);

    await dropProcess(page, 140, 120);
    await expect(page.locator(NODE)).toHaveCount(1);
    await page.locator(NODE).first().click();
    await expect(colorBar).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

    // Enter edit mode and type text; select the trailing character, then bold just that range from the ribbon
    await page.locator(NODE).first().dblclick();
    const editor = page.locator('.react-flow__node [data-testid="flowchart-label-editor"]');
    await expect(editor).toBeVisible();
    await page.keyboard.type('AB');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.getByTestId('flowchart-text-bold').click();

    // The ribbon command formats the inline selection without ending editing
    await expect(editor).toBeVisible();
    await expect(page.getByTestId('flowchart-text-bold')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Control+Enter');

    const richLabel = page.locator(NODE).first().getByTestId('flowchart-rich-label');
    await expect(richLabel).toContainText('AB');
    const runs = richLabel.locator('span');
    await expect(runs).toHaveCount(2);
    await expect(runs.nth(0)).toHaveText('A');
    await expect(runs.nth(0)).not.toHaveCSS('font-weight', '700');
    await expect(runs.nth(1)).toHaveText('B');
    await expect(runs.nth(1)).toHaveCSS('font-weight', '700');

    // With the node selected (not editing), the same buttons update the whole-node base style
    await page.locator(NODE).first().click();
    await page.getByTestId('flowchart-text-underline').click();
    await page.getByTestId('flowchart-text-italic').click();
    await expect(runs.nth(0)).toHaveCSS('text-decoration-line', 'underline');
    await expect(runs.nth(0)).toHaveCSS('font-style', 'italic');
    await expect(page.getByTestId('flowchart-text-underline')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  test('node text: inline editor keeps the same vertical/horizontal alignment as the rendered label', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 140, 120);
    const node = page.locator(NODE).first();
    await expect(node).toHaveCount(1);

    await node.dblclick();
    const editor = node.getByTestId('flowchart-label-editor');
    await expect(editor).toBeVisible();
    await page.keyboard.type('居中文本');

    const textRect = (element: SVGElement | HTMLElement) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const rect = range.getBoundingClientRect();
      return {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        cx: rect.x + rect.width / 2,
        cy: rect.y + rect.height / 2,
      };
    };
    const editingRect = await editor.evaluate(textRect);
    const nodeBox = (await node.boundingBox())!;
    // Default label alignment is center/middle: the editing text centers in the node
    expect(Math.abs(editingRect.cy - (nodeBox.y + nodeBox.height / 2))).toBeLessThan(3);
    expect(Math.abs(editingRect.cx - (nodeBox.x + nodeBox.width / 2))).toBeLessThan(3);

    await page.keyboard.press('Control+Enter');
    const label = node.getByTestId('flowchart-rich-label');
    await expect(label).toContainText('居中文本');
    const renderedRect = await label.evaluate(textRect);
    // The text does not jump when the edit surface is swapped for the rendered label
    expect(Math.abs(renderedRect.cy - editingRect.cy)).toBeLessThan(2);
    expect(Math.abs(renderedRect.cx - editingRect.cx)).toBeLessThan(2);
  });

  test('page-wide routing: right-click empty canvas triggers autoRouteEdges(all)', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 110, 90);
    await dropProcess(page, 420, 90);
    await connectNodes(page, 0, 1);
    await expect(page.locator(EDGE)).toHaveCount(1);

    await page.locator('.react-flow__pane').click({ button: 'right', position: { x: 10, y: 10 } });
    await page.getByTestId('context-route-all').click();
    await expect(page.locator(EDGE)).toHaveCount(1);
  });

  test('non-rect shapes: anchors and connectors land on the real outline (diamond / ellipse)', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 190, 140);
    await dropProcess(page, 600, 180);
    await expect(page.locator(NODE)).toHaveCount(2);

    // Switch the first shape to a diamond ("判断") and the second to an ellipse
    const diamond = page.locator(NODE).first();
    await diamond.click({ button: 'right' });
    await page
      .getByTestId('flow-context-menu')
      .getByRole('button', { name: '流程图', exact: true })
      .click();
    await page.getByTestId('context-shape-decision').click();
    await expect(diamond.locator('[data-kind]')).toHaveAttribute('data-kind', 'decision');

    const ellipse = page.locator(NODE).nth(1);
    await ellipse.click({ button: 'right' });
    await page
      .getByTestId('flow-context-menu')
      .getByRole('button', { name: '通用图形', exact: true })
      .click();
    await page.getByTestId('context-shape-ellipse').click();
    await expect(ellipse.locator('[data-kind]')).toHaveAttribute('data-kind', 'ellipse');

    // Every handle dot center lies on the diamond outline (|x|/(w/2) + |y|/(h/2) = 1), not at the bbox corners
    const dBox = (await diamond.boundingBox())!;
    const dHandles = await diamond.locator('.react-flow__handle').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }),
    );
    expect(dHandles).toHaveLength(8);
    for (const c of dHandles) {
      const nx = (c.x - dBox.x) / dBox.width;
      const ny = (c.y - dBox.y) / dBox.height;
      const norm = Math.abs(nx - 0.5) / 0.5 + Math.abs(ny - 0.5) / 0.5;
      expect(norm).toBeGreaterThan(0.94);
      expect(norm).toBeLessThan(1.06);
    }

    // Ellipse handles satisfy the ellipse equation
    const eBox = (await ellipse.boundingBox())!;
    const eHandles = await ellipse.locator('.react-flow__handle').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }),
    );
    for (const c of eHandles) {
      const nx = (c.x - eBox.x) / eBox.width;
      const ny = (c.y - eBox.y) / eBox.height;
      const e = ((nx - 0.5) / 0.5) ** 2 + ((ny - 0.5) / 0.5) ** 2;
      expect(e).toBeGreaterThan(0.88);
      expect(e).toBeLessThan(1.12);
    }

    // Drag from the diamond's top-left anchor and release on the ellipse body:
    // the connector starts on the diamond's upper-left edge (w/3, h/6) and ends on the ellipse outline
    await diamond.hover();
    const handle = (await diamond
      .locator('.react-flow__handle-top[data-handleid="t-l"]')
      .boundingBox())!;
    const eCenter = { x: eBox.x + eBox.width / 2, y: eBox.y + eBox.height / 2 };
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(eCenter.x, eCenter.y, { steps: 10 });
    await page.mouse.up();
    await expect(page.locator(EDGE)).toHaveCount(1);

    const ends = await page
      .locator('.react-flow__edge-path')
      .first()
      .evaluate((el) => {
        const path = el as SVGPathElement;
        const m = path.getScreenCTM()!;
        const a = path.getPointAtLength(0);
        const b = path.getPointAtLength(path.getTotalLength());
        const start = new DOMPoint(a.x, a.y).matrixTransform(m);
        const end = new DOMPoint(b.x, b.y).matrixTransform(m);
        return { start: { x: start.x, y: start.y }, end: { x: end.x, y: end.y } };
      });
    const dsx = (ends.start.x - dBox.x) / dBox.width;
    const dsy = (ends.start.y - dBox.y) / dBox.height;
    expect(dsx).toBeCloseTo(1 / 3, 1);
    expect(dsy).toBeCloseTo(1 / 6, 1);
    const enx = (ends.end.x - eBox.x) / eBox.width;
    const eny = (ends.end.y - eBox.y) / eBox.height;
    const ellipseEq = ((enx - 0.5) / 0.5) ** 2 + ((eny - 0.5) / 0.5) ** 2;
    expect(ellipseEq).toBeGreaterThan(0.9);
    expect(ellipseEq).toBeLessThan(1.1);

    // Switching the source shape re-measures its anchors: the existing edge endpoint moves onto the new outline
    await diamond.click({ button: 'right' });
    await page
      .getByTestId('flow-context-menu')
      .getByRole('button', { name: '通用图形', exact: true })
      .click();
    await page.getByTestId('context-shape-roundRect').click();
    await expect(diamond.locator('[data-kind]')).toHaveAttribute('data-kind', 'roundRect');
    await expect
      .poll(async () => {
        const b = (await diamond.boundingBox())!;
        const p = await page
          .locator('.react-flow__edge-path')
          .first()
          .evaluate((el) => {
            const path = el as SVGPathElement;
            const m = path.getScreenCTM()!;
            const pt = path.getPointAtLength(0);
            const sp = new DOMPoint(pt.x, pt.y).matrixTransform(m);
            return { x: sp.x, y: sp.y };
          });
        return Math.hypot((p.x - b.x) / b.width - 0.25, (p.y - b.y) / b.height);
      })
      .toBeLessThan(0.08);
  });

  test('dynamic outline anchors: dragging to an arbitrary outline point highlights the shape and snaps there', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 140, 120);
    await dropProcess(page, 600, 200);
    await expect(page.locator(NODE)).toHaveCount(2);

    const source = page.locator(NODE).first();
    const target = page.locator(NODE).nth(1);
    await changeShape(page, target, '通用图形', 'context-shape-ellipse');
    await target.click();
    await resizeSelected(page, 260, 160);
    await expect.poll(async () => Math.round((await target.boundingBox())!.width)).toBe(260);
    await expect.poll(async () => Math.round((await target.boundingBox())!.height)).toBe(160);
    const targetId = await target.getAttribute('data-id');
    const fixedHandles = await fixedHandleCenters(target);
    expect(fixedHandles).toHaveLength(8);

    await source.hover();
    const handle = (await source.locator('.react-flow__handle-right').boundingBox())!;
    const box = (await target.boundingBox())!;
    // Upper-right interior of the ellipse: inside the shape but farther than the anchor snap radius from every anchor
    const pointer = { x: box.x + box.width * 0.84, y: box.y + box.height * 0.26 };
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(pointer.x, pointer.y, { steps: 12 });

    // While dragging: the target outline is highlighted and the preview line snaps to an outline point
    const highlight = page.getByTestId('flowchart-outline-highlight');
    await expect(highlight).toBeVisible();
    await expect(highlight).toHaveAttribute('data-node-id', targetId!);
    await expect(page.getByTestId('flowchart-outline-snap-point')).toBeVisible();
    await page.mouse.up();

    await expect(page.locator(EDGE)).toHaveCount(1);
    await expect(highlight).toHaveCount(0);
    // A dynamic handle was added for the new outline anchor
    await expect(target.locator('.flow-outline-handle')).toHaveCount(1);
    // The connector endpoint lies on the ellipse outline, away from all 8 fixed anchors
    const end = await edgeEndpointScreen(page, 'end');
    const nb = (await target.boundingBox())!;
    const nx = (end.x - nb.x) / nb.width;
    const ny = (end.y - nb.y) / nb.height;
    const ellipseEq = ((nx - 0.5) / 0.5) ** 2 + ((ny - 0.5) / 0.5) ** 2;
    expect(ellipseEq).toBeGreaterThan(0.9);
    expect(ellipseEq).toBeLessThan(1.1);
    for (const h of fixedHandles) {
      expect(Math.hypot(end.x - h.x, end.y - h.y)).toBeGreaterThan(5);
    }
  });

  test('outline highlight while snapping to a fixed anchor keeps the fixed anchor', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 140, 120);
    await dropProcess(page, 560, 160);
    await expect(page.locator(NODE)).toHaveCount(2);

    const source = page.locator(NODE).first();
    const target = page.locator(NODE).nth(1);
    const targetId = await target.getAttribute('data-id');
    const fixedHandles = await fixedHandleCenters(target);
    const box = (await target.boundingBox())!;
    await source.hover();
    const handle = (await source.locator('.react-flow__handle-right').boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    // Just inside the target near its top-middle anchor (within the 12-unit anchor snap radius)
    await page.mouse.move(box.x + box.width / 2, box.y + 6, { steps: 10 });

    const highlight = page.getByTestId('flowchart-outline-highlight');
    await expect(highlight).toBeVisible();
    await expect(highlight).toHaveAttribute('data-node-id', targetId!);
    // Fixed anchors draw their own dot; no dynamic snap marker is added
    await expect(page.getByTestId('flowchart-outline-snap-point')).toHaveCount(0);
    await page.mouse.up();

    await expect(page.locator(EDGE)).toHaveCount(1);
    await expect(target.locator('.flow-outline-handle')).toHaveCount(0);
    const end = await edgeEndpointScreen(page, 'end');
    const nearestAnchor = Math.min(
      ...fixedHandles.map((h) => Math.hypot(end.x - h.x, end.y - h.y)),
    );
    expect(nearestAnchor).toBeLessThan(1.5);
  });

  test('outline drop: the created edge matches the preview and routes from the snapped side', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 140, 120);
    await dropProcess(page, 600, 200);
    await expect(page.locator(NODE)).toHaveCount(2);

    const source = page.locator(NODE).first();
    const target = page.locator(NODE).nth(1);
    const box = (await target.boundingBox())!;
    await source.hover();
    const handle = (await source.locator('.react-flow__handle-right').boundingBox())!;
    // Inside the target near its right edge (25% height): snaps to a right-side outline point, is outside the
    // anchor snap radius of every fixed anchor, and is not on the 10px grid.
    const pointer = { x: box.x + box.width - 6, y: box.y + box.height * 0.25 };
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(pointer.x, pointer.y, { steps: 12 });

    const previewEnd = await page.locator('.react-flow__connection-path').evaluate((el) => {
      const path = el as SVGPathElement;
      const p = path.getPointAtLength(path.getTotalLength());
      const m = path.getScreenCTM()!;
      const sp = new DOMPoint(p.x, p.y).matrixTransform(m);
      return { x: sp.x, y: sp.y };
    });
    await page.mouse.up();

    await expect(page.locator(EDGE)).toHaveCount(1);
    const end = await edgeEndpointScreen(page, 'end');
    // The final endpoint is exactly where the preview ended (no grid-snap shift on release)
    expect(Math.hypot(end.x - previewEnd.x, end.y - previewEnd.y)).toBeLessThan(1.5);
    // The dynamic anchor sits on the right side of the shape, so the edge approaches horizontally from the right
    const dynamic = target.locator('.flow-outline-handle');
    await expect(dynamic).toHaveCount(1);
    await expect(dynamic).toHaveAttribute('data-handlepos', 'right');
    const approach = await page
      .locator('.react-flow__edge-path')
      .first()
      .evaluate((el) => {
        const path = el as SVGPathElement;
        const endPoint = path.getPointAtLength(path.getTotalLength());
        const before = path.getPointAtLength(path.getTotalLength() - 4);
        return { dx: endPoint.x - before.x, dy: endPoint.y - before.y };
      });
    expect(Math.abs(approach.dx)).toBeGreaterThan(1);
    expect(Math.abs(approach.dy)).toBeLessThan(0.5);
  });

  test('reconnect: dragging an endpoint to an outline point uses a dynamic anchor', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 140, 120);
    await dropProcess(page, 560, 180);
    await expect(page.locator(NODE)).toHaveCount(2);

    // Create an edge on a fixed anchor first (drop near the target's top-middle anchor)
    const source = page.locator(NODE).first();
    const target = page.locator(NODE).nth(1);
    const targetBox = (await target.boundingBox())!;
    await source.hover();
    const sourceHandle = (await source.locator('.react-flow__handle-right').boundingBox())!;
    await page.mouse.move(
      sourceHandle.x + sourceHandle.width / 2,
      sourceHandle.y + sourceHandle.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + 6, { steps: 10 });
    await page.mouse.up();
    await expect(page.locator(EDGE)).toHaveCount(1);
    await expect(target.locator('.flow-outline-handle')).toHaveCount(0);

    await changeShape(page, target, '通用图形', 'context-shape-ellipse');
    await target.click();
    await resizeSelected(page, 260, 160);
    await expect.poll(async () => Math.round((await target.boundingBox())!.width)).toBe(260);
    const fixedHandles = await fixedHandleCenters(target);
    await expect(target.locator('.flow-outline-handle')).toHaveCount(0);

    await selectFirstEdge(page);
    const endpoint = page.locator('[data-testid="edge-endpoint"][data-end="target"]');
    await expect(endpoint).toBeVisible();
    const ep = (await endpoint.boundingBox())!;
    const box = (await target.boundingBox())!;
    // Lower-left interior: inside the ellipse, beyond the anchor snap radius from every anchor
    const pointer = { x: box.x + box.width * 0.2, y: box.y + box.height * 0.7 };
    await page.mouse.move(ep.x + ep.width / 2, ep.y + ep.height / 2);
    await page.mouse.down();
    await page.mouse.move(pointer.x, pointer.y, { steps: 12 });

    const highlight = page.getByTestId('flowchart-outline-highlight');
    await expect(highlight).toBeVisible();
    await expect(page.getByTestId('flowchart-outline-snap-point')).toBeVisible();
    await page.mouse.up();

    await expect(page.locator(EDGE)).toHaveCount(1);
    await expect(target.locator('.flow-outline-handle')).toHaveCount(1);
    const end = await edgeEndpointScreen(page, 'end');
    const nb = (await target.boundingBox())!;
    const nx = (end.x - nb.x) / nb.width;
    const ny = (end.y - nb.y) / nb.height;
    const ellipseEq = ((nx - 0.5) / 0.5) ** 2 + ((ny - 0.5) / 0.5) ** 2;
    expect(ellipseEq).toBeGreaterThan(0.9);
    expect(ellipseEq).toBeLessThan(1.1);
    for (const h of fixedHandles) {
      expect(Math.hypot(end.x - h.x, end.y - h.y)).toBeGreaterThan(5);
    }
  });

  test('independent connector: deleting a shape keeps its edge with a free endpoint and can be reattached', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 140, 120);
    await dropProcess(page, 620, 140);
    await dropProcess(page, 140, 420);
    await expect(page.locator(SHAPE)).toHaveCount(3);
    await connectNodes(page, 0, 1);
    await expect(page.locator(EDGE)).toHaveCount(1);

    // Delete the source shape through the context menu: the connector must stay on the canvas
    await page.locator(SHAPE).first().click({ button: 'right' });
    await page.getByTestId('context-delete').click();
    await expect(page.locator(SHAPE)).toHaveCount(2);
    await expect(page.locator(EDGE)).toHaveCount(1);

    // The selected edge's source node shows the free endpoint option
    await selectFirstEdge(page);
    const sourceSelect = page.getByLabel('起点节点');
    await expect(sourceSelect).toHaveValue('');
    await expect(sourceSelect.locator('option:checked')).toHaveText('自由端点');
    const sourceEndpoint = page.locator('[data-testid="edge-endpoint"][data-end="source"]');
    await expect(sourceEndpoint).toBeVisible();

    // Drag the free endpoint onto the remaining lower shape to reattach it
    const epBox = (await sourceEndpoint.boundingBox())!;
    const targetBox = (await page.locator(SHAPE).nth(1).boundingBox())!;
    await page.mouse.move(epBox.x + epBox.width / 2, epBox.y + epBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2, {
      steps: 12,
    });
    await page.mouse.up();
    await expect(page.locator(EDGE)).toHaveCount(1);
    await expect(page.locator('.react-flow__node-freeEndpoint')).toHaveCount(0);
    await expect(sourceSelect).not.toHaveValue('');
    await expect(sourceSelect.locator('option:checked')).not.toHaveText('自由端点');
  });

  test('independent connector: dragging an edge endpoint to empty canvas detaches it, dragging back reattaches', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 140, 120);
    await dropProcess(page, 520, 120);
    await expect(page.locator(SHAPE)).toHaveCount(2);
    await connectNodes(page, 0, 1);
    await expect(page.locator(EDGE)).toHaveCount(1);

    await selectFirstEdge(page);
    const targetSelect = page.getByLabel('终点节点');
    await expect(targetSelect).not.toHaveValue('');
    const targetEndpoint = page.locator('[data-testid="edge-endpoint"][data-end="target"]');
    await expect(targetEndpoint).toBeVisible();

    // Drop the target endpoint on empty canvas: the edge remains with a detached target
    const canvasBox = (await page.locator('.react-flow').boundingBox())!;
    const empty = {
      x: canvasBox.x + canvasBox.width * 0.78,
      y: canvasBox.y + canvasBox.height * 0.78,
    };
    const epBox = (await targetEndpoint.boundingBox())!;
    await page.mouse.move(epBox.x + epBox.width / 2, epBox.y + epBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(empty.x, empty.y, { steps: 12 });
    await page.mouse.up();

    await expect(page.locator(EDGE)).toHaveCount(1);
    await expect(targetSelect).toHaveValue('');
    await expect(targetSelect.locator('option:checked')).toHaveText('自由端点');
    await expect(page.getByLabel('起点节点')).not.toHaveValue('');
    const freeEnd = await edgeEndpointScreen(page, 'end');
    expect(Math.hypot(freeEnd.x - empty.x, freeEnd.y - empty.y)).toBeLessThan(20);

    // Drag the free endpoint back onto the second shape to reattach
    const freeBox = (await targetEndpoint.boundingBox())!;
    const targetBox = (await page.locator(SHAPE).nth(1).boundingBox())!;
    await page.mouse.move(freeBox.x + freeBox.width / 2, freeBox.y + freeBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2, {
      steps: 12,
    });
    await page.mouse.up();
    await expect(page.locator(EDGE)).toHaveCount(1);
    await expect(targetSelect).not.toHaveValue('');
  });

  test('independent connector: dropping a new connection on empty canvas creates a free-ended edge', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 140, 120);
    await expect(page.locator(SHAPE)).toHaveCount(1);

    const source = page.locator(SHAPE).first();
    const canvasBox = (await page.locator('.react-flow').boundingBox())!;
    const empty = {
      x: canvasBox.x + canvasBox.width * 0.72,
      y: canvasBox.y + canvasBox.height * 0.7,
    };
    await source.hover();
    const handle = (await source.locator('.react-flow__handle-right').boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(empty.x, empty.y, { steps: 12 });
    await page.mouse.up();

    await expect(page.locator(EDGE)).toHaveCount(1);
    const targetSelect = page.getByLabel('终点节点');
    await expect(targetSelect).toHaveValue('');
    await expect(targetSelect.locator('option:checked')).toHaveText('自由端点');
    const end = await edgeEndpointScreen(page, 'end');
    expect(Math.hypot(end.x - empty.x, end.y - empty.y)).toBeLessThan(20);
  });

  test('independent connector: reattaching a free endpoint of a standalone connector to a shape handle keeps the edge', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await createStandaloneConnector(page);
    await dropProcess(page, 520, 360);
    await dropProcess(page, 520, 580);
    await expect(page.locator(SHAPE)).toHaveCount(2);
    await expect(page.locator(EDGE)).toHaveCount(1);

    await selectFirstEdge(page);
    const sourceSelect = page.getByLabel('起点节点');
    const targetSelect = page.getByLabel('终点节点');
    await expect(sourceSelect).toHaveValue('');
    await expect(targetSelect).toHaveValue('');
    const sourceEndpoint = page.locator('[data-testid="edge-endpoint"][data-end="source"]');
    await expect(sourceEndpoint).toBeVisible();
    await expect(page.locator('.react-flow__node-freeEndpoint')).toHaveCount(2);

    // Drop the source endpoint directly on another shape's fixed anchor handle (React Flow native reconnect)
    const firstShape = page.locator(SHAPE).nth(0);
    await firstShape.hover();
    const firstHandle = (await firstShape.locator('.react-flow__handle-right').boundingBox())!;
    const epBox = (await sourceEndpoint.boundingBox())!;
    await page.mouse.move(epBox.x + epBox.width / 2, epBox.y + epBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      firstHandle.x + firstHandle.width / 2,
      firstHandle.y + firstHandle.height / 2,
      { steps: 12 },
    );
    await page.mouse.up();

    // The edge must stay visible: source attached, target still detached at its original point
    await expect(page.locator(EDGE)).toHaveCount(1);
    await expect(page.locator('.react-flow__edge-path')).toHaveCount(1);
    await expect(sourceSelect).not.toHaveValue('');
    await expect(sourceSelect.locator('option:checked')).not.toHaveText('自由端点');
    await expect(targetSelect).toHaveValue('');
    await expect(page.locator('.react-flow__node-freeEndpoint')).toHaveCount(1);

    // The remaining free endpoint can be attached to the second shape as well
    const targetEndpoint = page.locator('[data-testid="edge-endpoint"][data-end="target"]');
    await expect(targetEndpoint).toBeVisible();
    const secondBox = (await page.locator(SHAPE).nth(1).boundingBox())!;
    const tpBox = (await targetEndpoint.boundingBox())!;
    await page.mouse.move(tpBox.x + tpBox.width / 2, tpBox.y + tpBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(secondBox.x + secondBox.width / 2, secondBox.y + secondBox.height / 2, {
      steps: 12,
    });
    await page.mouse.up();
    await expect(page.locator(EDGE)).toHaveCount(1);
    await expect(page.locator('.react-flow__edge-path')).toHaveCount(1);
    await expect(targetSelect).not.toHaveValue('');
    await expect(page.locator('.react-flow__node-freeEndpoint')).toHaveCount(0);
  });

  test('independent connector: a standalone connector can be dragged as a whole and nudged with arrow keys', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await createStandaloneConnector(page);
    await selectFirstEdge(page);
    const beforeStart = await edgeEndpointScreen(page, 'start');
    const beforeEnd = await edgeEndpointScreen(page, 'end');
    // Start away from the midpoint (the label placeholder overlays the center when selected)
    const grab = await edgePathPointScreen(page, 0.25);
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 120, grab.y + 80, { steps: 12 });
    await page.mouse.up();

    const afterStart = await edgeEndpointScreen(page, 'start');
    const afterEnd = await edgeEndpointScreen(page, 'end');
    expect(afterStart.x - beforeStart.x).toBeGreaterThan(105);
    expect(afterStart.y - beforeStart.y).toBeGreaterThan(65);
    expect(afterEnd.x - beforeEnd.x).toBeGreaterThan(105);
    expect(afterEnd.y - beforeEnd.y).toBeGreaterThan(65);
    // Whole connector moved by the same translation, keeping its length
    expect(Math.abs(afterStart.x - beforeStart.x - (afterEnd.x - beforeEnd.x))).toBeLessThan(1.5);
    expect(Math.abs(afterStart.y - beforeStart.y - (afterEnd.y - beforeEnd.y))).toBeLessThan(1.5);
    // Still selected after the drag
    await expect(page.getByLabel('起点节点')).toHaveValue('');
    await expect(page.locator('[data-testid="edge-endpoint"]')).toHaveCount(2);

    // Arrow key nudges the selected standalone connector
    await page.keyboard.press('ArrowRight');
    const nudged = await edgeEndpointScreen(page, 'start');
    expect(nudged.x - afterStart.x).toBeGreaterThan(0.4);
    expect(nudged.x - afterStart.x).toBeLessThan(1.6);
    expect(Math.abs(nudged.y - afterStart.y)).toBeLessThan(0.5);
  });

  test('independent connector: dragging one endpoint of a standalone connector moves only that end', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await createStandaloneConnector(page);
    await selectFirstEdge(page);
    const beforeStart = await edgeEndpointScreen(page, 'start');
    const beforeEnd = await edgeEndpointScreen(page, 'end');
    const sourceEndpoint = page.locator('[data-testid="edge-endpoint"][data-end="source"]');
    const epBox = (await sourceEndpoint.boundingBox())!;
    await page.mouse.move(epBox.x + epBox.width / 2, epBox.y + epBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(epBox.x + epBox.width / 2 - 80, epBox.y + epBox.height / 2 + 60, {
      steps: 12,
    });
    await page.mouse.up();

    const afterStart = await edgeEndpointScreen(page, 'start');
    const afterEnd = await edgeEndpointScreen(page, 'end');
    expect(afterStart.x - beforeStart.x).toBeLessThan(-65);
    expect(afterStart.y - beforeStart.y).toBeGreaterThan(45);
    expect(Math.abs(afterEnd.x - beforeEnd.x)).toBeLessThan(1.5);
    expect(Math.abs(afterEnd.y - beforeEnd.y)).toBeLessThan(1.5);
    await expect(page.locator(EDGE)).toHaveCount(1);
    await expect(page.getByLabel('起点节点')).toHaveValue('');
    await expect(page.getByLabel('终点节点')).toHaveValue('');
    await expect(page.locator('.react-flow__node-freeEndpoint')).toHaveCount(2);
  });

  test('onboarding: opens automatically on first visit and never again after skipping', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await page.evaluate(() =>
      window.localStorage.removeItem('syntools:flowchart-editor.onboarding.v1'),
    );
    await page.reload();

    const guide = page.getByTestId('flowchart-onboarding');
    await expect(guide).toBeVisible();
    await expect(page.getByTestId('onboarding-step')).toBeVisible();

    await page.getByTestId('onboarding-skip').click();
    await expect(guide).toHaveCount(0);

    await page.reload();
    await expect(page.getByTestId('flowchart-onboarding')).toHaveCount(0);
  });

  test('shape palette drag preview uses the final node size', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    const button = page.getByRole('button', { name: '矩形', exact: true });
    const box = (await button.boundingBox())!;

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();

    const ghost = page.getByTestId('flowchart-shape-drag-ghost');
    await expect(ghost).toHaveCount(1);
    const preview = ghost.locator('svg');
    await expect(preview).toHaveAttribute('width', '150');
    await expect(preview).toHaveAttribute('height', '64');

    const canvas = (await page.locator('.react-flow').boundingBox())!;
    await page.mouse.move(canvas.x + 300, canvas.y + 200, { steps: 10 });
    await page.mouse.up();

    await expect(ghost).toHaveCount(0);
    await expect(page.locator(NODE)).toHaveCount(1);
  });

  test('text shape drag preview shows the default Text label', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    const button = page.getByRole('button', { name: '文本', exact: true });
    const box = (await button.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();

    const ghost = page.getByTestId('flowchart-shape-drag-ghost');
    await expect(ghost).toHaveCount(1);
    await expect(ghost).toContainText('Text');
    await expect(ghost.locator('svg')).toHaveAttribute('width', '120');
    await expect(ghost.locator('svg')).toHaveAttribute('height', '40');

    const canvas = (await page.locator('.react-flow').boundingBox())!;
    await page.mouse.move(canvas.x + 300, canvas.y + 200, { steps: 10 });
    await page.mouse.up();
    await expect(ghost).toHaveCount(0);
    await expect(
      page.locator(`${SHAPE} [data-kind="text"] [data-testid="flowchart-node-label"]`),
    ).toContainText('Text');
  });

  test('UML fork/join palette glyph is filled solid like the canvas bar', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    const glyph = page
      .getByRole('button', { name: '分叉/汇合', exact: true })
      .locator('.flow-shape-glyph__shape');
    await expect(glyph).toHaveClass(/flow-shape-glyph__shape--solid/);
    await expect(glyph).toHaveCSS('fill', 'rgb(37, 99, 235)');
  });

  test('general cloud palette glyph fills the thumbnail box', async ({ page }) => {
    await page.goto('/tools/flowchart-editor');
    const general = page
      .locator('section')
      .filter({ has: page.getByRole('button', { name: '通用图形', exact: true }) });
    const glyph = general
      .getByRole('button', { name: '云', exact: true })
      .locator('svg.flow-shape-glyph');
    const ratios = await glyph.evaluate((svg) => {
      const path = svg.querySelector('path') as SVGGraphicsElement;
      const b = path.getBBox();
      const vb = (svg as SVGSVGElement).viewBox.baseVal;
      return { width: b.width / vb.width, height: b.height / vb.height };
    });
    expect(ratios.width).toBeGreaterThan(0.95);
    expect(ratios.height).toBeGreaterThan(0.95);
  });

  test('new general shapes: transparent text, straight connectors and arrow variants', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    const names = [
      '文本',
      '向左箭头',
      '向上箭头',
      '向下箭头',
      '左右箭头',
      '上下箭头',
      '左旋箭头',
      '右旋箭头',
      '左转箭头',
      '右转箭头',
      '直线连接线',
      '带箭头直线连接线',
      '圆形',
      '延迟',
      '心形',
      '标签',
    ];
    for (const name of names) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    }
    // Text is the first entry of the general shapes category and uses a bold T glyph
    const general = page
      .locator('section')
      .filter({ has: page.getByRole('button', { name: '通用图形', exact: true }) });
    await expect(
      general.getByTestId('shape-grid').first().locator('button').first(),
    ).toHaveAttribute('title', '文本');
    await expect(
      page.getByRole('button', { name: '文本', exact: true }).locator('svg.flow-shape-glyph path'),
    ).toHaveCount(1);
    for (const name of ['文本', '带箭头直线连接线', '直线连接线', '向左箭头']) {
      await page.getByRole('button', { name, exact: true }).click();
    }
    await expect(page.locator(SHAPE)).toHaveCount(4);
    const kinds = await page
      .locator(`${SHAPE} [data-kind]`)
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-kind')));
    expect(kinds).toEqual(['text', 'arrowLine', 'line', 'arrowLeft']);
    const textSurface = page.locator(`${SHAPE} [data-kind="text"] svg g`).first();
    await expect(textSurface).toHaveAttribute('fill', 'transparent');
    await expect(textSurface).toHaveAttribute('stroke', 'transparent');
    await expect(
      page.locator(`${SHAPE} [data-kind="text"] [data-testid="flowchart-node-label"]`),
    ).toContainText('Text');
  });

  test('selection visuals: thin cross anchors and a clear dashed selection outline', async ({
    page,
  }) => {
    await page.goto('/tools/flowchart-editor');
    await dropProcess(page, 300, 220);
    const node = page.locator(NODE).first();
    await node.click();

    const outline = node.getByTestId('flowchart-selection-outline');
    await expect(outline).toBeVisible();
    await expect(outline).toHaveAttribute('stroke', '#2563EB');
    await expect(outline).toHaveAttribute('stroke-dasharray', '5 4');
    await expect(outline).toHaveAttribute('stroke-width', '1.5');
    await expect(outline).not.toHaveAttribute('stroke-opacity', /.+/);

    const crosses = node.getByTestId('flowchart-anchor-cross');
    await expect(crosses).toHaveCount(8);
    await expect(crosses.first().locator('svg path')).toHaveCount(1);
    await expect(crosses.first()).not.toHaveClass(/rounded-full/);

    // Rectangular shapes already outline their resize frame, so no second bounding box is drawn
    await expect(node.getByTestId('flowchart-selection-bounds')).toHaveCount(0);

    // Switching to a diamond leaves the handle area outside the contour, so a thin opaque dashed frame is added
    await node.click({ button: 'right' });
    await page
      .getByTestId('flow-context-menu')
      .getByRole('button', { name: '流程图', exact: true })
      .click();
    await page.getByTestId('context-shape-decision').click();
    const bounds = node.getByTestId('flowchart-selection-bounds');
    await expect(bounds).toBeVisible();
    await expect(bounds).toHaveAttribute('stroke', '#3B82F6');
    await expect(bounds).toHaveAttribute('stroke-width', '1');
    await expect(bounds).toHaveAttribute('stroke-dasharray', '3 3');
    await expect(bounds).not.toHaveAttribute('stroke-opacity', /.+/);
  });
});

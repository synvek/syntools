import { describe, expect, it, vi } from 'vitest';

// raster.ts pulls in Konva, which needs the native `canvas` package under Node; layout tests never rasterize
vi.mock('./raster', () => ({
  renderSlideToDataUrl: () => 'data:image/png;base64,STUB',
  renderNotesToDataUrl: () => undefined,
  dataUrlToBytes: () => new Uint8Array([0]),
}));

import { buildPrintPages, DEFAULT_PRINT_OPTIONS } from './print';

/** 3-up handout layout and the notes strip (M2-4) */

describe('讲义布局', () => {
  it('3 张布局为单列三行', () => {
    const pages = buildPrintPages(3, { ...DEFAULT_PRINT_OPTIONS, perPage: 3 });
    expect(pages).toHaveLength(1);
    expect(pages[0].slots).toHaveLength(3);
    // One column: every slot shares the same left edge
    expect(new Set(pages[0].slots.map((slot) => slot.x)).size).toBe(1);
    // Three distinct rows, top to bottom
    const rows = pages[0].slots.map((slot) => slot.y);
    expect(rows[0]).toBeLessThan(rows[1]);
    expect(rows[1]).toBeLessThan(rows[2]);
  });

  it('不勾选备注时不留备注空间', () => {
    const pages = buildPrintPages(1, { ...DEFAULT_PRINT_OPTIONS, perPage: 1 });
    expect(pages[0].slots[0].notesHeight).toBe(0);
  });

  it('勾选备注后幻灯片让出空间，备注带位于其下方', () => {
    const plain = buildPrintPages(1, { ...DEFAULT_PRINT_OPTIONS, perPage: 1 });
    const handout = buildPrintPages(1, {
      ...DEFAULT_PRINT_OPTIONS,
      perPage: 1,
      includeNotes: true,
    });
    const plainSlot = plain[0].slots[0];
    const slot = handout[0].slots[0];

    expect(slot.notesHeight).toBeGreaterThan(0);
    // Notes start at or below the slide's bottom edge, never overlapping it
    expect(slot.notesY).toBeGreaterThanOrEqual(slot.y + slot.height);
    // The strip stays inside the printable area
    expect(slot.notesY + slot.notesHeight).toBeLessThanOrEqual(
      handout[0].height - DEFAULT_PRINT_OPTIONS.margin + 0.01,
    );
    // Width-bound cells keep the same slide size; taller notes simply use the spare room
    expect(slot.width).toBeLessThanOrEqual(plainSlot.width + 0.01);
  });

  it('按真实页索引排布，跳过隐藏页', () => {
    const pages = buildPrintPages(2, { ...DEFAULT_PRINT_OPTIONS, perPage: 2 }, 16 / 9, [0, 2]);
    expect(pages).toHaveLength(1);
    expect(pages[0].slots.map((slot) => slot.slideIndex)).toEqual([0, 2]);
  });

  it('页码按可见页数量分页', () => {
    const pages = buildPrintPages(5, { ...DEFAULT_PRINT_OPTIONS, perPage: 2 }, 16 / 9, [0, 2, 4]);
    expect(pages).toHaveLength(2);
    expect(pages[1].slots.map((slot) => slot.slideIndex)).toEqual([4]);
  });
});

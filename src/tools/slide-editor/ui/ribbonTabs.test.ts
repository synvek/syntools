import type { TFunction } from 'i18next';
import { describe, expect, it, vi } from 'vitest';
import type { RibbonGroup, RibbonItem, RibbonTab } from '@/core/components/ribbon/types';
import { createDoc, createShapeElement, createTextElement, rectGeometry } from '../model/factory';
import type { ShapeElement } from '../model/types';
import {
  buildSlideRibbonTabs,
  nextSlideActiveTab,
  resolveSlideContextTab,
  type SlideRibbonContext,
} from './ribbonTabs';

const t = ((key: string) => key) as unknown as TFunction;

function makeShape(overrides: Partial<ShapeElement> = {}): ShapeElement {
  const created = createShapeElement(createDoc(), rectGeometry());
  if (created.type !== 'shape') throw new Error('factory did not create a shape');
  return { ...created, x: 80, y: 90, width: 240, height: 160, ...overrides };
}

function makeContext(overrides: Partial<SlideRibbonContext> = {}): SlideRibbonContext {
  return {
    t,
    hasSelection: true,
    selectionCount: 1,
    canCombine: false,
    canDistribute: false,
    canUndo: false,
    canRedo: false,
    canText: true,
    canFill: true,
    canStroke: true,
    canCorner: false,
    canShadow: true,
    run: { size: 18, bold: true },
    align: 'left',
    listKind: 'none',
    fontFamily: 'Arial',
    fontSize: 18,
    fillColor: '#4472C4',
    strokeColor: '#2F5597',
    strokeWidth: 2,
    opacity: 1,
    cornerRadius: 0,
    shadow: true,
    lineSpacing: 1.2,
    scale: 1,
    gridSnap: false,
    showRulers: true,
    spellcheck: false,
    penMode: false,
    pathEdit: false,
    canEditPoints: true,
    allLocked: false,
    anyHidden: false,
    painterActive: false,
    masterView: false,
    shape: null,
    shapeChangeOpen: false,
    toggleShapeChange: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    stepFontSize: vi.fn(),
    applyRunStyle: vi.fn(),
    applyAlign: vi.fn(),
    applyList: vi.fn(),
    applyLineSpacing: vi.fn(),
    applyFill: vi.fn(),
    applyStroke: vi.fn(),
    applyStrokeWidth: vi.fn(),
    applyOpacity: vi.fn(),
    applyCornerRadius: vi.fn(),
    applyShadow: vi.fn(),
    insertText: vi.fn(),
    insertLine: vi.fn(),
    insertTable: vi.fn(),
    insertShape: vi.fn(),
    applyShapePreset: vi.fn(),
    editText: vi.fn(),
    pickImage: vi.fn(),
    pickMedia: vi.fn(),
    openInsertPanel: vi.fn(),
    openRightPanel: vi.fn(),
    present: vi.fn(),
    bringToFront: vi.fn(),
    sendToBack: vi.fn(),
    bringForward: vi.fn(),
    sendBackward: vi.fn(),
    alignSelected: vi.fn(),
    distributeSelected: vi.fn(),
    groupSelected: vi.fn(),
    ungroupSelected: vi.fn(),
    toggleFlip: vi.fn(),
    combine: vi.fn(),
    toggleLockSelected: vi.fn(),
    toggleVisibleSelected: vi.fn(),
    copyFormat: vi.fn(),
    applyFormat: vi.fn(),
    clearFormatPainter: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    zoomFit: vi.fn(),
    zoomTo: vi.fn(),
    toggleGridSnap: vi.fn(),
    toggleRulers: vi.fn(),
    toggleSpellcheck: vi.fn(),
    togglePen: vi.fn(),
    togglePathEdit: vi.fn(),
    toggleMasterView: vi.fn(),
    moveSlideUp: vi.fn(),
    ...overrides,
  };
}

function groupOf(tab: RibbonTab, id: string): RibbonGroup {
  const group = tab.groups.find((item) => item.id === id);
  if (!group) throw new Error(`missing group ${id}`);
  return group;
}

function itemsOf(group: RibbonGroup): RibbonItem[] {
  return group.rows ? group.rows.flat() : group.items;
}

function itemOf(tab: RibbonTab, groupId: string, itemId: string): RibbonItem {
  const item = itemsOf(groupOf(tab, groupId)).find((entry) => entry.id === itemId);
  if (!item) throw new Error(`missing item ${groupId}/${itemId}`);
  return item;
}

describe('slide contextual shape tab', () => {
  const shape = makeShape();

  it('only a shape resolves to the contextual tab; base tabs stay unchanged', () => {
    const doc = createDoc();
    const text = createTextElement(doc, '标题');
    expect(resolveSlideContextTab(undefined)).toBeNull();
    expect(resolveSlideContextTab(text)).toBeNull();
    expect(resolveSlideContextTab(shape)).toBe('shape-format');

    const base = buildSlideRibbonTabs(makeContext());
    expect(base.map((tab) => tab.id)).toEqual([
      'home',
      'insert',
      'draw',
      'design',
      'animation',
      'slideshow',
      'review',
      'view',
    ]);
  });

  it('appends 形状格式 with only change / style / text commands when a shape is active', () => {
    const applyShapePreset = vi.fn();
    const toggleShapeChange = vi.fn();
    const ctx = makeContext({
      shape,
      applyShapePreset,
      toggleShapeChange,
      shapeChangeOpen: true,
    });
    const tabs = buildSlideRibbonTabs(ctx);
    expect(tabs.map((tab) => tab.id)).toEqual([
      'home',
      'insert',
      'draw',
      'design',
      'animation',
      'slideshow',
      'review',
      'view',
      'shape-format',
    ]);
    const tab = tabs[tabs.length - 1]!;
    expect(tab.label).toBe('tools.slide.tabShapeFormat');
    expect(tab.groups.map((group) => group.id)).toEqual([
      'shape-change',
      'shape-style',
      'shape-text',
    ]);

    // 更改形状 opens the shared visual gallery and applies the picked preset
    const changeShape = itemOf(tab, 'shape-change', 'change-shape');
    expect(changeShape.kind).toBe('toggle');
    if (changeShape.kind === 'toggle') {
      expect(changeShape.active).toBe(true);
      changeShape.onSelect();
      expect(toggleShapeChange).toHaveBeenCalledTimes(1);
    }
    const gallery = groupOf(tab, 'shape-change').overlay as {
      props: { onPick: (prst: string) => void; activePrst: string };
    };
    expect(gallery).toBeTruthy();
    expect(gallery.props.activePrst).toBe('rect');
    gallery.props.onPick('ellipse');
    expect(applyShapePreset).toHaveBeenCalledWith('ellipse');
    expect(toggleShapeChange).toHaveBeenCalledTimes(2);

    const editText = itemOf(tab, 'shape-change', 'edit-text');
    expect(editText.kind).toBe('button');
    if (editText.kind === 'button') {
      editText.onSelect();
      expect(ctx.editText).toHaveBeenCalledTimes(1);
    }

    // Shape style: fill / stroke / width / opacity / shadow
    const fill = itemOf(tab, 'shape-style', 'fill');
    expect(fill.kind).toBe('color');
    if (fill.kind === 'color') {
      fill.onPick('#C00000');
      expect(ctx.applyFill).toHaveBeenCalledWith('#C00000');
      fill.onReset?.();
      expect(ctx.applyFill).toHaveBeenCalledWith(null);
    }
    const stroke = itemOf(tab, 'shape-style', 'stroke');
    if (stroke.kind === 'color') {
      stroke.onPick('#00B050');
      expect(ctx.applyStroke).toHaveBeenCalledWith('#00B050');
      stroke.onReset?.();
      expect(ctx.applyStrokeWidth).toHaveBeenCalledWith(0);
    }
    const strokeWidth = itemOf(tab, 'shape-style', 'stroke-width');
    if (strokeWidth.kind === 'select') {
      strokeWidth.onChange('4');
      expect(ctx.applyStrokeWidth).toHaveBeenCalledWith(4);
    }
    const opacity = itemOf(tab, 'shape-style', 'opacity');
    if (opacity.kind === 'select') {
      opacity.onChange('50');
      expect(ctx.applyOpacity).toHaveBeenCalledWith(50);
    }
    const shadow = itemOf(tab, 'shape-style', 'shadow');
    expect(shadow.kind).toBe('toggle');
    if (shadow.kind === 'toggle') {
      expect(shadow.active).toBe(true);
      shadow.onSelect();
      expect(ctx.applyShadow).toHaveBeenCalledWith(false);
    }

    // Shape text: size / colour / bold / alignment
    const fontSize = itemOf(tab, 'shape-text', 'font-size');
    if (fontSize.kind === 'select') {
      expect(fontSize.editable).toBe(true);
      fontSize.onChange('32');
      expect(ctx.applyRunStyle).toHaveBeenCalledWith({ size: 32 });
    }
    const textColor = itemOf(tab, 'shape-text', 'text-color');
    if (textColor.kind === 'color') {
      // Icon-only button with tooltip; the dynamic colour bar under the A shows the current colour
      expect(textColor.size).toBe('small');
      textColor.onPick('#112233');
      expect(ctx.applyRunStyle).toHaveBeenCalledWith({ color: '#112233' });
    }
    const bold = itemOf(tab, 'shape-text', 'bold');
    expect(bold.kind).toBe('toggle');
    if (bold.kind === 'toggle') {
      bold.onSelect();
      expect(ctx.applyRunStyle).toHaveBeenCalledWith({ bold: false });
    }
    const center = itemOf(tab, 'shape-text', 'align-center');
    expect(center.kind).toBe('toggle');
    if (center.kind === 'toggle') {
      expect(center.active).toBe(false);
      center.onSelect();
      expect(ctx.applyAlign).toHaveBeenCalledWith('center');
    }

    // Generic arrange / grouping / lock commands stay on 开始 instead of cluttering shape properties
    const home = tabs.find((entry) => entry.id === 'home')!;
    expect(groupOf(home, 'arrange').items.length).toBeGreaterThan(0);
    const shapeItemIds = tab.groups.flatMap((group) => itemsOf(group)).map((entry) => entry.id);
    for (const id of [
      'bring-front',
      'send-back',
      'group',
      'ungroup',
      'flip',
      'boolean',
      'lock',
      'hide',
    ]) {
      expect(shapeItemIds).not.toContain(id);
    }
  });

  it('activates the contextual tab on selection and restores the last base tab afterwards', () => {
    const shapeTab = 'shape-format' as const;
    expect(nextSlideActiveTab('insert', shapeTab, 'insert')).toBe('shape-format');
    expect(nextSlideActiveTab('shape-format', null, 'insert')).toBe('insert');
    // Already on a base tab when the shape goes away: keep what the user picked
    expect(nextSlideActiveTab('view', null, 'insert')).toBe('view');
    // Manual tab choice while a shape stays selected is only overridden by the next context change
    expect(nextSlideActiveTab('home', shapeTab, 'home')).toBe('shape-format');
    expect(nextSlideActiveTab(undefined, null, 'home')).toBeUndefined();
  });

  it('hides shape-only commands behind disabled flags when the selection supports less', () => {
    const ctx = makeContext({
      shape: makeShape(),
      hasSelection: false,
      canText: false,
      canFill: false,
      canStroke: false,
      canShadow: false,
      canEditPoints: false,
    });
    const tabs = buildSlideRibbonTabs(ctx);
    const tab = tabs.find((entry) => entry.id === 'shape-format')!;
    expect(itemOf(tab, 'shape-style', 'stroke-width')).toMatchObject({ disabled: true });
    expect(itemOf(tab, 'shape-style', 'opacity')).toMatchObject({ disabled: true });
    expect(itemOf(tab, 'shape-style', 'shadow')).toMatchObject({ disabled: true });
    expect(itemOf(tab, 'shape-text', 'bold')).toMatchObject({ disabled: true });
    expect(itemOf(tab, 'shape-change', 'edit-points')).toMatchObject({ disabled: true });
  });
});

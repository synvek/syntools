import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '@/core/i18n';
import { createDoc, createShapeElement, createTextElement, rectGeometry } from '../model/factory';
import type { ShapeElement } from '../model/types';
import { useSlideStore } from '../store';
import { registerSlideStrings } from '../strings';
import { SlideToolbar } from './SlideToolbar';

/**
 * Wiring test for the slide toolbar's contextual 形状格式 tab: selection drives the active tab
 * (not a second toolbar), commands mutate the selected shape through the store, and leaving the
 * shape restores the last base tab the user was on.
 */

beforeAll(() => {
  registerSlideStrings(i18n);
});

beforeEach(() => {
  useSlideStore.setState({
    selection: [],
    past: [],
    future: [],
    pendingTextEditId: null,
    groupPath: [],
    pathEditId: null,
    insertPanel: null,
    viewMode: 'normal',
    slideIndex: 0,
  });
});

function seedDoc() {
  const doc = createDoc();
  const text = createTextElement(doc, '标题');
  const shape = createShapeElement(doc, rectGeometry());
  useSlideStore.getState().loadDoc({
    ...doc,
    slides: doc.slides.map((slide, index) =>
      index === 0 ? { ...slide, elements: [text, shape] } : slide,
    ),
  });
  useSlideStore.getState().select([]);
  return { text, shape };
}

function renderToolbar() {
  return render(
    <SlideToolbar onFailure={vi.fn()} onOpenRightPanel={vi.fn()} onPresent={vi.fn()} />,
  );
}

function currentShape(id: string): ShapeElement {
  const element = useSlideStore.getState().doc.slides[0]?.elements.find((item) => item.id === id);
  if (!element || element.type !== 'shape') throw new Error('selected shape is missing');
  return element;
}

describe('SlideToolbar contextual shape tab', () => {
  it('switches to 形状格式 when a shape is selected and restores the previous base tab', () => {
    const { text, shape } = seedDoc();
    renderToolbar();

    const tab = (name: string) => screen.getByRole('tab', { name });
    expect(screen.queryByRole('tab', { name: '形状格式' })).toBeNull();

    fireEvent.click(tab('插入'));
    expect(tab('插入')).toHaveAttribute('aria-selected', 'true');

    act(() => useSlideStore.getState().select([shape.id]));
    expect(tab('形状格式')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('ribbon-shape-change-change-shape')).toBeInTheDocument();
    expect(screen.getByTestId('ribbon-shape-style-stroke-width')).toBeInTheDocument();
    expect(screen.getByTestId('ribbon-shape-text-bold')).toBeInTheDocument();

    // Selecting a text box is not a shape: contextual tab leaves and 插入 comes back
    act(() => useSlideStore.getState().select([text.id]));
    expect(screen.queryByRole('tab', { name: '形状格式' })).toBeNull();
    expect(tab('插入')).toHaveAttribute('aria-selected', 'true');
  });

  it('keeps a manually chosen base tab when the shape is deselected', () => {
    const { shape } = seedDoc();
    renderToolbar();

    fireEvent.click(screen.getByRole('tab', { name: '插入' }));
    act(() => useSlideStore.getState().select([shape.id]));
    expect(screen.getByRole('tab', { name: '形状格式' })).toHaveAttribute('aria-selected', 'true');

    // While the shape is selected the user can still browse another tab
    fireEvent.click(screen.getByRole('tab', { name: '开始' }));
    expect(screen.getByRole('tab', { name: '开始' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('ribbon-font-bold')).toBeInTheDocument();

    act(() => useSlideStore.getState().select([]));
    expect(screen.queryByRole('tab', { name: '形状格式' })).toBeNull();
    expect(screen.getByRole('tab', { name: '开始' })).toHaveAttribute('aria-selected', 'true');
  });

  it('wires shape preset, style, text and edit-text commands to the selected shape', () => {
    const { shape } = seedDoc();
    renderToolbar();
    act(() => useSlideStore.getState().select([shape.id]));
    expect(screen.getByRole('tab', { name: '形状格式' })).toHaveAttribute('aria-selected', 'true');

    // 更改形状 → 椭圆（与文字处理器一致的形状库网格）
    fireEvent.click(screen.getByTestId('ribbon-shape-change-change-shape'));
    const gallery = screen.getByTestId('shape-change-menu');
    expect(gallery).toBeInTheDocument();
    fireEvent.click(gallery.querySelector('[data-shape-preset="ellipse"]') as HTMLElement);
    expect(currentShape(shape.id).geom.prst).toBe('ellipse');
    expect(screen.queryByTestId('shape-change-menu')).toBeNull();

    // 线宽 4 / 透明度 50% / 阴影
    const strokeWidthBox = within(screen.getByTestId('ribbon-shape-style-stroke-width')).getByRole(
      'combobox',
    );
    fireEvent.click(strokeWidthBox);
    fireEvent.click(screen.getByRole('option', { name: '4' }));
    expect(currentShape(shape.id).stroke?.width).toBe(4);

    const opacityBox = within(screen.getByTestId('ribbon-shape-style-opacity')).getByRole(
      'combobox',
    );
    fireEvent.click(opacityBox);
    fireEvent.click(screen.getByRole('option', { name: '50' }));
    expect(currentShape(shape.id).opacity).toBe(0.5);

    const shadow = screen.getByTestId('ribbon-shape-style-shadow');
    expect(shadow).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(shadow);
    expect(shadow).toHaveAttribute('aria-pressed', 'true');
    expect(currentShape(shape.id).shadow).toBeDefined();

    // 文本：字号 / 加粗 / 居中
    const fontSizeBox = within(screen.getByTestId('ribbon-shape-text-font-size')).getByRole(
      'combobox',
    );
    fireEvent.change(fontSizeBox, { target: { value: '32' } });
    fireEvent.keyDown(fontSizeBox, { key: 'Enter' });
    expect(currentShape(shape.id).body?.paragraphs[0]?.runs[0]?.style?.size).toBe(32);

    const bold = screen.getByTestId('ribbon-shape-text-bold');
    fireEvent.click(bold);
    expect(bold).toHaveAttribute('aria-pressed', 'true');
    expect(currentShape(shape.id).body?.paragraphs[0]?.runs[0]?.style?.bold).toBe(true);

    const center = screen.getByTestId('ribbon-shape-text-align-center');
    fireEvent.click(center);
    expect(center).toHaveAttribute('aria-pressed', 'true');
    expect(currentShape(shape.id).body?.paragraphs[0]?.align).toBe('center');

    // 编辑文字 asks the canvas to open the inline editor for the active shape
    fireEvent.click(screen.getByTestId('ribbon-shape-change-edit-text'));
    expect(useSlideStore.getState().pendingTextEditId).toBe(shape.id);
  });
});

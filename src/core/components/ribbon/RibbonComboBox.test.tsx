import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RibbonComboBox } from './RibbonComboBox';
import type { RibbonSelectItem } from './types';

/**
 * The ribbon dropped the native `<select>` so options can be painted in their own font / style.
 * That means the keyboard and pointer contract is ours to keep: these cases lock it down.
 */

function item(overrides: Partial<RibbonSelectItem> = {}): RibbonSelectItem {
  return {
    kind: 'select',
    id: 'font-family',
    label: '字体',
    value: 'arial',
    options: [
      {
        value: 'arial',
        label: 'Arial',
        preview: { fontFamily: 'Arial', hint: 'AaBb 字' },
      },
      { value: 'georgia', label: 'Georgia', preview: { fontFamily: 'Georgia', hint: 'AaBb 字' } },
      { value: 'noto', label: 'Noto Sans' },
    ],
    onChange: vi.fn(),
    ...overrides,
  };
}

describe('RibbonComboBox', () => {
  it('shows the active option label in the trigger, styled with its preview', () => {
    render(<RibbonComboBox item={item()} accent="blue" testId="ribbon-font-font-family" />);
    const trigger = screen.getByRole('combobox', { name: '字体' });
    expect(trigger.textContent).toContain('Arial');
    // The preview is what makes the box Office-like instead of a plain label
    expect((trigger.firstElementChild as HTMLElement).style.fontFamily).toBe('Arial');
  });

  it('previews every option in its own font and marks the current one', () => {
    render(<RibbonComboBox item={item()} accent="blue" testId="ribbon-font-font-family" />);
    fireEvent.click(screen.getByRole('combobox', { name: '字体' }));

    const listbox = screen.getByRole('listbox', { name: '字体' });
    expect(listbox).toBeTruthy();
    const georgia = screen.getByRole('option', { name: /Georgia/ });
    expect((georgia.firstElementChild as HTMLElement).style.fontFamily).toBe('Georgia');
    expect(screen.getByRole('option', { name: /Arial/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(georgia.getAttribute('aria-selected')).toBe('false');
  });

  it('commits the clicked option, closes and reports the value', () => {
    const onChange = vi.fn();
    render(
      <RibbonComboBox item={item({ onChange })} accent="blue" testId="ribbon-font-font-family" />,
    );
    fireEvent.click(screen.getByRole('combobox', { name: '字体' }));
    fireEvent.click(screen.getByRole('option', { name: /Noto Sans/ }));

    expect(onChange).toHaveBeenCalledWith('noto');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('walks the list with the arrow keys and picks with Enter', () => {
    const onChange = vi.fn();
    render(
      <RibbonComboBox item={item({ onChange })} accent="blue" testId="ribbon-font-font-family" />,
    );
    const trigger = screen.getByRole('combobox', { name: '字体' });

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.keyDown(trigger, { key: 'Enter' });

    expect(onChange).toHaveBeenCalledWith('georgia');
  });

  it('closes on Escape without changing the value', () => {
    const onChange = vi.fn();
    render(
      <RibbonComboBox item={item({ onChange })} accent="blue" testId="ribbon-font-font-family" />,
    );
    const trigger = screen.getByRole('combobox', { name: '字体' });
    fireEvent.click(trigger);
    fireEvent.keyDown(trigger, { key: 'Escape' });

    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('closes when the pointer goes down outside', () => {
    render(<RibbonComboBox item={item()} accent="blue" testId="ribbon-font-font-family" />);
    fireEvent.click(screen.getByRole('combobox', { name: '字体' }));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('lets an editable box take a typed value and maps it back to the stored form', () => {
    const onChange = vi.fn();
    render(
      <RibbonComboBox
        item={item({
          label: '字号',
          value: '15px',
          options: [
            { value: '14px', label: '14' },
            { value: '15px', label: '15' },
          ],
          editable: true,
          toDraft: (value) => value.replace(/px$/, ''),
          fromDraft: (draft) => `${draft}px`,
          onChange,
        })}
        accent="blue"
        testId="ribbon-font-font-size"
      />,
    );
    const input = screen.getByRole('combobox', { name: '字号' });
    // The stored '15px' is shown as '15' — the unit belongs to the document, not the input
    expect((input as HTMLInputElement).value).toBe('15');

    fireEvent.change(input, { target: { value: '18' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('18px');
  });

  it('does not open or call back when disabled', () => {
    const onChange = vi.fn();
    render(
      <RibbonComboBox
        item={item({ onChange, disabled: true })}
        accent="blue"
        testId="ribbon-font-font-family"
      />,
    );
    const trigger = screen.getByRole('combobox', { name: '字体' });
    expect((trigger as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(trigger);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('renders option visuals in the trigger and list rows without changing the accessible name', () => {
    render(
      <RibbonComboBox
        item={item({
          options: [
            {
              value: 'arial',
              label: 'Arial',
              visual: <span data-testid="vis-arial" />,
            },
            {
              value: 'georgia',
              label: 'Georgia',
              visual: <span data-testid="vis-georgia" />,
            },
          ],
        })}
        accent="blue"
        testId="ribbon-font-font-family"
      />,
    );
    expect(screen.getByTestId('vis-arial')).toBeTruthy();
    expect(screen.queryByTestId('vis-georgia')).toBeNull();

    fireEvent.click(screen.getByRole('combobox', { name: '字体' }));
    expect(screen.getByTestId('vis-georgia')).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Georgia' })).toBeTruthy();
  });

  it('shows only the visual in a visual-only trigger while keeping option labels in the list', () => {
    render(
      <RibbonComboBox
        item={item({
          trigger: 'visual',
          options: [
            {
              value: 'arial',
              label: 'Arial',
              visual: <span data-testid="vis-arial" />,
            },
            { value: 'georgia', label: 'Georgia' },
          ],
        })}
        accent="blue"
        testId="ribbon-font-font-family"
      />,
    );
    const trigger = screen.getByRole('combobox', { name: '字体' });
    expect(screen.getByTestId('vis-arial')).toBeTruthy();
    expect(trigger.textContent).not.toContain('Arial');
    // The tooltip carries the current value so the icon stays self-explanatory
    expect(trigger.getAttribute('title')).toBe('字体: Arial');

    fireEvent.click(trigger);
    expect(screen.getByRole('option', { name: 'Arial' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Georgia' })).toBeTruthy();
  });

  it('falls back to the label in a visual-only trigger when the value has no visual', () => {
    render(
      <RibbonComboBox
        item={item({
          trigger: 'visual',
          value: 'noto',
          options: [
            { value: 'arial', label: 'Arial', visual: <span data-testid="vis-arial" /> },
            { value: 'noto', label: 'Noto Sans' },
          ],
        })}
        accent="blue"
        testId="ribbon-font-font-family"
      />,
    );
    const trigger = screen.getByRole('combobox', { name: '字体' });
    expect(screen.queryByTestId('vis-arial')).toBeNull();
    expect(trigger.textContent).toContain('Noto Sans');
    expect(trigger.getAttribute('title')).toBe('字体');
  });

  it('hides the option visual in a label-only trigger while keeping it in the list', () => {
    render(
      <RibbonComboBox
        item={item({
          trigger: 'label',
          options: [
            {
              value: 'arial',
              label: 'Arial',
              visual: <span data-testid="vis-arial" />,
            },
          ],
        })}
        accent="blue"
        testId="ribbon-font-font-family"
      />,
    );
    const trigger = screen.getByRole('combobox', { name: '字体' });
    expect(screen.queryByTestId('vis-arial')).toBeNull();
    expect(trigger.textContent).toContain('Arial');

    fireEvent.click(trigger);
    expect(screen.getByTestId('vis-arial')).toBeTruthy();
  });

  it('falls back to the leading visual when the value matches no option', () => {
    render(
      <RibbonComboBox
        item={item({
          value: '',
          display: '关系预设',
          leading: <span data-testid="leading-visual" />,
          options: [{ value: 'association', label: '关联' }],
        })}
        accent="blue"
        testId="ribbon-font-font-family"
      />,
    );
    const trigger = screen.getByRole('combobox', { name: '字体' });
    expect(screen.getByTestId('leading-visual')).toBeTruthy();
    expect(trigger.textContent).toContain('关系预设');
  });

  it('paints section headings without letting them be selected', () => {
    const onChange = vi.fn();
    render(
      <RibbonComboBox
        item={item({
          onChange,
          options: [
            { value: 'common', label: '常用', heading: true },
            { value: 'arial', label: 'Arial' },
          ],
        })}
        accent="blue"
        testId="ribbon-font-font-family"
      />,
    );
    fireEvent.click(screen.getByRole('combobox', { name: '字体' }));
    expect(screen.getByText('常用')).toBeTruthy();
    expect(screen.getAllByRole('option')).toHaveLength(1);
  });

  it('keeps an editable box with no presets type-only: no list, no chevron, Enter commits', () => {
    const onChange = vi.fn();
    render(
      <RibbonComboBox
        item={item({
          label: '形状文字',
          value: '',
          options: [],
          editable: true,
          display: '形状文字',
          onChange,
        })}
        accent="blue"
        testId="ribbon-shape-text-shape-text"
      />,
    );
    const input = screen.getByRole('combobox', { name: '形状文字' });
    expect(screen.queryByRole('button', { name: '形状文字' })).toBeNull();

    fireEvent.click(input);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.queryByRole('listbox')).toBeNull();

    fireEvent.change(input, { target: { value: '销售汇总' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('销售汇总');
  });
});

import { describe, expect, it, vi } from 'vitest';
import { bodyToRichRuns, openTextEditor, richRunsToBody } from './textEditor';
import { setSelectionOffsets } from '../../../core/richText/dom';
import { toggleInlineRichTextFlag } from '../../../core/richText/inlineSession';
import type { TextBody } from '../model/types';

function makeBody(): TextBody {
  return {
    paragraphs: [
      {
        align: 'center',
        spaceAfter: 12,
        runs: [
          { text: 'AB', style: { bold: true, color: '#ff0000', size: 20 } },
          { text: 'CD', style: { italic: true, color: '#00aa00' } },
        ],
      },
      {
        align: 'right',
        bullet: true,
        runs: [{ text: '第二行', style: { underline: true, size: 16 } }],
      },
    ],
    anchor: 'middle',
    fontScale: 0.8,
    margins: { left: 12, top: 6, right: 12, bottom: 6 },
  };
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));

function mountEditor(body: TextBody) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const commits: TextBody[] = [];
  const onClose = vi.fn();
  const handle = openTextEditor(
    { id: 'el1', x: 10, y: 20, width: 240, height: 100, body },
    {
      host,
      transform: { scale: 1, x: 0, y: 0 },
      labels: {
        bold: 'bold',
        italic: 'italic',
        underline: 'underline',
        strike: 'strike',
        fontSize: 'size',
        color: 'color',
      },
      onCommit: (_id, next) => commits.push(next),
      onClose,
    },
  );
  const area = host.querySelector('[aria-label="edit text"]') as HTMLDivElement;
  const toolbar = host.querySelector('[role="toolbar"]') as HTMLDivElement;
  return { host, handle, commits, onClose, area, toolbar };
}

describe('slide rich text body conversion', () => {
  it('round-trips runs, newlines and paragraph properties', () => {
    const body = makeBody();
    const runs = bodyToRichRuns(body);
    const restored = richRunsToBody(runs, body);
    expect(restored.paragraphs).toHaveLength(2);
    expect(restored.paragraphs[0]).toMatchObject({ align: 'center', spaceAfter: 12 });
    expect(restored.paragraphs[1]).toMatchObject({ align: 'right', bullet: true });
    expect(restored.paragraphs[0]!.runs[0]).toMatchObject({
      text: 'AB',
      style: expect.objectContaining({ bold: true, color: '#ff0000', size: 20 }),
    });
    expect(restored.paragraphs[0]!.runs[1]).toMatchObject({
      text: 'CD',
      style: expect.objectContaining({ italic: true, color: '#00aa00' }),
    });
    expect(restored.paragraphs[1]!.runs[0]).toMatchObject({
      text: '第二行',
      style: expect.objectContaining({ underline: true, size: 16 }),
    });
    expect(restored.fontScale).toBe(0.8);
    expect(restored.margins).toEqual(body.margins);
    expect(restored.anchor).toBe('middle');
  });
});

describe('slide inline rich text editor', () => {
  it('renders styled runs and formats only the selected range via the toolbar', async () => {
    const body = makeBody();
    const { host, area, toolbar, commits, onClose } = mountEditor(body);
    await nextFrame();

    expect(area.getAttribute('contenteditable')).toBe('true');
    expect(area.textContent).toBe('ABCD\n第二行');
    const spans = Array.from(area.querySelectorAll('span'));
    expect(spans.length).toBeGreaterThanOrEqual(2);
    expect(spans[0]!.style.color).not.toBe('');
    expect(spans[0]!.style.fontWeight).toBe('700');

    // Select only "AB" then click B (turn bold off for that range only)
    setSelectionOffsets(area, 0, 2);
    const boldButton = toolbar.querySelectorAll('button')[0] as HTMLButtonElement;
    boldButton.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    boldButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const sizeSelect = toolbar.querySelector('select') as HTMLSelectElement;
    sizeSelect.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    sizeSelect.value = '32';
    sizeSelect.dispatchEvent(new Event('change', { bubbles: true }));

    const colorInput = toolbar.querySelector('input[type="color"]') as HTMLInputElement;
    colorInput.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    colorInput.value = '#0000ff';
    colorInput.dispatchEvent(new Event('change', { bubbles: true }));

    // "CD" keeps its own style
    const afterSpans = Array.from(area.querySelectorAll('span'));
    const cdSpan = afterSpans.find((span) => span.textContent?.includes('CD'));
    expect(cdSpan?.style.fontStyle).toBe('italic');

    area.dispatchEvent(new FocusEvent('blur'));
    expect(commits).toHaveLength(1);
    expect(onClose).toHaveBeenCalled();
    expect(host.querySelector('[role="toolbar"]')).toBeNull();

    const committed = commits[0]!;
    expect(committed.paragraphs).toHaveLength(2);
    expect(committed.paragraphs[0]).toMatchObject({ align: 'center', spaceAfter: 12 });
    expect(committed.paragraphs[1]).toMatchObject({ align: 'right', bullet: true });
    expect(committed.fontScale).toBe(0.8);
    expect(committed.margins).toEqual(body.margins);

    const [ab, cd] = committed.paragraphs[0]!.runs;
    expect(ab!.text).toBe('AB');
    expect(ab!.style?.bold).toBeFalsy();
    expect(ab!.style?.size).toBe(32);
    expect(ab!.style?.color).toBe('#0000ff');
    expect(cd!.text).toBe('CD');
    expect(cd!.style).toMatchObject({ italic: true, color: '#00aa00' });
    expect(cd!.style?.bold).toBeFalsy();
    expect(cd!.style?.size).toBeUndefined();
  });

  it('ribbon toggle formats only the selected range and keeps editing open on a ribbon focus move', async () => {
    const body = makeBody();
    const { host, area, toolbar, commits, onClose } = mountEditor(body);
    await nextFrame();

    // "AB" is bold in the fixture; select only that range and turn bold off via the ribbon path
    setSelectionOffsets(area, 0, 2);
    const ribbon = document.createElement('div');
    ribbon.setAttribute('data-ribbon-root', 'true');
    const ribbonControl = document.createElement('button');
    ribbon.appendChild(ribbonControl);
    document.body.appendChild(ribbon);

    area.dispatchEvent(new FocusEvent('blur', { relatedTarget: ribbonControl }));
    expect(host.contains(area)).toBe(true);
    expect(host.querySelector('[role="toolbar"]')).toBe(toolbar);

    expect(toggleInlineRichTextFlag('bold')).toBe(true);
    expect(area.isConnected).toBe(true);
    const abSpan = Array.from(area.querySelectorAll('span')).find(
      (span) => span.textContent === 'AB',
    );
    const cdSpan = Array.from(area.querySelectorAll('span')).find(
      (span) => span.textContent === 'CD',
    );
    expect(abSpan?.style.fontWeight).toBe('400');
    expect(cdSpan?.style.fontWeight).not.toBe('700');
    expect(cdSpan?.style.fontStyle).toBe('italic');

    area.dispatchEvent(new FocusEvent('blur'));
    expect(commits).toHaveLength(1);
    expect(onClose).toHaveBeenCalled();
    const committed = commits[0]!;
    expect(committed.paragraphs[0]!.runs[0]).toMatchObject({ text: 'AB' });
    expect(committed.paragraphs[0]!.runs[0]!.style?.bold).toBeFalsy();
    expect(committed.paragraphs[0]!.runs[1]).toMatchObject({
      text: 'CD',
      style: expect.objectContaining({ italic: true, color: '#00aa00' }),
    });
    expect(committed.paragraphs[0]!.runs[1]!.style?.bold).toBeFalsy();
    document.body.removeChild(ribbon);
  });

  it('syncs toolbar states and applies collapsed-caret formatting to new text only', async () => {
    const body = makeBody();
    const { area, toolbar, commits } = mountEditor(body);
    await nextFrame();

    const buttons = Array.from(toolbar.querySelectorAll('button')) as HTMLButtonElement[];
    const [bold, , underline] = buttons;
    expect(bold!.getAttribute('aria-pressed')).toBe('false');
    expect(underline!.getAttribute('aria-pressed')).toBe('false');

    setSelectionOffsets(area, 0, 2);
    underline!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    underline!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(underline!.getAttribute('aria-pressed')).toBe('true');
    expect(bold!.getAttribute('aria-pressed')).toBe('true');
    const abSpan = Array.from(area.querySelectorAll('span')).find((s) => s.textContent === 'AB');
    expect(abSpan?.style.textDecoration).toContain('underline');

    // Collapsed caret between "AB" and "CD": bold becomes a pending typing style, not a
    // whole-text change, and follows the caret character's existing flags
    setSelectionOffsets(area, 2, 2);
    bold!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    bold!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(bold!.getAttribute('aria-pressed')).toBe('true');
    expect(underline!.getAttribute('aria-pressed')).toBe('false');

    area.dispatchEvent(
      new InputEvent('beforeinput', {
        inputType: 'insertText',
        data: '新',
        bubbles: true,
        cancelable: true,
      }),
    );
    const spansAfter = Array.from(area.querySelectorAll('span'));
    const inserted = spansAfter.find((s) => s.textContent === '新');
    expect(inserted?.style.fontWeight).toBe('700');
    expect(spansAfter.find((s) => s.textContent === 'CD')?.style.fontWeight).toBe('400');
    expect(spansAfter.find((s) => s.textContent === '第二行')?.style.fontWeight).toBe('400');

    area.dispatchEvent(new FocusEvent('blur'));
    expect(commits).toHaveLength(1);
    const firstParagraph = commits[0]!.paragraphs[0]!;
    expect(firstParagraph.runs.map((run) => run.text).join('')).toBe('AB新CD');
    const newRun = firstParagraph.runs.find((run) => run.text === '新');
    expect(newRun?.style?.bold).toBe(true);
    expect(firstParagraph.runs.find((run) => run.text === 'CD')?.style?.bold).toBeFalsy();
  });

  it('Esc cancels editing without committing', async () => {
    const body = makeBody();
    const { area, commits, onClose } = mountEditor(body);
    await nextFrame();
    area.dispatchEvent(new Event('input', { bubbles: true }));
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(commits).toHaveLength(0);
    expect(onClose).toHaveBeenCalled();
  });
});

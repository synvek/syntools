import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type RefObject,
} from 'react';
import {
  applyStyleToDomRange,
  getSelectionOffsets,
  parseRunsFromElement,
  queryDomSelectionFlags,
  styleOfRunAt,
  type SelectionOffsets,
} from '@/core/richText/dom';
import { getInlineRichTextSession } from '@/core/richText/inlineSession';
import { useInlineRichTextSessionVersion } from '@/core/richText/useInlineSession';
import { RICH_TEXT_FLAGS, type RichTextFlag, type RichTextStyle } from '@/core/richText/runs';

/**
 * Shared floating inline toolbar for rich-text shape editing (word processor / spreadsheet).
 *
 * Buttons keep the contentEditable selection by preventing the mouse-down default; selects and
 * colour inputs capture the selection offsets before they take focus and re-apply to that saved
 * range. Active states follow the current DOM selection.
 */

const DEFAULT_SIZES = [10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48] as const;

export interface RichTextToolbarLabels {
  bold: string;
  italic: string;
  underline: string;
  strike: string;
  fontSize: string;
  color: string;
}

export interface RichTextToolbarProps {
  rootRef: RefObject<HTMLElement | null>;
  base: RichTextStyle;
  labels: RichTextToolbarLabels;
  sizes?: readonly number[];
  /** Visual zoom of the edited surface; style values stay in model px */
  scale?: number;
  className?: string;
  style?: CSSProperties;
}

const GLYPHS: Record<RichTextFlag, string> = {
  bold: 'B',
  italic: 'I',
  underline: 'U',
  strike: 'S',
};

const FLAG_STYLES: Record<RichTextFlag, CSSProperties> = {
  bold: { fontWeight: 700 },
  italic: { fontStyle: 'italic' },
  underline: { textDecoration: 'underline' },
  strike: { textDecoration: 'line-through' },
};

export function RichTextToolbar({
  rootRef,
  base,
  labels,
  sizes = DEFAULT_SIZES,
  scale = 1,
  className,
  style,
}: RichTextToolbarProps) {
  const [flags, setFlags] = useState<Record<RichTextFlag, boolean>>({
    bold: false,
    italic: false,
    underline: false,
    strike: false,
  });
  const [size, setSize] = useState<number>(base.size ?? 14);
  const [color, setColor] = useState<string>(base.color ?? '#000000');
  const savedOffsets = useRef<SelectionOffsets | null>(null);
  const sessionVersion = useInlineRichTextSessionVersion();

  const refresh = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const session = getInlineRichTextSession();
    const liveSession = session && session.root === root ? session : null;
    const selection = window.getSelection();
    const active = liveSession
      ? true
      : selection && selection.rangeCount > 0 && root.contains(selection.anchorNode)
        ? true
        : document.activeElement === root;
    if (!active) return;
    setFlags(liveSession ? liveSession.queryFlags() : queryDomSelectionFlags(root, base));
    const offsets = getSelectionOffsets(root);
    const runs = parseRunsFromElement(root, base);
    const offset = offsets?.end ? Math.max(0, offsets.end - 1) : 0;
    const runStyle = liveSession ? liveSession.queryStyle() : styleOfRunAt(runs, offset);
    setSize(runStyle.size ?? base.size ?? 14);
    setColor(runStyle.color ?? base.color ?? '#000000');
  }, [base, rootRef]);

  useEffect(() => {
    refresh();
    const onSelectionChange = () => refresh();
    document.addEventListener('selectionchange', onSelectionChange);
    return () => document.removeEventListener('selectionchange', onSelectionChange);
  }, [refresh]);

  useEffect(() => {
    refresh();
  }, [refresh, sessionVersion]);

  const capture = (event: MouseEvent<HTMLDivElement>) => {
    const root = rootRef.current;
    if (!root) return;
    if ((event.target as HTMLElement).closest('[data-rich-text-toolbar="true"]')) {
      savedOffsets.current = getSelectionOffsets(root);
      const session = getInlineRichTextSession();
      if (session && session.root === root) session.captureSelection();
      refresh();
    }
  };

  const apply = (patch: RichTextStyle, useSaved = false) => {
    const root = rootRef.current;
    if (!root) return;
    const session = getInlineRichTextSession();
    if (session && session.root === root) {
      session.applyStyle(patch);
      root.focus();
      refresh();
      return;
    }
    const offsets = useSaved
      ? (savedOffsets.current ?? getSelectionOffsets(root))
      : (getSelectionOffsets(root) ?? savedOffsets.current);
    if (!offsets) return;
    applyStyleToDomRange(root, base, offsets, patch, scale);
    root.focus();
    refresh();
  };

  const applyFlag = (flag: RichTextFlag) => {
    const root = rootRef.current;
    if (!root) return;
    const session = getInlineRichTextSession();
    if (session && session.root === root) {
      session.toggleFlag(flag);
      refresh();
      return;
    }
    apply({ [flag]: !flags[flag] }, true);
  };

  return (
    <div
      data-rich-text-toolbar="true"
      role="toolbar"
      aria-label="rich text"
      onMouseDown={capture}
      className={
        className ??
        'inline-flex items-center gap-0.5 rounded-md border border-gray-300 bg-white px-1 py-0.5 text-xs shadow-md dark:border-gray-600 dark:bg-[#252525]'
      }
      style={style}
    >
      {RICH_TEXT_FLAGS.map((flag) => (
        <button
          key={flag}
          type="button"
          title={labels[flag]}
          aria-label={labels[flag]}
          aria-pressed={flags[flag]}
          style={FLAG_STYLES[flag]}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => applyFlag(flag)}
          className={`flex h-6 w-6 items-center justify-center rounded border text-[11px] ${
            flags[flag]
              ? 'border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-200'
              : 'border-transparent text-gray-700 hover:bg-black/5 dark:text-gray-200 dark:hover:bg-white/10'
          }`}
        >
          {GLYPHS[flag]}
        </button>
      ))}
      <select
        aria-label={labels.fontSize}
        title={labels.fontSize}
        value={String(size)}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next)) apply({ size: next }, true);
        }}
        className="h-6 rounded border border-gray-300 bg-white px-0.5 text-[11px] dark:border-gray-600 dark:bg-[#252525]"
      >
        {!sizes.includes(size) ? <option value={String(size)}>{size}</option> : null}
        {sizes.map((value) => (
          <option key={value} value={String(value)}>
            {value}
          </option>
        ))}
      </select>
      <input
        type="color"
        aria-label={labels.color}
        title={labels.color}
        value={color}
        onChange={(event) => {
          const next = event.target.value;
          setColor(next);
          apply({ color: next }, true);
        }}
        className="h-6 w-6 cursor-pointer rounded border border-gray-300 bg-transparent p-0 dark:border-gray-600"
      />
    </div>
  );
}

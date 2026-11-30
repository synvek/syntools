import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { containerElements, useSlideStore } from '../store';
import { Section } from './controls';
import { elementLabel } from './elementLabel';

/**
 * Selection pane (M1-4).
 *
 * A slide's elements are one flat array, so this stays light: no drag-to-reorder, no group tree.
 * What it does provide is what the everyday "which of these ten rectangles is the one I need" case
 * requires — multi-select, renaming, and bulk show / lock.
 *
 * Read through `containerElements` because master view lists master/layout elements instead.
 */

const ROW_BUTTON =
  'h-5 w-5 shrink-0 rounded text-[11px] text-gray-500 transition-colors hover:bg-gray-200 dark:text-gray-400 dark:hover:bg-gray-700';
const HEADER_BUTTON =
  'rounded border border-gray-200 px-1.5 py-0.5 text-[10px] text-gray-600 transition-colors hover:bg-gray-100 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800';

export function LayerPanel() {
  const { t } = useTranslation();
  const doc = useSlideStore((s) => s.doc);
  const slideIndex = useSlideStore((s) => s.slideIndex);
  const viewMode = useSlideStore((s) => s.viewMode);
  const masterKind = useSlideStore((s) => s.masterKind);
  const masterIndex = useSlideStore((s) => s.masterIndex);
  const selection = useSlideStore((s) => s.selection);
  const select = useSlideStore((s) => s.select);
  const patchElement = useSlideStore((s) => s.patchElement);
  const patchAllElements = useSlideStore((s) => s.patchAllElements);
  const bringForward = useSlideStore((s) => s.bringForward);
  const sendBackward = useSlideStore((s) => s.sendBackward);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  // Escape must not commit: the blur that follows would otherwise write the abandoned text
  const cancelledRef = useRef(false);

  const elements = containerElements({
    doc,
    viewMode,
    slideIndex,
    masterKind,
    masterIndex,
  });

  if (elements.length === 0) {
    return (
      <Section title={t('tools.slide.panelLayers')}>
        <p className="text-[11px] text-gray-400 dark:text-gray-500">{t('tools.slide.noLayers')}</p>
      </Section>
    );
  }

  const allLocked = elements.every((element) => Boolean(element.locked));

  /** ⌘/Ctrl/Shift click toggles membership, plain click replaces the selection */
  const handleRowSelect = (id: string, additive: boolean) => {
    if (!additive) {
      select([id]);
      return;
    }
    select(selection.includes(id) ? selection.filter((item) => item !== id) : [...selection, id]);
  };

  const commitRename = (id: string) => {
    if (cancelledRef.current) {
      cancelledRef.current = false;
      return;
    }
    const name = draftName.trim();
    // An empty name clears the custom label so the type name comes back
    patchElement(id, name ? { name } : { name: undefined });
    setRenamingId(null);
    setDraftName('');
  };

  return (
    <Section title={t('tools.slide.panelLayers')}>
      <div className="mb-1.5 flex flex-wrap items-center gap-1">
        <button
          type="button"
          className={HEADER_BUTTON}
          onClick={() => patchAllElements({ visible: true })}
        >
          {t('tools.slide.showAll')}
        </button>
        <button
          type="button"
          className={HEADER_BUTTON}
          onClick={() => patchAllElements({ locked: !allLocked })}
        >
          {allLocked ? t('tools.slide.unlockAll') : t('tools.slide.lockAll')}
        </button>
      </div>
      <ul className="flex flex-col gap-1">
        {/* Top layer first: matches the canvas's visual stacking */}
        {[...elements].reverse().map((element) => {
          const active = selection.includes(element.id);
          const hidden = element.visible === false;
          const label = elementLabel(element, t);
          const renaming = renamingId === element.id;
          return (
            <li
              key={element.id}
              className={`flex items-center gap-1 rounded-md border px-1.5 py-1 ${
                active
                  ? 'border-blue-500 bg-blue-50 dark:bg-blue-950'
                  : 'border-gray-200 dark:border-gray-700'
              }`}
            >
              {renaming ? (
                <input
                  autoFocus
                  value={draftName}
                  aria-label={`${t('tools.slide.rename')}: ${label}`}
                  onChange={(event) => setDraftName(event.target.value)}
                  onBlur={() => commitRename(element.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      commitRename(element.id);
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      cancelledRef.current = true;
                      setRenamingId(null);
                      event.currentTarget.blur();
                    }
                  }}
                  className="min-w-0 flex-1 rounded border border-blue-400 bg-white px-1 text-[11px] text-gray-800 outline-none dark:bg-gray-900 dark:text-gray-100"
                />
              ) : (
                <button
                  type="button"
                  onClick={(event) =>
                    handleRowSelect(element.id, event.metaKey || event.ctrlKey || event.shiftKey)
                  }
                  onDoubleClick={() => {
                    setRenamingId(element.id);
                    setDraftName(element.name ?? '');
                    cancelledRef.current = false;
                  }}
                  title={t('tools.slide.rename')}
                  aria-label={`${t('tools.slide.panelLayers')}: ${label}`}
                  aria-pressed={active}
                  className={`min-w-0 flex-1 truncate text-left text-[11px] ${
                    hidden
                      ? 'text-gray-400 line-through dark:text-gray-500'
                      : 'text-gray-700 dark:text-gray-200'
                  }`}
                >
                  {label}
                </button>
              )}
              <button
                type="button"
                aria-label={`${label} ${hidden ? t('tools.slide.show') : t('tools.slide.hide')}`}
                aria-pressed={hidden}
                onClick={() => patchElement(element.id, { visible: hidden })}
                className={ROW_BUTTON}
              >
                {hidden ? '🚫' : '👁'}
              </button>
              <button
                type="button"
                aria-label={`${label} ${element.locked ? t('tools.slide.unlock') : t('tools.slide.lock')}`}
                aria-pressed={Boolean(element.locked)}
                onClick={() => patchElement(element.id, { locked: !element.locked })}
                className={ROW_BUTTON}
              >
                {element.locked ? '🔒' : '🔓'}
              </button>
              <button
                type="button"
                aria-label={`${label} ${t('tools.slide.bringForward')}`}
                onClick={() => {
                  select([element.id]);
                  bringForward();
                }}
                className={ROW_BUTTON}
              >
                ↑
              </button>
              <button
                type="button"
                aria-label={`${label} ${t('tools.slide.sendBackward')}`}
                onClick={() => {
                  select([element.id]);
                  sendBackward();
                }}
                className={ROW_BUTTON}
              >
                ↓
              </button>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { formatModelBytes } from '../model-config';

export interface PreflightItem {
  id: string;
  name: string;
  missingBytes: number;
  totalBytes: number;
}

interface ModelPreflightDialogProps {
  items: PreflightItem[];
  totalMissing: number;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ModelPreflightDialog({
  items,
  totalMissing,
  onConfirm,
  onCancel,
}: ModelPreflightDialogProps) {
  const { t } = useTranslation();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="photo-restore-preflight-title"
        className="flex w-full max-w-md flex-col gap-3 rounded-xl border border-gray-200 bg-white p-4 shadow-xl dark:border-gray-700 dark:bg-gray-900"
      >
        <h3
          id="photo-restore-preflight-title"
          className="text-base font-semibold text-gray-800 dark:text-gray-100"
        >
          {t('tools.photo-restore.preflight.title')}
        </h3>
        <p className="text-sm leading-5 text-gray-600 dark:text-gray-300">
          {t('tools.photo-restore.preflight.description')}
        </p>
        <ul className="flex max-h-60 flex-col gap-1 overflow-auto rounded-md border border-gray-200 bg-gray-50 p-2 text-sm dark:border-gray-800 dark:bg-gray-950">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex items-center justify-between gap-2 text-gray-700 dark:text-gray-200"
            >
              <span className="min-w-0 truncate">{item.name}</span>
              <span className="shrink-0 text-xs text-gray-500 dark:text-gray-400">
                {formatModelBytes(item.missingBytes)}
              </span>
            </li>
          ))}
        </ul>
        <p className="text-sm font-medium text-gray-700 dark:text-gray-200">
          {t('tools.photo-restore.preflight.total', {
            size: formatModelBytes(totalMissing),
          })}
        </p>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          {t('tools.photo-restore.preflight.cacheNote')}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-100 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800"
          >
            {t('tools.photo-restore.preflight.cancel')}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
          >
            {t('tools.photo-restore.preflight.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}

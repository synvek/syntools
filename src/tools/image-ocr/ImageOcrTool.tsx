import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileDropZone } from '@/core/components/FileDropZone';
import { IOTextArea } from '@/core/components/IOTextArea';
import { CopyButton } from '@/core/components/CopyButton';
import { ClearButton, DownloadButton } from '@/core/components/ActionButtons';
import { ProgressBar } from '@/core/components/ProgressBar';
import { OcrClient } from './client';
import {
  classifyOcrFailure,
  completeItem,
  countBatch,
  createBatchItem,
  editItemText,
  failItem,
  isFatalBatchError,
  mergeBatchTexts,
  nextPendingItem,
  OCR_MAX_IMAGES,
  OCR_MAX_IMAGE_BYTES,
  resetBatchItems,
  setItemStatus,
  splitImageFiles,
  successTexts,
  summarizeBatch,
  type OcrBatchItem,
  type OcrErrorCode,
} from './core';
import { OCR_MODEL_SPECS, OCR_MODEL_TIERS, type OcrModelTier } from './model-config';
import type { OcrProgress } from './protocol';

interface RejectedEntry {
  name: string;
  error: OcrErrorCode;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function textFilename(name: string): string {
  return `${name.replace(/\.[^./\\]+$/, '') || 'ocr'}.txt`;
}

/** Each thumbnail owns and revokes its own object URL, so StrictMode remounts are safe. */
function ImageThumb({ file }: { file: File | undefined }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return;
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);

  if (!url) return <div className="h-12 w-12 shrink-0 rounded bg-gray-100 dark:bg-gray-800" />;
  return (
    <img
      src={url}
      alt=""
      className="h-12 w-12 shrink-0 rounded border border-gray-200 bg-white object-contain dark:border-gray-700 dark:bg-gray-100"
    />
  );
}

export default function ImageOcrTool() {
  const { t } = useTranslation();
  const [items, setItems] = useState<OcrBatchItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tier, setTier] = useState<OcrModelTier>('tiny');
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<OcrProgress | null>(null);
  const [runError, setRunError] = useState<OcrErrorCode | null>(null);
  const [rejected, setRejected] = useState<RejectedEntry[]>([]);
  const [mainThreadFallback, setMainThreadFallback] = useState(() => typeof Worker === 'undefined');

  const filesRef = useRef(new Map<string, File>());
  const sequenceRef = useRef(0);
  const runTokenRef = useRef(0);
  const clientRef = useRef<OcrClient | null>(null);
  const clientTierRef = useRef<OcrModelTier | null>(null);

  const disposeClient = () => {
    runTokenRef.current += 1;
    clientRef.current?.dispose();
    clientRef.current = null;
    clientTierRef.current = null;
  };

  useEffect(
    () => () => {
      runTokenRef.current += 1;
      clientRef.current?.dispose();
      clientRef.current = null;
    },
    [],
  );

  const addFiles = useCallback(
    (files: File[]) => {
      if (running || files.length === 0) return;
      const split = splitImageFiles(files, items.length);
      if (!split.ok) return;
      const created = split.value.accepted.map((file) => {
        const id = `ocr-${++sequenceRef.current}`;
        filesRef.current.set(id, file);
        return createBatchItem(id, file);
      });
      if (created.length > 0) {
        setItems((previous) => [...previous, ...created]);
        setSelectedId((previous) => previous ?? created[0].id);
      }
      setRejected(split.value.rejected.map(({ file, error }) => ({ name: file.name, error })));
      setRunError(null);
    },
    [items.length, running],
  );

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (running) return;
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length === 0) return;
      addFiles(files);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [addFiles, running]);

  const removeItem = (id: string) => {
    if (running) return;
    filesRef.current.delete(id);
    const next = items.filter((item) => item.id !== id);
    setItems(next);
    if (selectedId === id) setSelectedId(next[0]?.id ?? null);
  };

  const clearAll = () => {
    if (running) return;
    disposeClient();
    filesRef.current.clear();
    setItems([]);
    setSelectedId(null);
    setRejected([]);
    setRunError(null);
    setProgress(null);
  };

  const changeTier = (next: OcrModelTier) => {
    if (running || next === tier) return;
    disposeClient();
    setMainThreadFallback(typeof Worker === 'undefined');
    setTier(next);
    setProgress(null);
  };

  const stopRun = () => {
    disposeClient();
    setRunning(false);
    setProgress(null);
    setItems((previous) =>
      previous.map((item) =>
        item.status === 'processing' ? { ...item, status: 'pending' as const } : item,
      ),
    );
  };

  const runBatch = async () => {
    if (running || items.length === 0) return;
    const token = ++runTokenRef.current;
    const needsReset = countBatch(items).pending === 0;
    let local = needsReset ? resetBatchItems(items) : items;
    const firstPending = nextPendingItem(local);
    setItems(local);
    setSelectedId((previous) => {
      const selected = local.find((item) => item.id === previous);
      if (selected?.status === 'pending') return previous;
      return firstPending?.id ?? previous;
    });
    setRunning(true);
    setRunError(null);
    setProgress({ stage: 'preparing' });

    let client = clientRef.current;
    if (!client || clientTierRef.current !== tier) {
      clientRef.current?.dispose();
      client = new OcrClient(tier);
      clientRef.current = client;
      clientTierRef.current = tier;
    }
    setMainThreadFallback(client.usesMainThread);

    while (runTokenRef.current === token) {
      const item = nextPendingItem(local);
      if (!item) break;
      local = setItemStatus(local, item.id, 'processing');
      setItems(local);

      const file = filesRef.current.get(item.id);
      if (!file) {
        local = failItem(local, item.id, 'IMAGE_DECODE_FAILED');
        setItems(local);
        continue;
      }

      let bytes: ArrayBuffer;
      try {
        bytes = await file.arrayBuffer();
      } catch {
        if (runTokenRef.current !== token) return;
        local = failItem(local, item.id, 'IMAGE_DECODE_FAILED');
        setItems(local);
        continue;
      }
      if (runTokenRef.current !== token) return;

      try {
        setProgress({ stage: 'preparing' });
        const result = await client.recognize(bytes, file.type, (nextProgress) => {
          if (runTokenRef.current === token) setProgress(nextProgress);
        });
        if (runTokenRef.current !== token) return;
        local = completeItem(local, item.id, result.text, result.info);
        setItems(local);
      } catch (error) {
        if (runTokenRef.current !== token) return;
        const code = classifyOcrFailure(error);
        if (code === 'CANCELLED') return;
        setMainThreadFallback(client.usesMainThread);
        if (isFatalBatchError(code)) {
          // An engine/model failure is not an image failure: keep the image pending so the
          // next run retries it together with the rest of the queue.
          local = setItemStatus(local, item.id, 'pending');
          setItems(local);
          setRunError(code);
          break;
        }
        local = failItem(local, item.id, code);
        setItems(local);
      }
    }

    if (runTokenRef.current === token) {
      setRunning(false);
      setProgress(null);
    }
  };

  const selected = useMemo(
    () => (selectedId ? (items.find((item) => item.id === selectedId) ?? null) : null),
    [items, selectedId],
  );
  const counts = countBatch(items);
  const summary = summarizeBatch(items);
  const activeIndex = items.findIndex((item) => item.status === 'processing');
  const allText = successTexts(items);
  const mergedText = mergeBatchTexts(items);
  const allFinished =
    items.length > 0 && counts.pending === 0 && counts.processing === 0 && !running;

  const progressLabel = progress
    ? progress.stage === 'downloading'
      ? t('tools.image-ocr.progress.downloading', {
          percent: progress.total ? Math.round(((progress.loaded ?? 0) / progress.total) * 100) : 0,
        })
      : progress.stage === 'initializing'
        ? t('tools.image-ocr.progress.initializing')
        : progress.stage === 'preparing'
          ? t('tools.image-ocr.progress.preparing')
          : t('tools.image-ocr.progress.recognizing')
    : '';

  return (
    <div className="flex flex-col gap-5">
      <p className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs leading-5 text-gray-600 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-400">
        {t('tools.image-ocr.privacy')}
      </p>

      {!running && (
        <FileDropZone
          multiple
          onFiles={addFiles}
          accept="image/png,image/jpeg,image/webp,image/bmp,image/avif"
          maxBytes={OCR_MAX_IMAGE_BYTES}
          hint={t('tools.image-ocr.dropHint')}
          formats={t('tools.image-ocr.formats')}
        />
      )}

      {rejected.length > 0 && (
        <div
          role="alert"
          className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200"
        >
          <p className="font-medium">{t('tools.image-ocr.rejectedTitle')}</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {rejected.map((entry, index) => (
              <li key={`${entry.name}-${index}`}>
                {entry.name}: {t(`tools.image-ocr.errors.${entry.error}`)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {items.length > 0 && (
        <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
          <section className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-gray-700 dark:text-gray-200">
                {t('tools.image-ocr.imagesTitle', {
                  count: items.length,
                  max: OCR_MAX_IMAGES,
                })}
              </h3>
              {!running && <ClearButton onClick={clearAll} label={t('tools.image-ocr.clearAll')} />}
            </div>

            <ul className="flex max-h-[40vh] flex-col gap-2 overflow-auto pr-1 lg:max-h-[52vh]">
              {items.map((item) => {
                const isSelected = item.id === selectedId;
                return (
                  <li
                    key={item.id}
                    className={`flex items-center gap-1 rounded-lg border ${
                      isSelected
                        ? 'border-blue-500 bg-blue-50 dark:border-blue-500 dark:bg-blue-950/40'
                        : 'border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-950'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedId(item.id)}
                      aria-pressed={isSelected}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-lg p-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                    >
                      <ImageThumb file={filesRef.current.get(item.id)} />
                      <span className="min-w-0 flex-1">
                        <span
                          className="block truncate text-sm text-gray-800 dark:text-gray-100"
                          title={item.name}
                        >
                          {item.name}
                        </span>
                        <span className="mt-0.5 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                          <span>{formatSize(item.size)}</span>
                          <span
                            className={
                              item.status === 'success'
                                ? 'text-green-600 dark:text-green-400'
                                : item.status === 'error'
                                  ? 'text-red-600 dark:text-red-400'
                                  : item.status === 'processing'
                                    ? 'text-blue-600 dark:text-blue-400'
                                    : ''
                            }
                          >
                            {t(`tools.image-ocr.status.${item.status}`)}
                          </span>
                        </span>
                      </span>
                    </button>
                    {!running && (
                      <button
                        type="button"
                        onClick={() => removeItem(item.id)}
                        aria-label={t('common.remove')}
                        title={t('common.remove')}
                        className="mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded text-lg leading-none text-gray-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950 dark:hover:text-red-400"
                      >
                        ×
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>

            <fieldset className="flex flex-col gap-2" disabled={running}>
              <legend className="mb-1 text-sm font-medium text-gray-700 dark:text-gray-200">
                {t('tools.image-ocr.modelLabel')}
              </legend>
              <div className="flex flex-col gap-2">
                {OCR_MODEL_TIERS.map((modelTier) => {
                  const spec = OCR_MODEL_SPECS[modelTier];
                  return (
                    <label
                      key={modelTier}
                      className={`flex items-start gap-2 rounded-lg border p-2 text-sm ${
                        tier === modelTier
                          ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/40'
                          : 'border-gray-200 dark:border-gray-800'
                      } ${running ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
                    >
                      <input
                        type="radio"
                        name="ocr-model"
                        className="mt-0.5"
                        checked={tier === modelTier}
                        disabled={running}
                        onChange={() => changeTier(modelTier)}
                      />
                      <span className="min-w-0">
                        <span className="block font-medium text-gray-800 dark:text-gray-100">
                          {t(`tools.image-ocr.models.${modelTier}.name`)} ·{' '}
                          {formatMegabytes(spec.totalBytes)}
                        </span>
                        <span className="block text-xs leading-5 text-gray-500 dark:text-gray-400">
                          {t(`tools.image-ocr.models.${modelTier}.description`)}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void runBatch()}
                disabled={running || items.length === 0}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {counts.pending > 0
                  ? t('tools.image-ocr.startPending', { count: counts.pending })
                  : t('tools.image-ocr.rerunAll')}
              </button>
              {running && (
                <button
                  type="button"
                  onClick={stopRun}
                  className="rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-100 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800"
                >
                  {t('tools.image-ocr.stop')}
                </button>
              )}
            </div>

            {running && progress && (
              <ProgressBar
                value={
                  progress.stage === 'downloading' && progress.total
                    ? (progress.loaded ?? 0) / progress.total
                    : undefined
                }
                indeterminate={progress.stage !== 'downloading'}
                label={progressLabel}
              />
            )}
            {running && activeIndex >= 0 && (
              <p className="text-xs text-gray-500 dark:text-gray-400" aria-live="polite">
                {t('tools.image-ocr.position', {
                  current: activeIndex + 1,
                  total: items.length,
                })}
              </p>
            )}

            {runError && (
              <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                {t(`tools.image-ocr.errors.${runError}`)}
              </p>
            )}
            {mainThreadFallback && running && (
              <p className="text-xs text-amber-600 dark:text-amber-400">
                {t('tools.image-ocr.mainThreadFallback')}
              </p>
            )}
            {allFinished && !runError && (
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {t('tools.image-ocr.summary', {
                  succeeded: summary.succeeded,
                  failed: summary.failed,
                  empty: summary.empty,
                })}
              </p>
            )}
          </section>

          <section className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-gray-700 dark:text-gray-200">
                {t('tools.image-ocr.resultTitle')}
              </h3>
              {allText.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <CopyButton
                    text={allText}
                    label={t('tools.image-ocr.copyAll')}
                    disabled={allText.length === 0}
                  />
                  <DownloadButton
                    content={mergedText}
                    filename="ocr-results.txt"
                    label={t('tools.image-ocr.downloadMerged')}
                  />
                </div>
              )}
            </div>

            {!selected && (
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {t('tools.image-ocr.selectHint')}
              </p>
            )}
            {selected?.status === 'pending' && (
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {t('tools.image-ocr.selectedPending')}
              </p>
            )}
            {selected?.status === 'processing' && (
              <p className="text-sm text-gray-500 dark:text-gray-400" aria-live="polite">
                {t('tools.image-ocr.selectedProcessing')}
              </p>
            )}
            {selected?.status === 'error' && selected.error && (
              <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                {t(`tools.image-ocr.errors.${selected.error}`)}
              </p>
            )}
            {selected?.status === 'success' && (
              <>
                <IOTextArea
                  label={selected.name}
                  value={selected.text ?? ''}
                  onChange={(text) =>
                    setItems((previous) => editItemText(previous, selected.id, text))
                  }
                  placeholder={t('tools.image-ocr.noText')}
                  rows={14}
                  actions={
                    <>
                      <CopyButton text={selected.text ?? ''} />
                      <DownloadButton
                        content={selected.text ?? ''}
                        filename={textFilename(selected.name)}
                        label={t('tools.image-ocr.downloadTxt')}
                      />
                    </>
                  }
                />
                {selected.info?.downscaled && (
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {t('tools.image-ocr.downscaled', {
                      width: selected.info.width,
                      height: selected.info.height,
                      originalWidth: selected.info.originalWidth,
                      originalHeight: selected.info.originalHeight,
                    })}
                  </p>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

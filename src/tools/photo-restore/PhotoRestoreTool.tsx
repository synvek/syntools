import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { FileDropZone } from '@/core/components/FileDropZone';
import { Icon } from '@/core/components/Icon';
import { ProgressBar } from '@/core/components/ProgressBar';
import { clearModelCache, getCachedModelBytes, MODEL_CHUNK_BYTES } from '@/core/ml/model-assets';
import { ORT_RUNTIME_CACHE_NAME, ORT_RUNTIME_WASM_ASSET } from '@/core/ml/ort-runtime';
import { PhotoRestoreClient, type PhotoJobResult } from './client';
import {
  autoColorCorrect,
  chooseInpaintModel,
  classifyEngineFailure,
  cloneImage,
  computeOutputSize,
  isNearGrayscale,
  isSupportedPhotoMime,
  maskBounds,
  PHOTO_MAX_FILE_BYTES,
  PhotoError,
  readImageDimensions,
  validateSourceDimensions,
  type PhotoErrorCode,
  type RgbaImage,
} from './core';
import {
  formatModelBytes,
  PHOTO_CACHE_NAME,
  PHOTO_MODEL_IDS,
  PHOTO_MODEL_SPECS,
  type PhotoModelId,
} from './model-config';
import type { FaceBox, PhotoJobPayload, PhotoProgress } from './protocol';
import { decodePhotoFile, faceThumbnail, imageToCanvas } from './ui/canvas';
import { createMaskCanvas, drawMaskStroke, readMaskFromCanvas, type MaskStroke } from './ui/mask';
import { ModelPreflightDialog, type PreflightItem } from './ui/ModelPreflightDialog';
import { PhotoStage, STAGE_MAX_ZOOM, STAGE_MIN_ZOOM } from './ui/PhotoStage';

const MAX_CHECKPOINTS = 4;

interface PhotoDoc {
  name: string;
  original: RgbaImage;
  originalWidth: number;
  originalHeight: number;
  downscaled: boolean;
}

interface Checkpoint {
  id: number;
  labelKey: string;
  image: RgbaImage;
}

interface FaceCandidate {
  box: FaceBox;
  selected: boolean;
  thumb: string;
}

interface PreflightState {
  items: PreflightItem[];
  total: number;
  onConfirm: () => void;
}

type InpaintModelChoice = 'auto' | 'migan' | 'lama';

function errorCode(error: unknown): PhotoErrorCode {
  if (error instanceof PhotoError) return error.code;
  return classifyEngineFailure(error);
}

function clampZoom(value: number): number {
  return Math.min(STAGE_MAX_ZOOM, Math.max(STAGE_MIN_ZOOM, value));
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const actionClass =
  'rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50';
const secondaryClass =
  'inline-flex items-center gap-1 rounded-md border border-gray-300 px-2 py-1 text-xs text-gray-600 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800';
const iconButtonClass =
  'inline-flex h-7 w-7 items-center justify-center rounded-md border border-gray-300 text-gray-600 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800';

function Panel({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2 rounded-lg border border-gray-200 bg-white p-3 dark:border-gray-800 dark:bg-gray-950">
      <div>
        <h3 className="text-sm font-medium text-gray-800 dark:text-gray-100">{title}</h3>
        {description && (
          <p className="mt-0.5 text-xs leading-5 text-gray-500 dark:text-gray-400">{description}</p>
        )}
      </div>
      {children}
    </section>
  );
}

function Slider({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-xs text-gray-600 dark:text-gray-300">
      <span className="flex items-center justify-between gap-2">
        <span>{label}</span>
        <span className="tabular-nums">{value}%</span>
      </span>
      <input
        type="range"
        min={0}
        max={100}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
        className="w-full"
      />
    </label>
  );
}

export default function PhotoRestoreTool() {
  const { t } = useTranslation();
  const [doc, setDoc] = useState<PhotoDoc | null>(null);
  const [working, setWorking] = useState<RgbaImage | null>(null);
  const [history, setHistory] = useState<Checkpoint[]>([]);
  const [cursor, setCursor] = useState(0);

  const [mode, setMode] = useState<'view' | 'mask'>('view');
  const [brushSize, setBrushSize] = useState(28);
  const [maskCanvas, setMaskCanvas] = useState<HTMLCanvasElement | null>(null);
  const [maskVersion, setMaskVersion] = useState(0);
  const [maskEmpty, setMaskEmpty] = useState(true);
  const strokesRef = useRef<MaskStroke[]>([]);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [scale, setScale] = useState(1);
  const [compare, setCompare] = useState(false);
  const [split, setSplit] = useState(0.5);

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<PhotoProgress | null>(null);
  const [error, setError] = useState<PhotoErrorCode | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [preflight, setPreflight] = useState<PreflightState | null>(null);

  const [inpaintModel, setInpaintModel] = useState<InpaintModelChoice>('auto');
  const [colorStrength, setColorStrength] = useState(80);
  const [colorizeStrength, setColorizeStrength] = useState(85);
  const [forceColorize, setForceColorize] = useState(false);
  const [deblurStrength, setDeblurStrength] = useState(80);
  const [faceStrength, setFaceStrength] = useState(65);
  const [faceBoxes, setFaceBoxes] = useState<FaceCandidate[] | null>(null);

  const [cacheStatus, setCacheStatus] = useState<Partial<Record<PhotoModelId, number>> | null>(
    null,
  );
  const [runtimeCached, setRuntimeCached] = useState<number | null>(null);
  const [cacheRefresh, setCacheRefresh] = useState(0);

  const clientRef = useRef<PhotoRestoreClient | null>(null);
  const runTokenRef = useRef(0);
  const checkpointSeqRef = useRef(0);

  const limitedDevice = useMemo(() => {
    if (typeof navigator === 'undefined') return false;
    const cores = navigator.hardwareConcurrency ?? 8;
    const coarse =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;
    const narrow = typeof window !== 'undefined' && window.innerWidth < 720;
    return cores <= 2 || (coarse && narrow);
  }, []);

  const nearGrayscale = useMemo(() => (working ? isNearGrayscale(working) : false), [working]);

  const upscalePlans = useMemo(() => {
    if (!working) return [];
    return ([2, 4] as const).map((upscaleScale) => {
      try {
        const size = computeOutputSize(working.width, working.height, upscaleScale);
        return { scale: upscaleScale, size, tooLarge: false };
      } catch {
        return { scale: upscaleScale, size: null, tooLarge: true };
      }
    });
  }, [working]);

  useEffect(
    () => () => {
      runTokenRef.current += 1;
      clientRef.current?.dispose();
      clientRef.current = null;
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const next: Partial<Record<PhotoModelId, number>> = {};
      for (const id of PHOTO_MODEL_IDS) {
        next[id] = await getCachedModelBytes(
          PHOTO_MODEL_SPECS[id].asset,
          PHOTO_CACHE_NAME,
          MODEL_CHUNK_BYTES,
        );
      }
      const runtime = await getCachedModelBytes(
        ORT_RUNTIME_WASM_ASSET,
        ORT_RUNTIME_CACHE_NAME,
        MODEL_CHUNK_BYTES,
      );
      if (cancelled) return;
      setCacheStatus(next);
      setRuntimeCached(runtime);
    })().catch(() => {
      if (!cancelled) {
        setCacheStatus({});
        setRuntimeCached(0);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [cacheRefresh]);

  const ensureClient = (): PhotoRestoreClient => {
    if (!clientRef.current) clientRef.current = new PhotoRestoreClient();
    return clientRef.current;
  };

  const bumpMask = useCallback(() => setMaskVersion((value) => value + 1), []);

  const resetMaskCanvas = useCallback((width: number, height: number) => {
    strokesRef.current = [];
    setMaskCanvas(createMaskCanvas(width, height));
    setMaskEmpty(true);
    setMaskVersion((value) => value + 1);
  }, []);

  const clearMask = useCallback(() => {
    strokesRef.current = [];
    setMaskEmpty(true);
    setMaskVersion((value) => value + 1);
    setMaskCanvas((canvas) => {
      if (canvas) canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
      return canvas;
    });
  }, []);

  const redrawMaskFromStrokes = useCallback((canvas: HTMLCanvasElement) => {
    const context = canvas.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    for (const stroke of strokesRef.current) drawMaskStroke(context, stroke);
    setMaskEmpty(strokesRef.current.length === 0);
    setMaskVersion((value) => value + 1);
  }, []);

  const undoMaskStroke = () => {
    if (running || strokesRef.current.length === 0) return;
    strokesRef.current = strokesRef.current.slice(0, -1);
    if (maskCanvas) redrawMaskFromStrokes(maskCanvas);
  };

  const handleStrokeComplete = useCallback((stroke: MaskStroke) => {
    strokesRef.current = [...strokesRef.current, stroke];
    setMaskEmpty(false);
    setMaskVersion((value) => value + 1);
  }, []);

  const commitResult = (image: RgbaImage, labelKey: string) => {
    const nextHistory = history.slice(0, cursor);
    nextHistory.push({ id: ++checkpointSeqRef.current, labelKey, image });
    while (nextHistory.length > MAX_CHECKPOINTS) nextHistory.shift();
    setHistory(nextHistory);
    setCursor(nextHistory.length);
    setWorking(image);
    clearMask();
    setFaceBoxes(null);
    setError(null);
    setNotice(null);
    setMode('view');
    setCompare(false);
  };

  const jumpTo = (target: number) => {
    if (!doc || running) return;
    const clamped = Math.max(0, Math.min(history.length, target));
    const image = clamped === 0 ? doc.original : history[clamped - 1].image;
    setCursor(clamped);
    setWorking(image);
    setFaceBoxes(null);
    setError(null);
    setNotice(null);
    setMode('view');
    setCompare(false);
    resetMaskCanvas(image.width, image.height);
  };

  const resetMaskWithDims = (image: RgbaImage) => {
    resetMaskCanvas(image.width, image.height);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const resetAll = () => {
    if (running) return;
    setDoc(null);
    setWorking(null);
    setHistory([]);
    setCursor(0);
    strokesRef.current = [];
    setMaskCanvas(null);
    setMaskEmpty(true);
    setMaskVersion((value) => value + 1);
    setMode('view');
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setCompare(false);
    setSplit(0.5);
    setFaceBoxes(null);
    setError(null);
    setNotice(null);
    setPreflight(null);
    setProgress(null);
    setInpaintModel('auto');
    setColorStrength(80);
    setColorizeStrength(85);
    setForceColorize(false);
    setDeblurStrength(80);
    setFaceStrength(65);
  };

  const loadFile = async (file: File) => {
    if (running) return;
    setError(null);
    setNotice(null);
    if (!isSupportedPhotoMime(file.type)) {
      setError('INVALID_FILE');
      return;
    }
    if (file.size > PHOTO_MAX_FILE_BYTES) {
      setError('FILE_TOO_LARGE');
      return;
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      setError('DECODE_FAILED');
      return;
    }
    const header = readImageDimensions(bytes);
    if (header) {
      try {
        validateSourceDimensions(header.width, header.height);
      } catch (caught) {
        setError(errorCode(caught));
        return;
      }
    }
    let decoded: Awaited<ReturnType<typeof decodePhotoFile>>;
    try {
      decoded = await decodePhotoFile(file);
    } catch (caught) {
      setError(errorCode(caught));
      return;
    }
    const { image, sourceWidth, sourceHeight, downscaled } = decoded;
    setDoc({
      name: file.name,
      original: cloneImage(image),
      originalWidth: sourceWidth,
      originalHeight: sourceHeight,
      downscaled,
    });
    setWorking(image);
    setHistory([]);
    setCursor(0);
    strokesRef.current = [];
    setMaskCanvas(createMaskCanvas(image.width, image.height));
    setMaskEmpty(true);
    setMaskVersion((value) => value + 1);
    setMode('view');
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setCompare(false);
    setSplit(0.5);
    setFaceBoxes(null);
    setError(null);
    setInpaintModel('auto');
    setColorStrength(80);
    setColorizeStrength(85);
    setForceColorize(false);
    setDeblurStrength(80);
    setFaceStrength(65);
    setNotice(
      downscaled
        ? t('tools.photo-restore.downscaled', {
            width: image.width,
            height: image.height,
            originalWidth: sourceWidth,
            originalHeight: sourceHeight,
          })
        : null,
    );
  };

  const runWorkerJob = async (
    job: PhotoJobPayload,
    onSuccess: (result: PhotoJobResult) => void,
  ): Promise<void> => {
    if (running) return;
    const token = ++runTokenRef.current;
    setRunning(true);
    setError(null);
    setNotice(null);
    setProgress(null);
    try {
      const client = ensureClient();
      const result = await client.runJob(job, (next) => {
        if (runTokenRef.current === token) setProgress(next);
      });
      if (runTokenRef.current !== token) return;
      onSuccess(result);
    } catch (caught) {
      if (runTokenRef.current !== token) return;
      const code = errorCode(caught);
      if (code === 'CANCELLED') setNotice(t('tools.photo-restore.cancelled'));
      else setError(code);
    } finally {
      if (runTokenRef.current === token) {
        setRunning(false);
        setProgress(null);
      }
      setCacheRefresh((value) => value + 1);
    }
  };

  const withModelPreflight = async (
    ids: PhotoModelId[],
    run: () => Promise<void> | void,
  ): Promise<void> => {
    const items: PreflightItem[] = [];
    let total = 0;
    try {
      const runtimeCachedBytes = await getCachedModelBytes(
        ORT_RUNTIME_WASM_ASSET,
        ORT_RUNTIME_CACHE_NAME,
        MODEL_CHUNK_BYTES,
      );
      if (runtimeCachedBytes < ORT_RUNTIME_WASM_ASSET.bytes) {
        const missing = ORT_RUNTIME_WASM_ASSET.bytes - runtimeCachedBytes;
        items.push({
          id: 'runtime',
          name: t('tools.photo-restore.preflight.runtimeName'),
          missingBytes: missing,
          totalBytes: ORT_RUNTIME_WASM_ASSET.bytes,
        });
        total += missing;
      }
      for (const id of ids) {
        const asset = PHOTO_MODEL_SPECS[id].asset;
        const cached = await getCachedModelBytes(asset, PHOTO_CACHE_NAME, MODEL_CHUNK_BYTES);
        if (cached < asset.bytes) {
          const missing = asset.bytes - cached;
          items.push({
            id,
            name: t(`tools.photo-restore.models.${id}.name`),
            missingBytes: missing,
            totalBytes: asset.bytes,
          });
          total += missing;
        }
      }
    } catch {
      items.length = 0;
      total = 0;
    }
    if (items.length === 0) {
      await run();
      return;
    }
    setPreflight({
      items,
      total,
      onConfirm: () => {
        setPreflight(null);
        void run();
      },
    });
  };

  const cancelJob = () => {
    if (!running) return;
    runTokenRef.current += 1;
    clientRef.current?.cancel();
    setRunning(false);
    setProgress(null);
    setNotice(t('tools.photo-restore.cancelled'));
  };

  const runInpaint = () => {
    if (!working || !maskCanvas || running) return;
    setError(null);
    setNotice(null);
    const mask = readMaskFromCanvas(maskCanvas);
    if (!mask) {
      setError('NO_MASK');
      return;
    }
    const bounds = maskBounds(mask, maskCanvas.width, maskCanvas.height);
    if (!bounds) {
      setError('NO_MASK');
      return;
    }
    const model: 'migan' | 'lama' =
      inpaintModel === 'auto'
        ? chooseInpaintModel(bounds, working.width, working.height)
        : inpaintModel;
    void withModelPreflight([model], () =>
      runWorkerJob(
        {
          op: 'inpaint',
          image: working,
          mask,
          maskWidth: maskCanvas.width,
          maskHeight: maskCanvas.height,
          model,
        },
        (result) => commitResult(result.image, 'history.inpaint'),
      ),
    );
  };

  const runAutoColor = () => {
    if (!working || running) return;
    setError(null);
    setNotice(null);
    const { image, changed } = autoColorCorrect(working, colorStrength / 100);
    if (!changed) {
      setNotice(t('tools.photo-restore.color.noChange'));
      return;
    }
    commitResult(image, 'history.colorCorrect');
  };

  const runColorize = () => {
    if (!working || running) return;
    if (colorizeStrength === 0) return;
    if (!nearGrayscale && !forceColorize) return;
    setError(null);
    setNotice(null);
    void withModelPreflight(['ddcolor-tiny'], () =>
      runWorkerJob({ op: 'colorize', image: working, strength: colorizeStrength / 100 }, (result) =>
        commitResult(result.image, 'history.colorize'),
      ),
    );
  };

  const runDeblur = () => {
    if (!working || running) return;
    if (deblurStrength === 0) return;
    setError(null);
    setNotice(null);
    void withModelPreflight(['nafnet-deblur'], () =>
      runWorkerJob({ op: 'deblur', image: working, strength: deblurStrength / 100 }, (result) =>
        commitResult(result.image, 'history.deblur'),
      ),
    );
  };

  const runUpscale = (upscaleScale: 2 | 4) => {
    if (!working || running) return;
    let output: { width: number; height: number };
    try {
      output = computeOutputSize(working.width, working.height, upscaleScale);
    } catch (caught) {
      setError(errorCode(caught));
      return;
    }
    if (output.width <= 0) return;
    const model: PhotoModelId =
      upscaleScale === 2 ? 'swin2sr-lightweight-x2' : 'swin2sr-realworld-x4';
    const labelKey = upscaleScale === 2 ? 'history.upscale2' : 'history.upscale4';
    setError(null);
    setNotice(null);
    void withModelPreflight([model], () =>
      runWorkerJob({ op: 'upscale', image: working, model }, (result) => {
        commitResult(result.image, labelKey);
        resetMaskWithDims(result.image);
      }),
    );
  };

  const runDetectFaces = () => {
    if (!working || running) return;
    setError(null);
    setNotice(null);
    void withModelPreflight(['yunet'], () =>
      runWorkerJob(
        { op: 'face', image: working, strength: faceStrength / 100, detectOnly: true },
        (result) => {
          const boxes = result.info.boxes ?? [];
          setFaceBoxes(
            boxes.map((box) => ({
              box,
              selected: true,
              thumb: faceThumbnail(working, box),
            })),
          );
          if (boxes.length === 0) setNotice(t('tools.photo-restore.face.notDetected'));
        },
      ),
    );
  };

  const runFaceEnhance = () => {
    if (!working || !faceBoxes || running) return;
    const selected = faceBoxes
      .map((candidate, index) => (candidate.selected ? index : -1))
      .filter((index) => index >= 0);
    if (selected.length === 0) return;
    setError(null);
    setNotice(null);
    void withModelPreflight(['yunet', 'gfpgan'], () =>
      runWorkerJob(
        { op: 'face', image: working, strength: faceStrength / 100, selectedFaces: selected },
        (result) => {
          const restored = result.info.faces ?? 0;
          if (restored > 0) {
            commitResult(result.image, 'history.face');
            setNotice(t('tools.photo-restore.face.restored', { count: restored }));
          } else {
            setNotice(t('tools.photo-restore.face.noneRestored'));
          }
        },
      ),
    );
  };

  const exportImage = async (type: 'image/png' | 'image/jpeg') => {
    if (!working || running) return;
    setError(null);
    try {
      const canvas = imageToCanvas(working);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, type, type === 'image/jpeg' ? 0.92 : undefined),
      );
      if (!blob) {
        setError('ENCODE_FAILED');
        return;
      }
      const extension = type === 'image/jpeg' ? 'jpg' : 'png';
      const base = (doc?.name ?? 'photo').replace(/\.[^./\\]+$/, '') || 'photo';
      triggerDownload(blob, `${base}-restored.${extension}`);
    } catch {
      setError('ENCODE_FAILED');
    }
  };

  const clearCache = async () => {
    if (running) return;
    clientRef.current?.dispose();
    clientRef.current = null;
    await clearModelCache(PHOTO_CACHE_NAME);
    await clearModelCache(ORT_RUNTIME_CACHE_NAME);
    setCacheStatus({});
    setRuntimeCached(0);
    setCacheRefresh((value) => value + 1);
    setNotice(t('tools.photo-restore.cache.cleared'));
  };

  const formatProgress = (value: PhotoProgress): string => {
    const modelName = value.modelId ? t(`tools.photo-restore.models.${value.modelId}.name`) : '';
    switch (value.stage) {
      case 'downloading':
        return t('tools.photo-restore.progress.downloading', {
          model: modelName,
          percent: value.total ? Math.round(((value.loaded ?? 0) / value.total) * 100) : 0,
        });
      case 'initializing':
        return t('tools.photo-restore.progress.initializing', { model: modelName });
      case 'processing':
        return value.current && value.totalItems
          ? t('tools.photo-restore.progress.processing', {
              current: value.current,
              total: value.totalItems,
            })
          : t('tools.photo-restore.progress.processingSingle');
      case 'finalizing':
        return t('tools.photo-restore.progress.finalizing');
    }
  };

  const toggleFace = (index: number) => {
    setFaceBoxes((previous) =>
      previous
        ? previous.map((candidate, current) =>
            current === index ? { ...candidate, selected: !candidate.selected } : candidate,
          )
        : previous,
    );
  };

  const toggleAllFaces = () => {
    setFaceBoxes((previous) => {
      if (!previous) return previous;
      const allSelected = previous.every((candidate) => candidate.selected);
      return previous.map((candidate) => ({ ...candidate, selected: !allSelected }));
    });
  };

  const selectedFaceCount = faceBoxes?.filter((candidate) => candidate.selected).length ?? 0;
  const allFacesSelected = faceBoxes?.every((candidate) => candidate.selected) ?? false;
  const historyActiveClass =
    'border-blue-500 bg-blue-50 font-medium text-blue-700 disabled:opacity-100 dark:border-blue-500 dark:bg-blue-950/40 dark:text-blue-200';
  const historyIdleClass =
    'border-gray-200 text-gray-600 hover:bg-gray-100 dark:border-gray-800 dark:text-gray-300 dark:hover:bg-gray-800';

  const zoomToActualSize = () => {
    setZoom(clampZoom(zoom / Math.max(0.0001, scale)));
  };

  const progressValue =
    progress?.stage === 'downloading' && progress.total
      ? (progress.loaded ?? 0) / progress.total
      : undefined;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2 rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs leading-5 text-gray-600 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-400">
        <p>{t('tools.photo-restore.privacy')}</p>
        <p>{t('tools.photo-restore.aiNotice')}</p>
        <p>{t('tools.photo-restore.limits')}</p>
      </div>

      {limitedDevice && (
        <p className="text-xs text-amber-600 dark:text-amber-400">
          {t('tools.photo-restore.limitedDevice')}
        </p>
      )}

      {!doc || !working ? (
        <div className="flex flex-col gap-3">
          <FileDropZone
            onFile={(file) => void loadFile(file)}
            accept="image/png,image/jpeg,image/webp"
            maxBytes={PHOTO_MAX_FILE_BYTES}
            hint={t('tools.photo-restore.dropHint')}
            formats={t('tools.photo-restore.formats')}
          />
          {error && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {t(`tools.photo-restore.errors.${error}`)}
            </p>
          )}
        </div>
      ) : (
        <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
          <section className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p
                  className="truncate text-sm font-medium text-gray-800 dark:text-gray-100"
                  title={doc.name}
                >
                  {doc.name}
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {t('tools.photo-restore.dims', {
                    width: working.width,
                    height: working.height,
                  })}
                </p>
              </div>
              <button
                type="button"
                onClick={resetAll}
                disabled={running}
                className={secondaryClass}
              >
                {t('tools.photo-restore.changePhoto')}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex overflow-hidden rounded-md border border-gray-300 dark:border-gray-700">
                <button
                  type="button"
                  onClick={() => setMode('view')}
                  aria-pressed={mode === 'view'}
                  disabled={running}
                  className={`px-2 py-1 text-xs ${
                    mode === 'view'
                      ? 'bg-blue-600 text-white'
                      : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800'
                  } disabled:cursor-not-allowed disabled:opacity-50`}
                >
                  {t('tools.photo-restore.toolbar.modeView')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('mask');
                    setCompare(false);
                  }}
                  aria-pressed={mode === 'mask'}
                  disabled={running}
                  className={`px-2 py-1 text-xs ${
                    mode === 'mask'
                      ? 'bg-blue-600 text-white'
                      : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800'
                  } disabled:cursor-not-allowed disabled:opacity-50`}
                >
                  {t('tools.photo-restore.toolbar.modeMask')}
                </button>
              </div>

              {mode === 'mask' && (
                <>
                  <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
                    <span>{t('tools.photo-restore.toolbar.brushSize')}</span>
                    <input
                      type="range"
                      min={6}
                      max={96}
                      value={brushSize}
                      disabled={running}
                      onChange={(event) => setBrushSize(Number(event.target.value))}
                      className="w-24"
                    />
                    <span className="w-8 tabular-nums">{brushSize}px</span>
                  </label>
                  <button
                    type="button"
                    onClick={undoMaskStroke}
                    disabled={running || maskEmpty}
                    className={secondaryClass}
                  >
                    <Icon name="undo" className="h-3.5 w-3.5" />
                    {t('tools.photo-restore.toolbar.undoStroke')}
                  </button>
                  <button
                    type="button"
                    onClick={clearMask}
                    disabled={running || maskEmpty}
                    className={secondaryClass}
                  >
                    {t('tools.photo-restore.toolbar.clearMask')}
                  </button>
                </>
              )}

              <div className="ml-auto flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => setZoom(clampZoom(zoom / 1.25))}
                  aria-label={t('tools.photo-restore.toolbar.zoomOut')}
                  title={t('tools.photo-restore.toolbar.zoomOut')}
                  className={iconButtonClass}
                >
                  −
                </button>
                <span className="min-w-[3.5rem] text-center text-xs tabular-nums text-gray-500 dark:text-gray-400">
                  {Math.round(scale * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom(clampZoom(zoom * 1.25))}
                  aria-label={t('tools.photo-restore.toolbar.zoomIn')}
                  title={t('tools.photo-restore.toolbar.zoomIn')}
                  className={iconButtonClass}
                >
                  +
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setZoom(1);
                    setPan({ x: 0, y: 0 });
                  }}
                  className={secondaryClass}
                >
                  {t('tools.photo-restore.toolbar.zoomFit')}
                </button>
                <button type="button" onClick={zoomToActualSize} className={secondaryClass}>
                  {t('tools.photo-restore.toolbar.zoom100')}
                </button>
                <button
                  type="button"
                  onClick={() => setCompare((value) => !value)}
                  aria-pressed={compare}
                  disabled={running || mode === 'mask'}
                  className={secondaryClass}
                >
                  {t('tools.photo-restore.toolbar.compare')}
                </button>
                <button
                  type="button"
                  onClick={() => jumpTo(cursor - 1)}
                  disabled={running || cursor === 0}
                  aria-label={t('tools.photo-restore.toolbar.undo')}
                  title={t('tools.photo-restore.toolbar.undo')}
                  className={iconButtonClass}
                >
                  <Icon name="undo" className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => jumpTo(cursor + 1)}
                  disabled={running || cursor >= history.length}
                  aria-label={t('tools.photo-restore.toolbar.redo')}
                  title={t('tools.photo-restore.toolbar.redo')}
                  className={iconButtonClass}
                >
                  <Icon name="redo" className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {mode === 'mask' && (
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {t('tools.photo-restore.toolbar.maskHint')}
              </p>
            )}
            {compare && mode === 'view' && (
              <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
                <span>{t('tools.photo-restore.toolbar.split')}</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(split * 100)}
                  onChange={(event) => setSplit(Number(event.target.value) / 100)}
                  className="w-40"
                />
              </label>
            )}

            <PhotoStage
              image={working}
              original={doc.original}
              mode={mode}
              brushSize={brushSize}
              maskCanvas={maskCanvas}
              maskVersion={maskVersion}
              zoom={zoom}
              pan={pan}
              compare={compare}
              split={split}
              disabled={running}
              originalLabel={t('tools.photo-restore.compare.original')}
              resultLabel={t('tools.photo-restore.compare.result')}
              canvasLabel={t('tools.photo-restore.toolbar.canvasLabel')}
              onZoomChange={setZoom}
              onPanChange={setPan}
              onScaleChange={setScale}
              onMaskDirty={bumpMask}
              onStrokeComplete={handleStrokeComplete}
            />

            {notice && (
              <p
                role="status"
                className="rounded-md border border-blue-200 bg-blue-50 p-2 text-xs text-blue-700 dark:border-blue-900 dark:bg-blue-950/50 dark:text-blue-200"
              >
                {notice}
              </p>
            )}
            {error && (
              <p
                role="alert"
                className="rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200"
              >
                {t(`tools.photo-restore.errors.${error}`)}
              </p>
            )}
            {running && (
              <div className="flex flex-col gap-2 rounded-md border border-gray-200 bg-gray-50 p-2 dark:border-gray-800 dark:bg-gray-900">
                <ProgressBar
                  value={progressValue}
                  indeterminate={progressValue === undefined}
                  label={
                    progress ? formatProgress(progress) : t('tools.photo-restore.progress.starting')
                  }
                />
                <div className="flex justify-end">
                  <button type="button" onClick={cancelJob} className={secondaryClass}>
                    {t('tools.photo-restore.cancel')}
                  </button>
                </div>
              </div>
            )}
          </section>

          <aside className="flex min-w-0 flex-col gap-3">
            <Panel
              title={t('tools.photo-restore.inpaint.title')}
              description={t('tools.photo-restore.inpaint.description')}
            >
              <label className="flex flex-col gap-1 text-xs text-gray-600 dark:text-gray-300">
                <span>{t('tools.photo-restore.inpaint.modelLabel')}</span>
                <select
                  value={inpaintModel}
                  disabled={running}
                  onChange={(event) => setInpaintModel(event.target.value as InpaintModelChoice)}
                  className="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs text-gray-700 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200"
                >
                  <option value="auto">{t('tools.photo-restore.inpaint.modelAuto')}</option>
                  <option value="migan">{t('tools.photo-restore.inpaint.modelMigan')}</option>
                  <option value="lama">{t('tools.photo-restore.inpaint.modelLama')}</option>
                </select>
              </label>
              {maskEmpty && (
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {t('tools.photo-restore.inpaint.maskRequired')}
                </p>
              )}
              <button
                type="button"
                onClick={runInpaint}
                disabled={running || maskEmpty || !maskCanvas}
                className={actionClass}
              >
                {t('tools.photo-restore.inpaint.run')}
              </button>
            </Panel>

            <Panel
              title={t('tools.photo-restore.color.title')}
              description={t('tools.photo-restore.color.description')}
            >
              <Slider
                label={t('tools.photo-restore.color.strength')}
                value={colorStrength}
                disabled={running}
                onChange={setColorStrength}
              />
              <button
                type="button"
                onClick={runAutoColor}
                disabled={running || colorStrength === 0}
                className={actionClass}
              >
                {t('tools.photo-restore.color.run')}
              </button>
            </Panel>

            {!limitedDevice && (
              <Panel
                title={t('tools.photo-restore.colorize.title')}
                description={t('tools.photo-restore.colorize.description')}
              >
                {!nearGrayscale && (
                  <div className="flex flex-col gap-1 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
                    <p>{t('tools.photo-restore.colorize.notGrayscale')}</p>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={forceColorize}
                        disabled={running}
                        onChange={(event) => setForceColorize(event.target.checked)}
                      />
                      <span>{t('tools.photo-restore.colorize.force')}</span>
                    </label>
                  </div>
                )}
                <Slider
                  label={t('tools.photo-restore.colorize.strength')}
                  value={colorizeStrength}
                  disabled={running}
                  onChange={setColorizeStrength}
                />
                <button
                  type="button"
                  onClick={runColorize}
                  disabled={running || colorizeStrength === 0 || (!nearGrayscale && !forceColorize)}
                  className={actionClass}
                >
                  {t('tools.photo-restore.colorize.run')}
                </button>
              </Panel>
            )}

            {!limitedDevice && (
              <Panel
                title={t('tools.photo-restore.deblur.title')}
                description={t('tools.photo-restore.deblur.description')}
              >
                <Slider
                  label={t('tools.photo-restore.deblur.strength')}
                  value={deblurStrength}
                  disabled={running}
                  onChange={setDeblurStrength}
                />
                <p className="text-xs leading-5 text-gray-500 dark:text-gray-400">
                  {t('tools.photo-restore.deblur.hint')}
                </p>
                <button
                  type="button"
                  onClick={runDeblur}
                  disabled={running || deblurStrength === 0}
                  className={actionClass}
                >
                  {t('tools.photo-restore.deblur.run')}
                </button>
              </Panel>
            )}

            <Panel
              title={t('tools.photo-restore.upscale.title')}
              description={t('tools.photo-restore.upscale.description')}
            >
              <div className="flex flex-col gap-2">
                {upscalePlans.map((plan) => (
                  <div key={plan.scale} className="flex flex-col gap-1">
                    <button
                      type="button"
                      onClick={() => runUpscale(plan.scale)}
                      disabled={running || plan.tooLarge}
                      className={actionClass}
                    >
                      {t(`tools.photo-restore.upscale.x${plan.scale}`)}
                    </button>
                    {plan.size ? (
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        {t('tools.photo-restore.upscale.output', {
                          width: plan.size.width,
                          height: plan.size.height,
                        })}
                      </p>
                    ) : (
                      <p className="text-xs text-amber-600 dark:text-amber-400">
                        {t('tools.photo-restore.upscale.tooLarge')}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </Panel>

            {!limitedDevice && (
              <Panel
                title={t('tools.photo-restore.face.title')}
                description={t('tools.photo-restore.face.description')}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={runDetectFaces}
                    disabled={running}
                    className={secondaryClass}
                  >
                    {t('tools.photo-restore.face.detect')}
                  </button>
                  {faceBoxes && faceBoxes.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleAllFaces}
                      disabled={running}
                      className={secondaryClass}
                    >
                      {allFacesSelected
                        ? t('tools.photo-restore.face.clearSelection')
                        : t('tools.photo-restore.face.selectAll')}
                    </button>
                  )}
                </div>
                {faceBoxes && faceBoxes.length === 0 && (
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {t('tools.photo-restore.face.notDetected')}
                  </p>
                )}
                {faceBoxes && faceBoxes.length > 0 && (
                  <>
                    <p className="text-xs text-gray-600 dark:text-gray-300">
                      {t('tools.photo-restore.face.detected', { count: faceBoxes.length })}
                    </p>
                    <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                      {faceBoxes.map((candidate, index) => (
                        <li
                          key={`${index}-${Math.round(candidate.box.x)}-${Math.round(candidate.box.y)}`}
                        >
                          <label
                            className={`flex cursor-pointer flex-col items-center gap-1 rounded-md border p-1 text-xs ${
                              candidate.selected
                                ? 'border-blue-500 bg-blue-50 dark:border-blue-500 dark:bg-blue-950/40'
                                : 'border-gray-200 dark:border-gray-800'
                            }`}
                          >
                            {candidate.thumb ? (
                              <img
                                src={candidate.thumb}
                                alt=""
                                className="h-14 w-14 rounded object-cover"
                              />
                            ) : (
                              <span className="h-14 w-14 rounded bg-gray-200 dark:bg-gray-800" />
                            )}
                            <span className="flex items-center gap-1 text-gray-600 dark:text-gray-300">
                              <input
                                type="checkbox"
                                checked={candidate.selected}
                                disabled={running}
                                onChange={() => toggleFace(index)}
                              />
                              <span>{index + 1}</span>
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                    <Slider
                      label={t('tools.photo-restore.face.strength')}
                      value={faceStrength}
                      disabled={running}
                      onChange={setFaceStrength}
                    />
                    <button
                      type="button"
                      onClick={runFaceEnhance}
                      disabled={running || selectedFaceCount === 0}
                      className={actionClass}
                    >
                      {t('tools.photo-restore.face.run', { count: selectedFaceCount })}
                    </button>
                  </>
                )}
              </Panel>
            )}

            <Panel
              title={t('tools.photo-restore.export.title')}
              description={t('tools.photo-restore.export.note')}
            >
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void exportImage('image/png')}
                  disabled={running}
                  className={secondaryClass}
                >
                  <Icon name="download" className="h-3.5 w-3.5" />
                  {t('tools.photo-restore.export.png')}
                </button>
                <button
                  type="button"
                  onClick={() => void exportImage('image/jpeg')}
                  disabled={running}
                  className={secondaryClass}
                >
                  <Icon name="download" className="h-3.5 w-3.5" />
                  {t('tools.photo-restore.export.jpeg')}
                </button>
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {t('tools.photo-restore.dims', {
                  width: working.width,
                  height: working.height,
                })}
              </p>
            </Panel>

            <Panel title={t('tools.photo-restore.history.title')}>
              <p className="text-xs leading-5 text-gray-500 dark:text-gray-400">
                {t('tools.photo-restore.history.hint')}
              </p>
              <ol className="flex flex-col gap-1">
                <li>
                  <button
                    type="button"
                    onClick={() => jumpTo(0)}
                    disabled={running || cursor === 0}
                    className={`w-full rounded-md border px-2 py-1 text-left text-xs disabled:cursor-default ${
                      cursor === 0 ? historyActiveClass : historyIdleClass
                    }`}
                  >
                    {t('tools.photo-restore.history.original')}
                  </button>
                </li>
                {history.map((checkpoint, index) => (
                  <li key={checkpoint.id}>
                    <button
                      type="button"
                      onClick={() => jumpTo(index + 1)}
                      disabled={running || cursor === index + 1}
                      className={`w-full rounded-md border px-2 py-1 text-left text-xs disabled:cursor-default ${
                        cursor === index + 1 ? historyActiveClass : historyIdleClass
                      }`}
                    >
                      {t(`tools.photo-restore.${checkpoint.labelKey}`)}
                    </button>
                  </li>
                ))}
              </ol>
            </Panel>

            <Panel
              title={t('tools.photo-restore.cache.title')}
              description={t('tools.photo-restore.cache.note')}
            >
              <ul className="flex flex-col gap-1 text-xs">
                <li className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-gray-600 dark:text-gray-300">
                    {t('tools.photo-restore.cache.runtime')}
                  </span>
                  <span className="shrink-0 text-gray-400 dark:text-gray-500">
                    {formatModelBytes(ORT_RUNTIME_WASM_ASSET.bytes)}
                  </span>
                  <span
                    className={`w-14 shrink-0 text-right ${
                      runtimeCached !== null && runtimeCached >= ORT_RUNTIME_WASM_ASSET.bytes
                        ? 'text-green-600 dark:text-green-400'
                        : 'text-gray-400 dark:text-gray-500'
                    }`}
                  >
                    {runtimeCached === null
                      ? '…'
                      : runtimeCached >= ORT_RUNTIME_WASM_ASSET.bytes
                        ? t('tools.photo-restore.cache.cached')
                        : t('tools.photo-restore.cache.notCached')}
                  </span>
                </li>
                {PHOTO_MODEL_IDS.map((id) => {
                  const spec = PHOTO_MODEL_SPECS[id];
                  const cachedBytes = cacheStatus?.[id] ?? 0;
                  const cached = cachedBytes >= spec.asset.bytes;
                  return (
                    <li key={id} className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-gray-600 dark:text-gray-300">
                        {t(`tools.photo-restore.models.${id}.name`)}
                      </span>
                      <span className="shrink-0 text-gray-400 dark:text-gray-500">
                        {formatModelBytes(spec.asset.bytes)}
                      </span>
                      <span
                        className={`w-14 shrink-0 text-right ${
                          cached
                            ? 'text-green-600 dark:text-green-400'
                            : 'text-gray-400 dark:text-gray-500'
                        }`}
                      >
                        {cacheStatus === null
                          ? '…'
                          : cached
                            ? t('tools.photo-restore.cache.cached')
                            : t('tools.photo-restore.cache.notCached')}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <button
                type="button"
                onClick={() => void clearCache()}
                disabled={running}
                className={secondaryClass}
              >
                {t('tools.photo-restore.cache.clear')}
              </button>
            </Panel>
          </aside>
        </div>
      )}

      {preflight && (
        <ModelPreflightDialog
          items={preflight.items}
          totalMissing={preflight.total}
          onConfirm={preflight.onConfirm}
          onCancel={() => setPreflight(null)}
        />
      )}
    </div>
  );
}

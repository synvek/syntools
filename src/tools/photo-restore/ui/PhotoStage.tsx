import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { RgbaImage } from '../core';
import { MASK_COLOR, type MaskStroke } from './mask';

export const STAGE_MIN_ZOOM = 0.5;
export const STAGE_MAX_ZOOM = 12;

interface PhotoStageProps {
  image: RgbaImage;
  original: RgbaImage;
  mode: 'view' | 'mask';
  brushSize: number;
  maskCanvas: HTMLCanvasElement | null;
  maskVersion: number;
  zoom: number;
  pan: { x: number; y: number };
  compare: boolean;
  split: number;
  disabled: boolean;
  originalLabel: string;
  resultLabel: string;
  canvasLabel: string;
  onZoomChange: (zoom: number) => void;
  onPanChange: (pan: { x: number; y: number }) => void;
  onScaleChange: (scale: number) => void;
  onMaskDirty: () => void;
  onStrokeComplete: (stroke: MaskStroke) => void;
}

interface CanvasSize {
  width: number;
  height: number;
}

interface StageGeometry {
  scale: number;
  originX: number;
  originY: number;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function getCachedImageCanvas(
  cacheRef: { current: { image: RgbaImage; canvas: HTMLCanvasElement } | null },
  image: RgbaImage,
): HTMLCanvasElement {
  const cache = cacheRef.current;
  if (cache && cache.image === image) return cache.canvas;
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d');
  if (context) {
    context.putImageData(
      new ImageData(new Uint8ClampedArray(image.data), image.width, image.height),
      0,
      0,
    );
  }
  cacheRef.current = { image, canvas };
  return canvas;
}

export function PhotoStage({
  image,
  original,
  mode,
  brushSize,
  maskCanvas,
  maskVersion,
  zoom,
  pan,
  compare,
  split,
  disabled,
  originalLabel,
  resultLabel,
  canvasLabel,
  onZoomChange,
  onPanChange,
  onScaleChange,
  onMaskDirty,
  onStrokeComplete,
}: PhotoStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<CanvasSize>({ width: 0, height: 0 });
  const geometryRef = useRef<StageGeometry | null>(null);
  const reportedScaleRef = useRef<number | null>(null);
  const imageCacheRef = useRef<{ image: RgbaImage; canvas: HTMLCanvasElement } | null>(null);
  const originalCacheRef = useRef<{ image: RgbaImage; canvas: HTMLCanvasElement } | null>(null);
  const strokeRef = useRef<MaskStroke | null>(null);
  const panDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    pan: { x: number; y: number };
  } | null>(null);
  const dirtyRafRef = useRef<number | null>(null);
  const [panning, setPanning] = useState(false);

  // Track the canvas CSS box so the backing store matches its displayed size.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const measure = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width <= 0 || height <= 0) return;
      setSize((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      if (dirtyRafRef.current !== null) cancelAnimationFrame(dirtyRafRef.current);
      dirtyRafRef.current = null;
    };
  }, []);

  // Main painting loop: working image, optional split compare, and mask overlay.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || size.width <= 0 || size.height <= 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pixelWidth = Math.round(size.width * dpr);
    const pixelHeight = Math.round(size.height * dpr);
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, size.width, size.height);
    context.fillStyle = '#0f172a';
    context.fillRect(0, 0, size.width, size.height);

    const fitScale = Math.min(size.width / image.width, size.height / image.height);
    const scale = fitScale * zoom;
    const drawWidth = image.width * scale;
    const drawHeight = image.height * scale;
    const originX = (size.width - drawWidth) / 2 + pan.x;
    const originY = (size.height - drawHeight) / 2 + pan.y;
    geometryRef.current = { scale, originX, originY };

    const workingCanvas = getCachedImageCanvas(imageCacheRef, image);
    context.imageSmoothingEnabled = true;
    context.drawImage(workingCanvas, originX, originY, drawWidth, drawHeight);

    if (compare) {
      const originalCanvas = getCachedImageCanvas(originalCacheRef, original);
      const splitX = originX + drawWidth * split;
      context.save();
      context.beginPath();
      context.rect(originX, originY, Math.max(0, splitX - originX), drawHeight);
      context.clip();
      context.drawImage(originalCanvas, originX, originY, drawWidth, drawHeight);
      context.restore();
      context.strokeStyle = 'rgba(255,255,255,0.92)';
      context.lineWidth = 2;
      context.beginPath();
      context.moveTo(Math.round(splitX), originY);
      context.lineTo(Math.round(splitX), originY + drawHeight);
      context.stroke();
      context.font = '600 12px system-ui, sans-serif';
      context.fillStyle = 'rgba(255,255,255,0.92)';
      context.fillText(originalLabel, originX + 8, originY + 18);
      context.textAlign = 'right';
      context.fillText(resultLabel, originX + drawWidth - 8, originY + 18);
      context.textAlign = 'left';
    }

    if (
      mode === 'mask' &&
      maskCanvas &&
      maskCanvas.width === image.width &&
      maskCanvas.height === image.height
    ) {
      context.save();
      context.globalAlpha = 0.55;
      context.drawImage(maskCanvas, originX, originY, drawWidth, drawHeight);
      context.restore();
    }

    if (reportedScaleRef.current !== scale) {
      reportedScaleRef.current = scale;
      onScaleChange(scale);
    }
  }, [
    image,
    original,
    compare,
    split,
    zoom,
    pan,
    maskCanvas,
    maskVersion,
    mode,
    size,
    originalLabel,
    resultLabel,
    onScaleChange,
  ]);

  // Wheel zoom needs a non-passive listener to stop page scrolling.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const handleWheel = (event: WheelEvent) => {
      if (disabled) return;
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
      onZoomChange(clamp(zoom * factor, STAGE_MIN_ZOOM, STAGE_MAX_ZOOM));
    };
    canvas.addEventListener('wheel', handleWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', handleWheel);
  }, [disabled, onZoomChange, zoom]);

  const scheduleMaskDirty = useCallback(() => {
    if (dirtyRafRef.current !== null) return;
    dirtyRafRef.current = requestAnimationFrame(() => {
      dirtyRafRef.current = null;
      onMaskDirty();
    });
  }, [onMaskDirty]);

  const toImagePoint = useCallback((event: ReactPointerEvent<HTMLCanvasElement>) => {
    const geometry = geometryRef.current;
    if (!geometry) return null;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left - geometry.originX) / geometry.scale;
    const y = (event.clientY - rect.top - geometry.originY) / geometry.scale;
    return { x, y, scale: geometry.scale };
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    if (mode === 'view') {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      panDragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        pan: { ...pan },
      };
      setPanning(true);
      return;
    }
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const point = toImagePoint(event);
    if (!point) return;
    if (point.x < 0 || point.y < 0 || point.x >= image.width || point.y >= image.height) return;
    const context = maskCanvas?.getContext('2d');
    if (!maskCanvas || !context) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const stroke: MaskStroke = {
      size: Math.max(1, brushSize / point.scale),
      points: [{ x: point.x, y: point.y }],
    };
    strokeRef.current = stroke;
    context.save();
    context.strokeStyle = MASK_COLOR;
    context.fillStyle = MASK_COLOR;
    context.beginPath();
    context.arc(point.x, point.y, Math.max(0.5, stroke.size / 2), 0, Math.PI * 2);
    context.fill();
    context.restore();
    scheduleMaskDirty();
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    if (mode === 'view') {
      const drag = panDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      onPanChange({
        x: drag.pan.x + (event.clientX - drag.startX),
        y: drag.pan.y + (event.clientY - drag.startY),
      });
      return;
    }
    const stroke = strokeRef.current;
    if (!stroke) return;
    const point = toImagePoint(event);
    const context = maskCanvas?.getContext('2d');
    if (!point || !context) return;
    const x = clamp(point.x, 0, image.width - 0.001);
    const y = clamp(point.y, 0, image.height - 0.001);
    const last = stroke.points[stroke.points.length - 1];
    if (Math.hypot(x - last.x, y - last.y) < 0.5) return;
    context.save();
    context.strokeStyle = MASK_COLOR;
    context.lineWidth = stroke.size;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.beginPath();
    context.moveTo(last.x, last.y);
    context.lineTo(x, y);
    context.stroke();
    context.restore();
    stroke.points.push({ x, y });
    scheduleMaskDirty();
  };

  const finishPointer = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (mode === 'view') {
      if (panDragRef.current?.pointerId === event.pointerId) {
        panDragRef.current = null;
        setPanning(false);
      }
      return;
    }
    const stroke = strokeRef.current;
    if (!stroke) return;
    strokeRef.current = null;
    onStrokeComplete(stroke);
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (mode === 'mask') {
      const stroke = strokeRef.current;
      strokeRef.current = null;
      if (stroke) {
        onStrokeComplete(stroke);
      }
    } else if (panDragRef.current?.pointerId === event.pointerId) {
      panDragRef.current = null;
      setPanning(false);
    }
  };

  const cursor = disabled
    ? 'default'
    : mode === 'mask'
      ? 'crosshair'
      : panning
        ? 'grabbing'
        : 'grab';

  return (
    <canvas
      ref={canvasRef}
      aria-label={canvasLabel}
      className="block h-[340px] w-full touch-none rounded-lg border border-gray-200 bg-slate-900 sm:h-[440px] lg:h-[540px] dark:border-gray-800"
      style={{ cursor, touchAction: mode === 'mask' ? 'none' : 'auto' }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPointer}
      onPointerCancel={handlePointerCancel}
    />
  );
}

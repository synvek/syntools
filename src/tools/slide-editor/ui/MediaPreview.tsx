import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AudioElement, MediaAsset, VideoElement } from '../model/types';

/** 控制条高度（px）：定位时给控制条留出的纵向空间 */
const BAR_HEIGHT = 32;

interface MediaPreviewRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface MediaPreviewProps {
  element: VideoElement | AudioElement;
  asset: MediaAsset;
  /** 媒体 objectURL；父组件统一从 getMediaUrl 取，换资源时 URL 会变 */
  url: string;
  /** 元素在画布容器里的屏幕矩形（页面坐标 × 缩放 + 偏移） */
  rect: MediaPreviewRect;
  /** 画布容器尺寸：控制条要夹在可视区域内 */
  container: { width: number; height: number };
  /** 点卡片上的播放三角时立即开播 */
  autoPlay: boolean;
  onHoverChange: (inside: boolean) => void;
  onPlayingChange: (playing: boolean) => void;
}

/**
 * 编辑态媒体预览（PowerPoint 式）：视频画面盖住对象本身，播放控制条贴在对象正下方。
 *
 * 画布是 Konva，媒体只能交给 DOM 播；这一层由幻灯片画布按元素的屏幕位置摆放。
 * 悬停 / 选中 / 播放中显示，移开且暂停后卸载 —— 卸载时 `<video>` / `<audio>` 一起销毁，声音随之停止。
 */
export function MediaPreview({
  element,
  asset,
  url,
  rect,
  container,
  autoPlay,
  onHoverChange,
  onPlayingChange,
}: MediaPreviewProps) {
  const { t } = useTranslation();
  const mediaRef = useRef<HTMLMediaElement | null>(null);
  /** 是否已经点过播放：视频画面在此之前保持隐藏，让画布上的封面卡片露出来 */
  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);

  // 父组件的回调每次渲染都是新函数：用 ref 持有，事件里再取，避免反复绑定
  const onPlayingChangeRef = useRef(onPlayingChange);
  onPlayingChangeRef.current = onPlayingChange;

  const volume = Math.min(1, Math.max(0, (element.volume ?? 100) / 100));
  const attachMedia = useCallback(
    (node: HTMLMediaElement | null) => {
      mediaRef.current = node;
      if (node) node.volume = volume;
    },
    [volume],
  );

  // 卸载即静音：控制条收起后不该还有声音
  useEffect(
    () => () => {
      mediaRef.current?.pause();
    },
    [],
  );

  useEffect(() => {
    const media = mediaRef.current;
    if (!autoPlay || !media) return;
    setStarted(true);
    void media.play().catch(() => undefined);
  }, [autoPlay]);

  const reportPlayState = (value: boolean) => {
    setPlaying(value);
    onPlayingChangeRef.current(value);
  };

  const toggle = () => {
    const media = mediaRef.current;
    if (!media) return;
    if (media.paused) {
      setStarted(true);
      void media.play().catch(() => undefined);
    } else {
      media.pause();
    }
  };

  const seek = (value: number) => {
    const media = mediaRef.current;
    if (!media || !Number.isFinite(value)) return;
    media.currentTime = value;
    setTime(value);
  };

  const total = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const barWidth = Math.round(
    Math.min(Math.max(rect.width, 220), Math.max(180, container.width - 8)),
  );
  // 贴在对象正下方；画布边缘放不下时上抬 / 左移，避免跑到可视区外
  const barLeft = Math.round(
    Math.min(Math.max(rect.left, 4), Math.max(4, container.width - barWidth - 4)),
  );
  const preferredTop = rect.top + rect.height + 6;
  const barTop = Math.round(Math.max(4, Math.min(preferredTop, container.height - BAR_HEIGHT - 4)));
  const label = element.name?.trim() || asset.mime;

  return (
    <>
      {element.type === 'video' ? (
        <video
          src={url}
          ref={attachMedia}
          playsInline
          preload="metadata"
          aria-label={label}
          className="pointer-events-none absolute bg-black"
          style={{
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            transform: element.rotation ? `rotate(${element.rotation}deg)` : undefined,
            transformOrigin: 'center',
            opacity: (element.opacity ?? 1) * (started ? 1 : 0),
          }}
          onPlay={() => reportPlayState(true)}
          onPause={() => reportPlayState(false)}
          onEnded={() => reportPlayState(false)}
          onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
          onLoadedMetadata={(event) => {
            const value = event.currentTarget.duration;
            setDuration(Number.isFinite(value) ? value : 0);
          }}
        />
      ) : (
        <audio
          src={url}
          ref={attachMedia}
          onPlay={() => reportPlayState(true)}
          onPause={() => reportPlayState(false)}
          onEnded={() => reportPlayState(false)}
          onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
          onLoadedMetadata={(event) => {
            const value = event.currentTarget.duration;
            setDuration(Number.isFinite(value) ? value : 0);
          }}
        />
      )}

      <div
        role="group"
        aria-label={label}
        data-testid="media-preview"
        className="absolute z-10 flex items-center gap-1.5 rounded-md bg-gray-900/90 px-1.5 text-white shadow-lg backdrop-blur"
        style={{ left: barLeft, top: barTop, width: barWidth, height: BAR_HEIGHT }}
        onMouseEnter={() => onHoverChange(true)}
        onMouseLeave={() => onHoverChange(false)}
      >
        <button
          type="button"
          onClick={toggle}
          aria-label={playing ? t('tools.slide.mediaPause') : t('tools.slide.mediaPlay')}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-white transition-colors hover:bg-white/15"
        >
          {playing ? (
            <svg viewBox="0 0 16 16" aria-hidden="true" className="h-3.5 w-3.5">
              <rect x="4.5" y="3" width="2.6" height="10" rx="0.6" fill="currentColor" />
              <rect x="8.9" y="3" width="2.6" height="10" rx="0.6" fill="currentColor" />
            </svg>
          ) : (
            <svg viewBox="0 0 16 16" aria-hidden="true" className="h-3.5 w-3.5">
              <path d="M5 3.2v9.6l7.5-4.8z" fill="currentColor" />
            </svg>
          )}
        </button>
        <span className="shrink-0 text-[11px] tabular-nums opacity-80">{formatTime(time)}</span>
        <input
          type="range"
          min={0}
          max={total || 1}
          step={0.01}
          value={Math.min(time, total || 1)}
          disabled={total === 0}
          aria-label={t('tools.slide.mediaSeek')}
          onChange={(event) => seek(Number(event.target.value))}
          className="h-1 min-w-0 flex-1 cursor-pointer accent-white disabled:cursor-default"
        />
        <span className="shrink-0 text-[11px] tabular-nums opacity-80">{formatTime(total)}</span>
      </div>
    </>
  );
}

/** m:ss，未解码完成时显示 0:00 */
function formatTime(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0:00';
  const total = Math.floor(value);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

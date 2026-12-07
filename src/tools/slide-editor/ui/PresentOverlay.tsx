import Konva from 'konva';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/core/components/Icon';
import { slideBackgroundOf } from '../core';
import { actionOf } from '../model/action';
import { advancePlayback, entranceByElement, FLY_OFFSET } from '../model/animation';
import { getMediaUrl } from '../model/media';
import { slideLinkIndex } from '../model/summary';
import { findElementDeep } from '../model/tree';
import type { AudioElement, VideoElement } from '../model/types';
import { firstVisibleIndex, nextVisibleIndex, visibleSlideIndexes } from '../model/slides';
import { renderSlideToDataUrl } from '../io/raster';
import { backgroundFillProps, backgroundImage } from '../render/background';
import { createElementNode } from '../render/nodes';
import { useSlideStore } from '../store';
import {
  PRESENTER_WINDOW_NAME,
  createPresenterChannel,
  formatClock,
  isPresenterAlive,
  isPresenterMessage,
  presenterHtml,
  type PresenterFrame,
  type PresenterLabels,
} from './presenter';

/**
 * Presentation mode.
 *
 * Rendering: the Konva vector stage is drawn directly at container size (per devicePixelRatio), instead of
 * "render offscreen to a 1600px bitmap and show an img" — the latter blurs text edges when scaled up.
 *
 * Presentation extras: timer, black/white screen, jump to slide, laser pointer, speaker notes panel (with next-slide hint).
 * Annotations exist only during the presentation, are never written back to the document, and are dropped on exit.
 */
export function PresentOverlay({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const doc = useSlideStore((s) => s.doc);
  const slideIndex = useSlideStore((s) => s.slideIndex);
  const selectSlide = useSlideStore((s) => s.selectSlide);
  const [cursor, setCursor] = useState(slideIndex);
  const [elapsed, setElapsed] = useState(0);
  const [blank, setBlank] = useState<'none' | 'black' | 'white'>('none');
  const [laser, setLaser] = useState(false);
  const [showNotes, setShowNotes] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  /**
   * 画布布局：`scale` 与居中偏移。Konva 层用它做投影，媒体覆盖层必须用同一份数值，
   * 否则视频会和背景错位（`draw()` 里回写）。
   */
  const [layout, setLayout] = useState({ scale: 1, offsetX: 0, offsetY: 0 });
  /** 媒体覆盖层的原生播放器：`playMedia` 动作要能直接开始播放某个素材 */
  const mediaRefs = useRef(new Map<string, HTMLMediaElement>());
  /** 副屏是否已打开（>0 表示打开过；用计数而不是布尔，方便"重新打开时主动推一帧"） */
  const [presenterReady, setPresenterReady] = useState(0);
  const [presenterBlocked, setPresenterBlocked] = useState(false);
  const presenterWindowRef = useRef<Window | null>(null);
  const presenterChannelRef = useRef<BroadcastChannel | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage | null>(null);
  const layerRef = useRef<Konva.Layer | null>(null);
  const laserRef = useRef<Konva.Circle | null>(null);
  /** 本页已经播完的动画组数（每次换页归零） */
  const playedRef = useRef(0);
  /** 元素 id → 节点/原始位置：播放动画时要把节点 tween 回原位 */
  const nodesRef = useRef(new Map<string, Konva.Node>());
  const originsRef = useRef(new Map<string, { x: number; y: number }>());
  const tweensRef = useRef<Konva.Tween[]>([]);
  /** 需要逐帧改属性（clip 之类的非 tween 属性）的动画取消函数，换页/卸载时统一停掉 */
  const framesRef = useRef<Array<() => void>>([]);
  /**
   * 擦除入场需要裁切，但 `clip` 只存在于 `Konva.Container`（Shape 没有）：
   * 待擦除的元素临时包一层 Group 当裁切宿主，播完不影响元素自身属性。
   */
  const clipsRef = useRef(new Map<string, Konva.Group>());

  // Kept in a ref so the fullscreen listeners below never need to re-subscribe.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    // Entering on a hidden slide (e.g. selected before hiding) starts at the nearest visible one
    setCursor(
      doc.slides[slideIndex] && !doc.slides[slideIndex].hidden
        ? slideIndex
        : firstVisibleIndex(doc.slides),
    );
  }, [doc.slides, slideIndex]);

  // Timer: starts on entering the presentation and is torn down on exit
  useEffect(() => {
    const timer = window.setInterval(() => setElapsed((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);

  /* ------------------------------ Fullscreen ------------------------------ */

  // Enter true fullscreen on mount; the overlay itself stays the fallback when the API is
  // unavailable (Tauri WebView, denied gesture) — a failed request must not block presenting.
  const enteredFullscreenRef = useRef(false);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;

    const onChange = () => {
      const active = document.fullscreenElement === el;
      if (active) enteredFullscreenRef.current = true;
      setIsFullscreen(active);
      // Leaving fullscreen (browser-handled Esc) ends the presentation, like PowerPoint.
      // Only react once we actually entered, so a rejected request never closes the overlay.
      if (!active && enteredFullscreenRef.current) onCloseRef.current();
    };

    document.addEventListener('fullscreenchange', onChange);
    const request = el.requestFullscreen?.();
    void request?.catch(() => {
      /* keep the overlay; no error surfaced */
    });

    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      if (document.fullscreenElement === el) {
        void document.exitFullscreen?.().catch(() => {
          /* already exited */
        });
      }
    };
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement === el) {
      void document.exitFullscreen?.().catch(() => {
        /* already exited */
      });
      return;
    }
    const request = el.requestFullscreen?.();
    void request?.catch(() => {
      /* unsupported: staying in the overlay is fine */
    });
  }, []);

  /* ----------------------------- Vector stage ----------------------------- */

  const draw = useCallback(() => {
    const stage = stageRef.current;
    const layer = layerRef.current;
    const host = hostRef.current;
    if (!stage || !layer || !host) return;
    const slide = doc.slides[cursor];
    if (!slide) return;
    const width = host.clientWidth;
    const height = host.clientHeight;
    if (width <= 0 || height <= 0) return;

    // 重画会换掉节点：旧 tween / 旧 rAF 必须先销毁，否则它们会继续改一个已经没人引用的节点
    for (const tween of tweensRef.current) tween.destroy();
    tweensRef.current = [];
    for (const cancel of framesRef.current) cancel();
    framesRef.current = [];
    nodesRef.current.clear();
    originsRef.current.clear();
    clipsRef.current.clear();

    const scale = Math.min(width / doc.width, height / doc.height);
    const offsetX = (width - doc.width * scale) / 2;
    const offsetY = (height - doc.height * scale) / 2;
    layer.destroyChildren();
    // 切换效果会临时改 offset / clip / 缩放，换页时必须全部复位，否则"上一页的擦除"会残留到下一页
    layer.offset({ x: 0, y: 0 });
    layer.clip(null);
    layer.opacity(1);
    layer.scale({ x: scale, y: scale });
    layer.position({ x: offsetX, y: offsetY });
    // 媒体覆盖层（原生 <video>/<audio>）用同一份布局，避免和 Konva 背景错位
    setLayout((prev) =>
      prev.scale === scale && prev.offsetX === offsetX && prev.offsetY === offsetY
        ? prev
        : { scale, offsetX, offsetY },
    );

    const slideBackground = slideBackgroundOf(doc, slide);
    const backgroundRect = new Konva.Rect({ width: doc.width, height: doc.height });
    // A picture background needs a decode round-trip; repaint the fill when the bitmap is ready
    const applyBackground = () => {
      const image = backgroundImage(slideBackground, doc.media, () => applyBackground());
      backgroundRect.setAttrs(
        backgroundFillProps(slideBackground, doc.width, doc.height, '#FFFFFF', image),
      );
      layer.batchDraw();
    };
    applyBackground();
    layer.add(backgroundRect);

    // 还没轮到出场的元素先藏起来：透明；飞入的再挪到起点（单击后 tween 回原位）
    const entrance = entranceByElement(slide.animations ?? []);
    for (const element of slide.elements) {
      if (element.visible === false) continue;
      const node = createElementNode(element, {
        media: doc.media,
        onImageReady: () => layer.batchDraw(),
      });
      node.listening(false);
      const origin = { x: node.x(), y: node.y() };
      originsRef.current.set(element.id, origin);
      nodesRef.current.set(element.id, node);
      const pending = entrance.get(element.id);
      if (pending && pending.group >= playedRef.current) {
        // 每个效果的"未播放"初始态：擦除靠裁切宽度，飞入靠位移，其余靠透明度
        if (pending.effect === 'wipeIn') {
          // Shape 没有 clip，包一层 Group 当裁切宿主；裁切区从元素自身左边缘开始算
          const clipHost = new Konva.Group({
            clip: { x: element.x, y: element.y, width: 0, height: element.height },
            listening: false,
          });
          clipHost.add(node);
          clipsRef.current.set(element.id, clipHost);
          layer.add(clipHost);
          continue;
        }
        node.opacity(0);
        if (pending.effect === 'flyIn') node.x(origin.x - FLY_OFFSET);
      }
      layer.add(node);
    }

    if (laser) {
      const dot = new Konva.Circle({
        radius: 10 / scale,
        fill: 'rgba(244,63,94,0.55)',
        stroke: '#F43F5E',
        strokeWidth: 2 / scale,
        listening: false,
      });
      laserRef.current = dot;
      layer.add(dot);
    } else {
      laserRef.current = null;
    }
    layer.draw();
  }, [doc, cursor, laser]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const stage = new Konva.Stage({
      container: host,
      width: host.clientWidth || 800,
      height: host.clientHeight || 450,
    });
    const layer = new Konva.Layer();
    stage.add(layer);
    stageRef.current = stage;
    layerRef.current = layer;

    // Laser pointer follows the cursor (stage coordinates)
    stage.on('mousemove', () => {
      const dot = laserRef.current;
      if (!dot) return;
      const point = stage.getPointerPosition();
      if (point) dot.position(point);
      layer.batchDraw();
    });

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            stage.size({ width: host.clientWidth, height: host.clientHeight });
            draw();
          })
        : null;
    observer?.observe(host);

    return () => {
      observer?.disconnect();
      for (const cancel of framesRef.current) cancel();
      framesRef.current = [];
      stage.destroy();
      stageRef.current = null;
      layerRef.current = null;
      laserRef.current = null;
    };
  }, [draw]);

  useEffect(() => {
    draw();
  }, [draw]);

  // 换页后动画从"一个都没播"开始（声明在 draw 之前，保证先归零再画）
  useEffect(() => {
    playedRef.current = 0;
  }, [cursor]);

  /**
   * 页面切换：draw 之后再把整层演一遍。
   * 首次进入放映不播切换（PowerPoint 也不播第一页的"进入"效果）。
   *
   * 单图层放映没有"上一页"可以留在下面，所以 `cover` 的观感退化为 `push`（新页从右侧推入），
   * 这是播放层的已知近似，导出仍然写 `<p:cover/>`，其余效果三端一致。
   */
  const firstCursorRef = useRef(true);
  useEffect(() => {
    if (firstCursorRef.current) {
      firstCursorRef.current = false;
      return;
    }
    const layer = layerRef.current;
    const transition = doc.slides[cursor]?.transition;
    if (!layer || !transition) return;
    const duration = Math.max(0.1, transition.duration / 1000);

    if (transition.type === 'wipe') {
      // 从左向右揭示整页：doc 坐标下裁切，缩放与位移对 clip 是透明的
      framesRef.current.push(
        animateClipWidth(layer, transition.duration, 0, () => layer.batchDraw(), {
          x: 0,
          y: 0,
          width: doc.width,
          height: doc.height,
        }),
      );
      return;
    }

    if (transition.type === 'split') {
      // 上下向中间合拢：以页面中心为原点压扁/展开 Y
      const scaleY = layer.scaleY();
      layer.offset({ x: 0, y: doc.height / 2 });
      layer.y(layer.y() + (doc.height / 2) * scaleY);
      layer.scaleY(scaleY * 0.02);
      layer.opacity(0);
      const tween = new Konva.Tween({
        node: layer,
        duration,
        opacity: 1,
        scaleY,
        easing: Konva.Easings.EaseOut,
      });
      tweensRef.current.push(tween);
      tween.play();
      return;
    }

    if (transition.type === 'zoom') {
      // 由内放大：同样以页面中心为原点
      const scale = layer.scaleX();
      layer.offset({ x: doc.width / 2, y: doc.height / 2 });
      layer.x(layer.x() + (doc.width / 2) * scale);
      layer.y(layer.y() + (doc.height / 2) * scale);
      layer.scale({ x: scale * 0.8, y: scale * 0.8 });
      layer.opacity(0);
      const tween = new Konva.Tween({
        node: layer,
        duration,
        opacity: 1,
        scaleX: scale,
        scaleY: scale,
        easing: Konva.Easings.EaseOut,
      });
      tweensRef.current.push(tween);
      tween.play();
      return;
    }

    const offset = transition.type === 'push' || transition.type === 'cover' ? FLY_OFFSET * 2 : 0;
    if (offset > 0) layer.x(layer.x() + offset);
    layer.opacity(0);
    const tween = new Konva.Tween({
      node: layer,
      duration,
      opacity: 1,
      x: layer.x() - offset,
      easing: Konva.Easings.EaseOut,
    });
    tweensRef.current.push(tween);
    tween.play();
  }, [cursor, doc.slides, doc.width, doc.height]);

  useEffect(() => {
    selectSlide(cursor);
  }, [cursor, selectSlide]);

  /* ------------------------------- Interactions ------------------------------- */

  /**
   * 单击/→：先播完本页剩下的动画组，全部播完才翻页。
   * 播放顺序与时长全部来自 `advancePlayback`（纯函数，单测覆盖），这里只负责 tween。
   */
  const next = useCallback(() => {
    const action = advancePlayback(doc.slides[cursor]?.animations ?? [], playedRef.current);
    if (action.kind === 'nextSlide') {
      // Hidden slides are skipped; reaching the last visible slide stops instead of wrapping
      setCursor((current) => {
        const target = nextVisibleIndex(doc.slides, current, 1);
        return target > current ? target : current;
      });
      return;
    }
    playedRef.current = action.groupIndex + 1;
    for (const { step, start } of action.steps) {
      const node = nodesRef.current.get(step.elementId);
      const origin = originsRef.current.get(step.elementId);
      if (!node || !origin) continue;
      const delayMs = Math.max(0, start);

      // 出现：没有补间，点一下就可见（与 PowerPoint 的 Appear 一致）
      if (step.effect === 'appear') {
        node.opacity(1);
        layerRef.current?.batchDraw();
        continue;
      }
      // 擦除：clip 宽度不是 Konva.Tween 能直接补间的属性，用 rAF 逐帧改
      if (step.effect === 'wipeIn') {
        const host = clipsRef.current.get(step.elementId);
        if (!host) continue;
        framesRef.current.push(
          animateClipWidth(host, step.duration, delayMs, () => layerRef.current?.batchDraw(), {
            x: origin.x,
            y: origin.y,
            width: node.width(),
            height: node.height(),
          }),
        );
        continue;
      }
      const tween = new Konva.Tween({
        node,
        duration: Math.max(0.05, step.duration / 1000),
        delay: delayMs / 1000,
        opacity: 1,
        x: origin.x,
        y: origin.y,
        easing: Konva.Easings.EaseOut,
      });
      tweensRef.current.push(tween);
      tween.play();
    }
  }, [cursor, doc.slides]);

  const prev = useCallback(() => {
    // Hidden slides are skipped backwards too; the first visible slide stops instead of wrapping
    setCursor((current) => {
      const target = nextVisibleIndex(doc.slides, current, -1);
      return target >= 0 && target < current ? target : current;
    });
  }, [doc.slides]);

  /* ------------------------- Speaker view (second window, P2-S10) ------------------------- */

  // 副屏的翻页命令要落到最新的 next/prev 上（它们依赖 cursor，每次换页都会重建）
  const nextRef = useRef(next);
  const prevRef = useRef(prev);
  nextRef.current = next;
  prevRef.current = prev;

  // 副屏文案只在"打开窗口"那一刻用一次，放 ref 里避免 openPresenter 因 t 变化而重建
  const labelsRef = useRef<PresenterLabels>({
    title: '',
    current: '',
    next: '',
    notes: '',
    notesEmpty: '',
    prev: '',
    nextAction: '',
    waiting: '',
  });
  labelsRef.current = {
    title: t('tools.slide.presenter'),
    current: t('tools.slide.presenterCurrent'),
    next: t('tools.slide.nextSlide'),
    notes: t('tools.slide.notes'),
    notesEmpty: t('tools.slide.notesHint'),
    prev: t('tools.slide.prevSlide'),
    nextAction: t('tools.slide.nextSlide'),
    waiting: t('tools.slide.presenterWaiting'),
  };

  const closePresenter = useCallback(() => {
    const channel = presenterChannelRef.current;
    presenterChannelRef.current = null;
    channel?.postMessage({ type: 'closed' });
    channel?.close();
    const win = presenterWindowRef.current;
    presenterWindowRef.current = null;
    if (isPresenterAlive(win)) win?.close();
    setPresenterReady(0);
    setPresenterBlocked(false);
  }, []);

  /**
   * 打开副屏。`window.open` 必须在用户手势里同步调用 —— 先 await 再 open 会被浏览器当成弹窗拦截。
   * 被拦截时只提示，不阻断放映（单屏演讲者面板仍在）。
   */
  const openPresenter = useCallback(() => {
    const alive = presenterWindowRef.current;
    if (isPresenterAlive(alive)) {
      alive?.focus();
      return;
    }
    const win = window.open('', PRESENTER_WINDOW_NAME, 'popup=yes,width=1280,height=800');
    if (!win) {
      setPresenterBlocked(true);
      return;
    }
    try {
      win.document.open();
      win.document.write(presenterHtml(labelsRef.current));
      win.document.close();
    } catch {
      setPresenterBlocked(true);
      win.close();
      return;
    }
    presenterWindowRef.current = win;
    setPresenterBlocked(false);
    if (!presenterChannelRef.current) {
      const channel = createPresenterChannel();
      if (channel) {
        channel.onmessage = (event: MessageEvent) => {
          const message = event.data;
          if (!isPresenterMessage(message) || message.type !== 'command') return;
          if (message.action === 'next') nextRef.current();
          else prevRef.current();
        };
        presenterChannelRef.current = channel;
      }
    }
    setPresenterReady((value) => value + 1);
  }, []);

  const togglePresenter = useCallback(() => {
    if (presenterReady > 0) closePresenter();
    else openPresenter();
  }, [closePresenter, openPresenter, presenterReady]);

  // 键盘处理里用 ref 调用，免得每次换页都重绑 keydown
  const togglePresenterRef = useRef(togglePresenter);
  togglePresenterRef.current = togglePresenter;

  // 换页 / 文档变化 → 推一帧（当前页与下一张都渲染成位图，副屏只负责显示）
  useEffect(() => {
    if (presenterReady === 0) return;
    const channel = presenterChannelRef.current;
    if (!channel) return;
    const slide = doc.slides[cursor];
    const upcoming = doc.slides[cursor + 1];
    const frame: PresenterFrame = {
      type: 'frame',
      index: cursor,
      total: doc.slides.length,
      current: slide ? (renderSlideToDataUrl(doc, slide, 1280) ?? null) : null,
      next: upcoming ? (renderSlideToDataUrl(doc, upcoming, 640) ?? null) : null,
      notes: slide?.notes?.trim() ?? '',
    };
    channel.postMessage(frame);
  }, [presenterReady, cursor, doc]);

  // 计时单独一条消息：每秒只发一个数字，不重渲染两张位图
  useEffect(() => {
    if (presenterReady === 0) return;
    presenterChannelRef.current?.postMessage({ type: 'tick', elapsed });
  }, [presenterReady, elapsed]);

  // 退出放映（组件卸载）时先让副屏自己关掉，再关通道
  useEffect(() => {
    return () => {
      const channel = presenterChannelRef.current;
      presenterChannelRef.current = null;
      channel?.postMessage({ type: 'closed' });
      channel?.close();
      const win = presenterWindowRef.current;
      presenterWindowRef.current = null;
      if (isPresenterAlive(win)) win?.close();
    };
  }, []);

  /**
   * Summary tiles (S6.3): a click on an element carrying `linkToSlideId` jumps to that slide instead of
   * advancing. Hit testing goes through the Konva stage, because the element boxes overlap the DOM host.
   */
  const followLink = useCallback(
    (point: { clientX: number; clientY: number }): boolean => {
      const stage = stageRef.current;
      if (!stage) return false;
      const rect = stage.container().getBoundingClientRect();
      const node = stage.getIntersection({
        x: point.clientX - rect.left,
        y: point.clientY - rect.top,
      });
      if (!node) return false;
      // Only the element group carries the id: walk up from whatever shape was hit
      let owner: Konva.Node | null = node;
      while (owner && !owner.id()) owner = owner.getParent();
      const elementId = owner?.id();
      if (!elementId) return false;
      const element = findElementDeep(doc.slides[cursor]?.elements ?? [], elementId);
      const action = actionOf(element);
      if (!action) return false;

      if (action.type === 'url') {
        window.open(action.url, '_blank', 'noopener,noreferrer');
        return true;
      }
      if (action.type === 'playMedia') {
        // 目标媒体不在本页时退回翻页语义（不静默吞掉这次点击）
        const media = mediaRefs.current.get(action.mediaId);
        if (!media) return false;
        void media.play().catch(() => undefined);
        return true;
      }

      // 导航动作不绕回：PowerPoint 的「下一页」在末页就是没有下一页（放映者自己会结束）
      const visible = visibleSlideIndexes(doc.slides);
      const position = visible.indexOf(cursor);
      let target = -1;
      if (action.type === 'slide') target = slideLinkIndex(doc.slides, action.slideId);
      else if (action.type === 'first') target = visible[0] ?? -1;
      else if (action.type === 'last') target = visible[visible.length - 1] ?? -1;
      else if (action.type === 'next') target = position >= 0 ? (visible[position + 1] ?? -1) : -1;
      else if (action.type === 'prev') target = position > 0 ? visible[position - 1] : -1;

      if (target < 0) return false;
      setCursor(target);
      return true;
    },
    [cursor, doc.slides],
  );

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === ' ') {
        event.preventDefault();
        next();
        return;
      }
      if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault();
        prev();
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'b') setBlank((value) => (value === 'black' ? 'none' : 'black'));
      if (key === 'w') setBlank((value) => (value === 'white' ? 'none' : 'white'));
      if (key === 'l') setLaser((value) => !value);
      if (key === 'n') setShowNotes((value) => !value);
      if (key === 'p') togglePresenterRef.current();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [next, onClose, prev]);

  const notes = doc.slides[cursor]?.notes?.trim();
  const clock = formatClock(elapsed);
  /** 当前页的媒体元素：画布上是占位卡片，放映时用原生播放器覆盖在同一个位置上 */
  const mediaElements = (doc.slides[cursor]?.elements ?? []).filter(
    (element): element is VideoElement | AudioElement =>
      element.visible !== false && (element.type === 'video' || element.type === 'audio'),
  );

  return (
    <div ref={rootRef} className="fixed inset-0 z-50 flex flex-col bg-[#0b1220]">
      <header className="flex items-center justify-between gap-3 px-4 py-2 text-sm text-gray-300">
        <span className="tabular-nums">
          {cursor + 1} / {doc.slides.length}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="tabular-nums text-gray-400" aria-label={t('tools.slide.elapsedTime')}>
            {clock}
          </span>
          <button
            type="button"
            aria-label={t('tools.slide.fullscreen')}
            aria-pressed={isFullscreen}
            onClick={toggleFullscreen}
            className={`rounded-md border px-2 py-1 text-[12px] transition-colors ${
              isFullscreen ? 'border-blue-500 text-blue-300' : 'border-gray-600 hover:bg-gray-800'
            }`}
          >
            ⛶
          </button>
          <button
            type="button"
            aria-label={t('tools.slide.laserPointer')}
            aria-pressed={laser}
            onClick={() => setLaser((value) => !value)}
            className={`rounded-md border px-2 py-1 text-[12px] transition-colors ${
              laser ? 'border-rose-500 text-rose-300' : 'border-gray-600 hover:bg-gray-800'
            }`}
          >
            ●
          </button>
          <button
            type="button"
            aria-label={t('tools.slide.blackScreen')}
            onClick={() => setBlank((value) => (value === 'black' ? 'none' : 'black'))}
            className="rounded-md border border-gray-600 px-2 py-1 text-[12px] transition-colors hover:bg-gray-800"
          >
            {t('tools.slide.blackScreen')}
          </button>
          <button
            type="button"
            aria-label={t('tools.slide.whiteScreen')}
            onClick={() => setBlank((value) => (value === 'white' ? 'none' : 'white'))}
            className="rounded-md border border-gray-600 px-2 py-1 text-[12px] transition-colors hover:bg-gray-800"
          >
            {t('tools.slide.whiteScreen')}
          </button>
          <button
            type="button"
            aria-label={t('tools.slide.notes')}
            aria-pressed={showNotes}
            onClick={() => setShowNotes((value) => !value)}
            className={`rounded-md border px-2 py-1 text-[12px] transition-colors ${
              showNotes ? 'border-blue-500 text-blue-300' : 'border-gray-600 hover:bg-gray-800'
            }`}
          >
            {t('tools.slide.notes')}
          </button>
          <button
            type="button"
            aria-label={t('tools.slide.presenter')}
            aria-pressed={presenterReady > 0}
            data-testid="slide-presenter-window"
            onClick={togglePresenter}
            className={`rounded-md border px-2 py-1 text-[12px] transition-colors ${
              presenterReady > 0
                ? 'border-blue-500 text-blue-300'
                : 'border-gray-600 hover:bg-gray-800'
            }`}
          >
            {t('tools.slide.presenter')}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 rounded-md border border-gray-600 px-2.5 py-1 text-[12px] transition-colors hover:bg-gray-800"
          >
            <Icon name="close" className="h-4 w-4" />
            {t('tools.slide.exitPresent')}
          </button>
        </div>
      </header>

      {presenterBlocked ? (
        <p role="status" className="px-4 pb-1 text-[12px] text-amber-400">
          {t('tools.slide.presenterBlocked')}
        </p>
      ) : null}

      <div className="relative flex flex-1 items-stretch gap-3 overflow-hidden px-4 pb-2">
        {blank === 'none' ? (
          <div className="relative min-h-0 flex-1">
            {/*
             * Konva 的 Stage 构造会清空容器（`container.innerHTML = ''`），所以原生播放器不能放在
             * `hostRef` 里面：React 渲染的 <video>/<audio> 会被 Konva 抹掉，放映时完全没有声音。
             * 舞台与播放器改成同一坐标区里的兄弟节点，共享 `layout`，位置才继续对得上。
             */}
            <div
              ref={hostRef}
              className="slide-present-enter h-full w-full"
              onClick={(event) => {
                // A link target wins over "advance": the tile is the whole point of a summary page
                if (followLink(event)) return;
                next();
              }}
              aria-label="present stage"
            />
            {mediaElements.length > 0 ? (
              <div className="pointer-events-none absolute inset-0">
                {mediaElements.map((element) => {
                  const asset = doc.media[element.mediaId];
                  const url = asset ? getMediaUrl(asset) : undefined;
                  if (!url) return null;
                  // `across` 在本工具里与 `auto` 等价（单页宿主，切页会重新挂载播放器）
                  const autoPlay =
                    element.playTrigger === 'auto' || element.playTrigger === 'across';
                  const style: CSSProperties = {
                    position: 'absolute',
                    left: layout.offsetX + element.x * layout.scale,
                    top: layout.offsetY + element.y * layout.scale,
                    width: Math.max(1, element.width * layout.scale),
                    height: Math.max(1, element.height * layout.scale),
                    transform: element.rotation ? `rotate(${element.rotation}deg)` : undefined,
                    transformOrigin: 'center',
                    opacity: element.opacity ?? 1,
                    pointerEvents: 'auto',
                    background: '#000000',
                  };
                  // 只覆盖不删除：卸载回调拿不到旧节点，删掉可能误伤同页刚挂载的另一个播放器
                  const bindMedia = (node: HTMLMediaElement | null) => {
                    if (!node) return;
                    node.volume = Math.min(1, Math.max(0, (element.volume ?? 100) / 100));
                    mediaRefs.current.set(element.mediaId, node);
                  };
                  return element.type === 'video' ? (
                    <video
                      key={element.id}
                      src={url}
                      style={style}
                      controls
                      playsInline
                      autoPlay={autoPlay}
                      // 自动播放必须静音，否则浏览器策略会拒绝
                      muted={autoPlay}
                      loop={element.loop}
                      ref={bindMedia}
                      onClick={(event) => event.stopPropagation()}
                    />
                  ) : (
                    <audio
                      key={element.id}
                      src={url}
                      style={style}
                      controls
                      autoPlay={autoPlay}
                      loop={element.loop}
                      ref={bindMedia}
                      onClick={(event) => event.stopPropagation()}
                    />
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : (
          <div
            className={`flex-1 rounded-lg ${blank === 'black' ? 'bg-black' : 'bg-white'}`}
            onClick={() => setBlank('none')}
          />
        )}

        {/* Speaker view: notes + next-slide hint (no second window, so it works on a single screen) */}
        {showNotes && blank === 'none' ? (
          <aside className="flex w-72 shrink-0 flex-col gap-2 overflow-y-auto rounded-lg border border-gray-700 bg-gray-900/70 p-3 text-[12px] text-gray-300">
            <div className="font-semibold text-gray-200">{t('tools.slide.notes')}</div>
            {notes ? (
              <p className="whitespace-pre-wrap leading-relaxed">{notes}</p>
            ) : (
              <p className="text-gray-500">{t('tools.slide.notesHint')}</p>
            )}
            {/* Compact "n/m" so it can't collide with the "n / m" page number above (substring matching would be ambiguous) */}
            <div className="mt-auto border-t border-gray-700 pt-2 text-gray-400">
              {t('tools.slide.nextSlide')}: {Math.min(cursor + 2, doc.slides.length)}/
              {doc.slides.length}
            </div>
          </aside>
        ) : null}
      </div>

      <footer className="flex items-center justify-center gap-3 pb-3 text-[12px] text-gray-400">
        <button
          type="button"
          onClick={prev}
          className="rounded-md border border-gray-600 px-2 py-1 transition-colors hover:bg-gray-800"
        >
          {t('tools.slide.prevSlide')}
        </button>
        <label className="flex items-center gap-1.5">
          <span className="sr-only">{t('tools.slide.jumpTo')}</span>
          <input
            type="number"
            min={1}
            max={doc.slides.length}
            value={cursor + 1}
            aria-label={t('tools.slide.jumpTo')}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (!Number.isFinite(value)) return;
              const target = Math.min(Math.max(1, Math.round(value)), doc.slides.length) - 1;
              // Jumping to a hidden slide lands on the next visible one
              const resolved = doc.slides[target]?.hidden
                ? nextVisibleIndex(doc.slides, target, 1)
                : target;
              if (resolved >= 0) setCursor(resolved);
            }}
            className="h-7 w-14 rounded-md border border-gray-600 bg-transparent px-2 text-center text-[12px] text-gray-200 outline-none focus:border-blue-500"
          />
        </label>
        <button
          type="button"
          onClick={next}
          className="rounded-md border border-gray-600 px-2 py-1 transition-colors hover:bg-gray-800"
        >
          {t('tools.slide.nextSlide')}
        </button>
      </footer>
    </div>
  );
}

/**
 * 逐帧把容器的裁切宽度从 0 推到 `rect.width`（擦除效果的播放实现）。
 *
 * `clip` 是一组嵌套属性，Konva.Tween 只能补间节点自身的数值属性，所以这里自己走 rAF；
 * 返回取消函数，换页/退出放映时调用，避免动画继续改一个已经销毁的节点。
 */
function animateClipWidth(
  target: Konva.Container,
  durationMs: number,
  delayMs: number,
  onUpdate: () => void,
  rect: { x: number; y: number; width: number; height: number },
): () => void {
  const raf = globalThis.requestAnimationFrame?.bind(globalThis);
  if (!raf || durationMs <= 0) {
    target.clip(null);
    onUpdate();
    return () => undefined;
  }
  const startAt = performance.now() + delayMs;
  let handle = 0;
  let cancelled = false;
  const tick = (now: number) => {
    if (cancelled) return;
    const progress = Math.min(1, Math.max(0, (now - startAt) / durationMs));
    target.clip({ ...rect, width: rect.width * progress });
    onUpdate();
    if (progress < 1) handle = raf(tick);
    else target.clip(null);
  };
  handle = raf(tick);
  return () => {
    cancelled = true;
    globalThis.cancelAnimationFrame?.(handle);
    target.clip(null);
  };
}

import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/core/components/Icon';
import { MenuButton } from '@/core/components/MenuButton';
import { useSlideStore } from '../store';

/**
 * 状态栏右下角的页面缩放控件（PowerPoint 式）。
 *
 * 之前只有"视图"选项卡里的缩放命令，且那个百分比下拉的 `onChange` 是空函数（点了没反应），
 * 想精确设成某个比例只能反复点 ±10%。这里把缩放放到常驻状态栏：
 *
 * - `−` / `+`：与功能区相同的 10% 步进，边界与 `setScale` 的 10%–300% 一致；
 * - 中间显示当前百分比，点开面板可以输入任意百分比（回车生效）、选预设档位、
 *   一键"重置为 100%"或"适应窗口"。
 *
 * 百分比显示的是 `viewport.scale`，也就是画布适配后写回 store 的真实比例（可能是 83% 这类非整数）。
 */

const MIN_PERCENT = 10;
const MAX_PERCENT = 300;
const STEP_PERCENT = 10;
/** 预设档位不含 100%："重置为 100%" 单独一项，比在列表里找 100% 更直观 */
const PRESETS = [50, 75, 125, 150, 200] as const;

const STEP_BUTTON =
  'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-700 disabled:cursor-not-allowed disabled:opacity-40 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200';

const MENU_ROW =
  'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12px] text-gray-700 transition-colors hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800';

export function ZoomControl() {
  const { t } = useTranslation();
  const scale = useSlideStore((s) => s.viewport.scale);
  const setScale = useSlideStore((s) => s.setScale);
  const setViewport = useSlideStore((s) => s.setViewport);

  // scale <= 0 表示还没适配过（画布首帧才会写入适配比例），此时按 100% 显示
  const percent = Math.round((scale > 0 ? scale : 1) * 100);
  const applyPercent = (next: number) => setScale(next / 100);

  return (
    <div className="flex items-center gap-0.5" data-testid="slide-zoom-control">
      <button
        type="button"
        aria-label={t('tools.slide.zoomOut')}
        title={t('tools.slide.zoomOut')}
        data-testid="status-zoom-out"
        disabled={percent <= MIN_PERCENT}
        onClick={() => applyPercent(percent - STEP_PERCENT)}
        className={STEP_BUTTON}
      >
        <Icon name="zoomOut" className="h-3.5 w-3.5" />
      </button>

      <MenuButton
        label={`${t('tools.slide.zoomLevel')} ${percent}%`}
        triggerContent={<span className="tabular-nums">{percent}%</span>}
        triggerClassName="min-w-[3.75rem]"
        panelClassName="w-44 p-1"
        panel={(close) => (
          <ZoomPanel
            percent={percent}
            onApply={(value) => {
              applyPercent(value);
              close();
            }}
            onFit={() => {
              // 与功能区一致：适应窗口同时清掉平移，否则点了看不出变化
              setViewport({ scale: 0, panX: 0, panY: 0 });
              close();
            }}
          />
        )}
      />

      <button
        type="button"
        aria-label={t('tools.slide.zoomIn')}
        title={t('tools.slide.zoomIn')}
        data-testid="status-zoom-in"
        disabled={percent >= MAX_PERCENT}
        onClick={() => applyPercent(percent + STEP_PERCENT)}
        className={STEP_BUTTON}
      >
        <Icon name="zoomIn" className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function ZoomPanel({
  percent,
  onApply,
  onFit,
}: {
  percent: number;
  onApply: (percent: number) => void;
  onFit: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(String(percent));
  /** Esc 取消时不要再用 blur 把输入值提交一次 */
  const cancelledRef = useRef(false);

  const commit = () => {
    const value = Number(draft);
    if (!Number.isFinite(value) || draft.trim() === '') {
      setDraft(String(percent));
      return;
    }
    onApply(Math.min(MAX_PERCENT, Math.max(MIN_PERCENT, Math.round(value))));
  };

  return (
    <div className="flex flex-col gap-0.5">
      <span className="px-2 pt-1 text-[11px] text-gray-500 dark:text-gray-400">
        {t('tools.slide.zoomLevel')}
      </span>
      <div className="flex items-center gap-1 px-2 py-1">
        <input
          type="number"
          min={MIN_PERCENT}
          max={MAX_PERCENT}
          step={STEP_PERCENT}
          value={draft}
          autoFocus
          aria-label={t('tools.slide.zoomLevel')}
          data-testid="status-zoom-input"
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            if (cancelledRef.current) {
              cancelledRef.current = false;
              setDraft(String(percent));
              return;
            }
            commit();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commit();
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              cancelledRef.current = true;
              setDraft(String(percent));
              event.currentTarget.blur();
            }
          }}
          className="h-6 w-full min-w-0 rounded border border-gray-300 bg-white px-1.5 text-right text-[12px] tabular-nums text-gray-700 outline-none focus:border-blue-500 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200"
        />
        <span className="text-[11px] text-gray-500 dark:text-gray-400">%</span>
      </div>

      {PRESETS.map((preset) => (
        <button key={preset} type="button" onClick={() => onApply(preset)} className={MENU_ROW}>
          <Icon
            name="check"
            className={`h-3 w-3 shrink-0 ${percent === preset ? 'opacity-100' : 'opacity-0'}`}
          />
          <span className="tabular-nums">{preset}%</span>
        </button>
      ))}

      <div className="my-1 h-px bg-gray-200 dark:bg-gray-700" />

      <button
        type="button"
        onClick={() => onApply(100)}
        className={MENU_ROW}
        data-testid="status-zoom-reset"
      >
        <Icon
          name="check"
          className={`h-3 w-3 shrink-0 ${percent === 100 ? 'opacity-100' : 'opacity-0'}`}
        />
        <span className="truncate">{t('tools.slide.zoomReset')}</span>
      </button>
      <button type="button" onClick={onFit} className={MENU_ROW} data-testid="status-zoom-fit">
        <Icon name="fitScreen" className="h-3 w-3 shrink-0" />
        <span className="truncate">{t('tools.slide.zoomFit')}</span>
      </button>
    </div>
  );
}

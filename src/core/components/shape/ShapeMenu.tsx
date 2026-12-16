import { useTranslation } from 'react-i18next';
import { Z_FLYOUT } from '@/core/components/ribbon/ribbonTheme';
import { useMenuNavigation } from '@/core/hooks/useMenuNavigation';
import { resolvePresetGeometry } from '../../drawing/shapeDefs';
import { SHAPE_GROUPS, SHAPE_PRESETS } from '../../drawing/shapeCatalog';
import { shapePathD } from '../../drawing/svgPath';

export interface ShapeMenuProps {
  open: boolean;
  /** 当前选中形状的预设，命中时高亮（从工具栏换形状） */
  activePrst: string | null;
  /** 选一个预设 → 进入拖拽绘制（draw）或更换选中形状（change） */
  onPick: (prst: string) => void;
  /** 打开完整样式面板（尺寸/旋转/文字等长尾属性），仅 draw 模式显示 */
  onOpenPanel?: () => void;
  onClose: () => void;
  /**
   * `draw`（默认）：插入形状，选完预设进入拖拽绘制；`change`：更换选中形状的预设，选完立即生效。
   * 两种模式共用同一套网格，只是提示语与收尾方式不同。
   */
  mode?: 'draw' | 'change';
  /** 共享形状标签所在的 i18n 命名空间：richText / sheet / slide */
  tool: string;
  /** 菜单的可访问名称（已翻译） */
  label: string;
  /** draw 模式的提示语与“更多样式”文案 */
  hint?: string;
  moreLabel?: string;
  testId?: string;
}

/**
 * 共享形状库浮层（对应 Office「更改形状」/「插入形状」的网格）。
 *
 * 三个编辑器共用同一套形状目录与交互：只负责“挑一个形状”，挑完立刻生效；
 * 尺寸、旋转、文字排版这些长尾属性仍然回到各自的面板里改。
 */
export function ShapeMenu({
  open,
  activePrst,
  onPick,
  onOpenPanel,
  onClose,
  mode = 'draw',
  tool,
  label,
  hint,
  moreLabel,
  testId,
}: ShapeMenuProps) {
  const { t } = useTranslation();
  // Hooks must run before the conditional return: the parent mounts this overlay only while open,
  // but `useMenuNavigation` still needs `open` to register/unregister the dismiss stack cleanly.
  const { rootRef, onKeyDown } = useMenuNavigation(open, onClose);
  if (!open) return null;
  const drawing = mode === 'draw';
  const closeLabel = t(`tools.${tool}.insertPanelClose`);

  return (
    <div
      ref={rootRef}
      onKeyDown={onKeyDown}
      data-testid={testId ?? (drawing ? 'shape-menu' : 'shape-change-menu')}
      role="menu"
      aria-label={label}
      className={`absolute left-0 top-full ${Z_FLYOUT} mt-1 w-[268px] rounded-lg border border-gray-200 bg-white p-2 shadow-xl dark:border-gray-700 dark:bg-gray-900`}
    >
      {drawing && hint ? (
        <p className="mb-1 px-1 text-[11px] text-gray-500 dark:text-gray-400">{hint}</p>
      ) : null}
      <div className="max-h-[280px] overflow-auto">
        {SHAPE_GROUPS.map((group) => (
          <div key={group.id} className="mb-1.5">
            <p className="mb-0.5 text-[11px] font-medium text-gray-500 dark:text-gray-400">
              {t(`tools.${tool}.${group.labelKey}`)}
            </p>
            <div className="grid grid-cols-8 gap-1">
              {SHAPE_PRESETS.filter((preset) => preset.group === group.id).map((preset) => {
                const presetLabel = t(`tools.${tool}.${preset.labelKey}`);
                return (
                  <button
                    key={preset.prst}
                    type="button"
                    role="menuitem"
                    data-shape-preset={preset.prst}
                    title={presetLabel}
                    aria-label={presetLabel}
                    aria-pressed={activePrst === preset.prst}
                    onClick={() => onPick(preset.prst)}
                    className={`flex h-7 w-7 items-center justify-center rounded border transition-colors ${
                      activePrst === preset.prst
                        ? 'border-blue-600 bg-blue-50 dark:bg-blue-950'
                        : 'border-gray-300 hover:bg-gray-100 dark:border-gray-600 dark:hover:bg-gray-800'
                    }`}
                  >
                    <svg viewBox="0 0 32 24" width="24" height="18" aria-hidden="true">
                      <path
                        d={shapePathD(resolvePresetGeometry(preset.prst), 32, 24)}
                        fill="currentColor"
                        className="text-gray-500 dark:text-gray-300"
                      />
                    </svg>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-1 flex items-center justify-end gap-1 border-t border-gray-200 pt-1 dark:border-gray-700">
        {drawing && onOpenPanel && moreLabel ? (
          <button
            type="button"
            onClick={onOpenPanel}
            className="rounded-md border border-gray-300 px-2 py-1 text-[11px] text-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800"
          >
            {moreLabel}
          </button>
        ) : null}
        <button
          type="button"
          onClick={onClose}
          className="rounded-md px-2 py-1 text-[11px] text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800"
        >
          {closeLabel}
        </button>
      </div>
    </div>
  );
}

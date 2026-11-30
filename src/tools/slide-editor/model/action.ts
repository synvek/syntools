import type { SlideElement } from './types';

/**
 * M2-6：单击动作。
 *
 * 统一表示「点一下元素发生什么」，导出口径按类型区分：
 * - `url` → `a:hlinkClick` + 外部 hyperlink 关系（PowerPoint / 自家放映都能打开）；
 * - `slide` → `a:hlinkClick action="ppaction://hlinksldjump"` + 内部 slide 关系（真正可跳）；
 * - `first`/`last`/`next`/`prev` → `ppaction://hlinkshowjump?jump=…`，不需要关系；
 * - `playMedia` → 只有自家放映能播，导出侧无法在不写 `p:timing` 的前提下生效，报告里说明。
 */
export type ElementAction =
  | { type: 'url'; url: string }
  | { type: 'slide'; slideId: string }
  | { type: 'first' }
  | { type: 'last' }
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'playMedia'; mediaId: string };

export type ElementActionType = ElementAction['type'];

/** 属性面板下拉的选项顺序（'none' 表示清除动作，不属于模型） */
export const ELEMENT_ACTION_TYPES: readonly (ElementActionType | 'none')[] = [
  'none',
  'url',
  'slide',
  'first',
  'prev',
  'next',
  'last',
  'playMedia',
];

/** 能解析出动作的最小字段集：新字段优先，旧字段兜底 */
export interface ActionSource {
  action?: ElementAction;
  hyperlink?: string;
  linkToSlideId?: string;
}

/**
 * 元素的**有效**动作。
 *
 * `hyperlink` / `linkToSlideId` 是 M2-6 之前的表示（外部 URL / 摘要页内部跳转），
 * 模板与旧 `.sld` 都还在用，因此这里必须继续认：
 * `action` > `linkToSlideId` > `hyperlink`。
 */
export function actionOf(element: ActionSource | undefined): ElementAction | undefined {
  if (!element) return undefined;
  if (element.action) return element.action;
  if (element.linkToSlideId) return { type: 'slide', slideId: element.linkToSlideId };
  const url = element.hyperlink?.trim();
  return url ? { type: 'url', url } : undefined;
}

/**
 * 写入动作时同时清掉两个旧字段。
 *
 * 否则「把跳转改成无」会立刻被旧的 `linkToSlideId` 生效回来，UI 看起来像没响应。
 */
export function actionPatch(action: ElementAction | undefined): Partial<ActionSource> {
  return { action, hyperlink: undefined, linkToSlideId: undefined };
}

/** 动作类型的稳定键（用于 i18n 与测试，避免各处手写字符串） */
export function actionTypeOf(element: ActionSource | undefined): ElementActionType | 'none' {
  return actionOf(element)?.type ?? 'none';
}

/** 统计某类动作的数量（含组内元素），导出报告用 */
export function countElementActions(
  elements: readonly SlideElement[],
  type: ElementActionType,
): number {
  let count = 0;
  const walk = (list: readonly SlideElement[]) => {
    for (const element of list) {
      if (actionOf(element)?.type === type) count += 1;
      if (element.type === 'group') walk(element.children);
    }
  };
  walk(elements);
  return count;
}

import type { TFunction } from 'i18next';
import { INSERT_CHART_TYPES } from '../../drawing/chartCatalog';
import { ICON_CATEGORIES, SLIDE_ICONS, iconSvg } from '../../drawing/icons';
import { SHAPE_GROUPS, SHAPE_PRESETS } from '../../drawing/shapeCatalog';
import type {
  InsertPanelChart,
  InsertPanelIcon,
  InsertPanelLabels,
  InsertPanelShape,
  InsertPanelShapeGroup,
} from './InsertPanel';

/**
 * Builds the shared insert panel's display data from one tool's i18n namespace.
 *
 * Shape groups/presets, chart types and the icon catalogue are the single shared lists; only the
 * translated captions come from `tools.<tool>.*`, which every tool registers through
 * `registerInsertPanelStrings`.
 */
export interface InsertPanelData {
  labels: InsertPanelLabels;
  shapeGroups: InsertPanelShapeGroup[];
  shapes: InsertPanelShape[];
  charts: InsertPanelChart[];
  icons: { categories: string[]; items: InsertPanelIcon[] };
}

export interface BuildInsertPanelDataOptions {
  /** Restrict / reorder the chart list; defaults to the nine shared chart types */
  chartIds?: readonly string[];
}

export function buildInsertPanelData(
  t: TFunction,
  tool: string,
  options: BuildInsertPanelDataOptions = {},
): InsertPanelData {
  const key = (name: string) => t(`tools.${tool}.${name}`);
  const charts: InsertPanelChart[] = INSERT_CHART_TYPES.filter(
    (item) => !options.chartIds || options.chartIds.includes(item.id),
  ).map((item) => ({ id: item.id, label: key(item.labelKey) }));

  return {
    labels: {
      title: key('insertPanelTitle'),
      close: key('insertPanelClose'),
      tabs: {
        shape: key('insertPanelShape'),
        chart: key('insertPanelChart'),
        icon: key('insertPanelIcon'),
        formula: key('insertPanelFormula'),
      },
      shapeSearch: key('shapeSearch'),
      shapeSearchEmpty: key('shapeSearchEmpty'),
      iconSearch: key('iconSearch'),
      formulaLabel: key('formulaLabel'),
      formulaHint: key('formulaHint'),
      insertChart: key('insertChartAction'),
      insertFormula: key('insertFormulaAction'),
    },
    shapeGroups: SHAPE_GROUPS.map((group) => ({ id: group.id, label: key(group.labelKey) })),
    shapes: SHAPE_PRESETS.map((preset) => ({
      prst: preset.prst,
      label: key(preset.labelKey),
      group: preset.group,
    })),
    charts,
    icons: {
      categories: [...ICON_CATEGORIES],
      items: SLIDE_ICONS.map((icon) => ({
        id: icon.id,
        label: icon.label,
        category: icon.category,
        svg: iconSvg(icon),
      })),
    },
  };
}

/** Labels for the shared panel's inline / block formula toggle (rich text supports both) */
export function richTextFormulaDisplays(t: TFunction): { id: 'inline' | 'block'; label: string }[] {
  return [
    { id: 'inline', label: t('tools.richText.mathInline') },
    { id: 'block', label: t('tools.richText.mathBlock') },
  ];
}

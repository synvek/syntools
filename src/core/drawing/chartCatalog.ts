/**
 * Chart types offered by the shared insert panel where no per-editor model exists yet.
 *
 * Same ids/labels as the slide editor's chart model so the panel can reuse the shared copy table.
 */
export type InsertChartType =
  | 'bar'
  | 'barStacked'
  | 'barPercent'
  | 'line'
  | 'area'
  | 'pie'
  | 'doughnut'
  | 'scatter'
  | 'radar'
  | 'combo';

export const INSERT_CHART_TYPES: { id: InsertChartType; labelKey: string }[] = [
  { id: 'bar', labelKey: 'chartBar' },
  { id: 'barStacked', labelKey: 'chartBarStacked' },
  { id: 'barPercent', labelKey: 'chartBarPercent' },
  { id: 'line', labelKey: 'chartLine' },
  { id: 'area', labelKey: 'chartArea' },
  { id: 'pie', labelKey: 'chartPie' },
  { id: 'doughnut', labelKey: 'chartDoughnut' },
  { id: 'scatter', labelKey: 'chartScatter' },
  { id: 'radar', labelKey: 'chartRadar' },
  { id: 'combo', labelKey: 'chartCombo' },
];

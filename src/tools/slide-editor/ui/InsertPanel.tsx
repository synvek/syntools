import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { buildInsertPanelData } from '@/core/components/insert/insertConfig';
import {
  InsertPanel as SharedInsertPanel,
  type InsertPanelTab,
} from '@/core/components/insert/InsertPanel';
import { resolvePresetGeometry } from '../../../core/drawing/shapeDefs';
import { CHART_TYPES, themePalette } from '../model/chart';
import { createChartElement, createFormulaElement, createIconElement } from '../model/factory';
import { useSlideStore } from '../store';

/**
 * Slide editor adapter for the shared insert panel (shape / chart / icon / formula).
 *
 * All layout and interaction live in `core/components/insert/InsertPanel.tsx`; this wrapper only
 * turns the selected tab / shape / chart / icon / latex into slide-store mutations so undo/redo and
 * export stay authoritative.
 */

export type { InsertPanelTab };

export function InsertPanel({
  initialTab = 'shape',
  onClose,
}: {
  initialTab?: InsertPanelTab;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const doc = useSlideStore((s) => s.doc);
  const addElement = useSlideStore((s) => s.addElement);
  const setDrawShapeGeom = useSlideStore((s) => s.setDrawShapeGeom);
  const data = useMemo(
    () => buildInsertPanelData(t, 'slide', { chartIds: CHART_TYPES.map((item) => item.id) }),
    [t],
  );

  return (
    <SharedInsertPanel
      {...data}
      initialTab={initialTab}
      onInsertShape={(prst) => {
        // Shape library is pick-then-draw: the canvas decides position and size.
        setDrawShapeGeom(resolvePresetGeometry(prst));
        onClose();
      }}
      onInsertChart={(chartId) => {
        const type = CHART_TYPES.find((item) => item.id === chartId)?.id ?? 'bar';
        addElement(createChartElement(doc, type, themePalette(doc.theme.colors)));
        onClose();
      }}
      onInsertIcon={(iconId) => {
        addElement(createIconElement(doc, iconId));
        onClose();
      }}
      onInsertFormula={(latex) => {
        addElement(createFormulaElement(doc, latex.trim() || 'E = mc^2'));
        onClose();
      }}
      onClose={onClose}
    />
  );
}

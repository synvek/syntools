import JSZip from 'jszip';
import type { ChartElement } from '../model/types';
import { addChartElement, fixChartXml } from './exportPptxgen';
import type { PptxPresentation } from './pptxgenTypes';

/**
 * Native chart parts for the hand-written channel.
 *
 * `write.ts` controls every DrawingML byte but has no chart writer; pptxgenjs' `addChart` already
 * produces a PowerPoint-editable `ppt/charts/chartN.xml` plus the embedded workbook it points at
 * (`c:externalData`). So a throwaway presentation is used as a **chart XML generator only**:
 *
 * - every chart of the real document is added to one scratch slide,
 * - the chart parts, their `.rels` and the `Microsoft_Excel_WorksheetN.xlsx` bytes are extracted,
 * - `export.ts` renumbers them into `ppt/charts/chart1..N.xml` + `ppt/embeddings/...` of the real
 *   package and wires the slide relationship (`<c:chart r:id>`).
 *
 * Fail-safe: any failure (pptxgenjs unavailable, invalid data, part missing) returns no parts at all;
 * the caller then keeps the gray "Chart: bar" fallback and reports the loss.
 */

export interface ChartPartSource {
  /** Element id — `chartRelKey(id)` is how `write.ts` looks the rId up */
  id: string;
  element: ChartElement;
}

export interface ChartPart {
  id: string;
  /** `ppt/charts/chartN.xml` body (references the workbook through `rId1`) */
  xml: string;
  /** `Microsoft_Excel_WorksheetN.xlsx` bytes */
  workbook: Uint8Array;
}

const CHART_PART = /^ppt\/charts\/chart(\d+)\.xml$/;
const WORKBOOK_TARGET = /Microsoft_Excel_Worksheet(\d+)\.xlsx/;

/** Charts with no series produce no part, so callers must filter them out before calling */
export async function buildChartParts(sources: readonly ChartPartSource[]): Promise<ChartPart[]> {
  if (sources.length === 0) return [];
  try {
    // Dynamic import: same split chunk as the pptxgen channel, only paid for when a chart exists
    const { default: PptxGenJS } = await import('pptxgenjs');
    const pres = new PptxGenJS() as unknown as PptxPresentation;
    pres.defineLayout({ name: 'SYNTOOLS_CHART', width: 10, height: 7.5 });
    pres.layout = 'SYNTOOLS_CHART';
    const slide = pres.addSlide();
    for (const source of sources) addChartElement(slide, source.element);

    const output = await pres.write({ outputType: 'uint8array', compression: true });
    if (!(output instanceof Uint8Array)) return [];
    const zip = await JSZip.loadAsync(output);

    // pptxgenjs numbers chart parts with a module-global counter, so ids are not guaranteed to start at
    // 1; sorting numerically still reproduces the `addChart` call order.
    const chartIds = Object.keys(zip.files)
      .map((path) => CHART_PART.exec(path)?.[1])
      .filter((value): value is string => Boolean(value))
      .map(Number)
      .sort((a, b) => a - b);
    if (chartIds.length !== sources.length) return [];

    const parts: ChartPart[] = [];
    for (const [index, chartId] of chartIds.entries()) {
      const xml = await zip.file(`ppt/charts/chart${chartId}.xml`)?.async('string');
      const rels = await zip.file(`ppt/charts/_rels/chart${chartId}.xml.rels`)?.async('string');
      const workbookId = rels?.match(WORKBOOK_TARGET)?.[1];
      const workbook = workbookId
        ? await zip
            .file(`ppt/embeddings/Microsoft_Excel_Worksheet${workbookId}.xlsx`)
            ?.async('uint8array')
        : undefined;
      // A chart part without its workbook is unusable (PowerPoint reports "chart data missing")
      if (!xml || !workbook) return [];
      // Same schema repairs the pptxgen channel applies (missing c:grouping, extra c:axId, ser order),
      // plus the model-dependent restores (默认配色 / 轴字号) that keep the source look
      parts.push({
        id: sources[index].id,
        xml: fixChartXml(xml, sources[index].element),
        workbook,
      });
    }
    return parts;
  } catch {
    return [];
  }
}

import { describe, expect, it } from 'vitest';
import { fixChartXml } from './exportPptxgen';

/**
 * pptxgenjs 3.12 生成的 `c:chartSpace` 有几处不合 `dml-chart.xsd`（PowerPoint 打开会"修复"整包）。
 * 手写通道与 pptxgen 通道共用这一份修补（`chartParts.ts` / `postProcess`），所以两边都要能过。
 */

describe('pptxgenjs 图表 XML 修补', () => {
  it('面积图序列去掉 CT_AreaSer 不存在的 c:invertIfNegative', () => {
    const xml =
      '<c:chartSpace><c:areaChart><c:ser><c:spPr/><c:invertIfNegative val="0"/><c:val/></c:ser></c:areaChart></c:chartSpace>';
    expect(fixChartXml(xml)).not.toContain('invertIfNegative');
  });

  it('散点图的 c:valAx 去掉分类轴专有的 c:auto / c:lblAlgn / c:noMultiLvlLbl', () => {
    const xml =
      '<c:valAx><c:axId val="1"/><c:crossAx val="2"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:noMultiLvlLbl val="1"/></c:valAx>';
    const fixed = fixChartXml(xml);
    expect(fixed).not.toContain('<c:auto');
    expect(fixed).not.toContain('lblAlgn');
    expect(fixed).not.toContain('noMultiLvlLbl');
    // 合法部分原样保留
    expect(fixed).toContain('<c:crosses val="autoZero"/>');
  });

  it('折线图补 c:grouping，并把 c:marker 排到 c:dLbls 之前', () => {
    const xml =
      '<c:lineChart><c:ser><c:spPr/><c:dLbls></c:dLbls><c:marker><c:symbol val="circle"/></c:marker><c:cat></c:cat><c:val></c:val></c:ser></c:lineChart>';
    const fixed = fixChartXml(xml);
    expect(fixed).toContain('<c:grouping val="standard"/>');
    expect(fixed.indexOf('<c:marker>')).toBeLessThan(fixed.indexOf('<c:dLbls>'));
  });

  it('绘图区第三个 c:axId 被删掉，只剩两个', () => {
    const xml =
      '<c:barChart><c:ser/><c:axId val="1"/><c:axId val="2"/><c:axId val="3"/></c:barChart>';
    expect(fixChartXml(xml).match(/<c:axId/g)).toHaveLength(2);
  });

  it('合规的图表 XML 保持原样', () => {
    const xml =
      '<c:chartSpace><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:axId val="1"/><c:axId val="2"/></c:barChart></c:chartSpace>';
    expect(fixChartXml(xml)).toBe(xml);
  });
});

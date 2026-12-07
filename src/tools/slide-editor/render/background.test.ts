import { describe, expect, it } from 'vitest';
import type { SlideBackground } from '../model/types';
import { backgroundFillProps } from './background';

/**
 * 页面背景 → Konva 填充参数。
 *
 * 重点是图片背景：`p:bgPr/a:blipFill` 在导入侧还原成 `ImageFill` 之后，四个渲染点
 * （画布 / 缩略图 / 放映 / 光栅导出）都要把它铺满整页，而不是退回纯色。
 */

const image = { naturalWidth: 200, naturalHeight: 100 } as HTMLImageElement;

describe('backgroundFillProps：图片背景', () => {
  const bg: SlideBackground = { type: 'image', mediaId: 'm1', mode: 'stretch' };

  it('位图未解码时退回兜底色，页面不会变透明', () => {
    expect(backgroundFillProps(bg, 1280, 720, '#F5F5F5')).toEqual({ fill: '#F5F5F5' });
  });

  it('解码后按 a:stretch 的语义拉伸铺满页面', () => {
    const props = backgroundFillProps(bg, 1280, 720, '#F5F5F5', image);
    expect(props.fillPatternImage).toBe(image);
    expect(props.fillPatternRepeat).toBe('no-repeat');
    // 1280/200 = 6.4，720/100 = 7.2 —— 一个瓦片正好覆盖整页
    expect(props.fillPatternScale).toEqual({ x: 6.4, y: 7.2 });
    expect(props.fillPriority).toBe('pattern');
  });
});

describe('backgroundFillProps：纯色 / 渐变', () => {
  it('字符串背景按纯色处理（旧数据兼容）', () => {
    expect(backgroundFillProps('#112233', 1280, 720)).toEqual({ fill: '#112233' });
  });

  it('三色标渐变输出成 Konva 的 start/stop 序列', () => {
    const props = backgroundFillProps(
      {
        type: 'gradient',
        angle: 45,
        stops: [
          { offset: 0, color: '#EAF2FB' },
          { offset: 0.5, color: '#C9DCF0' },
          { offset: 1, color: '#9DB9D6' },
        ],
      },
      1280,
      720,
    );
    expect(props.fillLinearGradientColorStops).toEqual([
      0,
      '#EAF2FB',
      0.5,
      '#C9DCF0',
      1,
      '#9DB9D6',
    ]);
    expect(props.fillLinearGradientStartPoint).toBeDefined();
    expect(props.fillLinearGradientEndPoint).toBeDefined();
  });
});

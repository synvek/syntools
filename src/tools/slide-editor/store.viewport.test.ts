import { beforeEach, describe, expect, it } from 'vitest';
import { createDoc } from './model/factory';
import { useSlideStore } from './store';

/**
 * 视口平移边界：页面不可能被滚轮 / 拖动推出画布，缩小到整页可见时自动回到居中。
 * 这些规则挂在 store 上，因为滚轮、拖动平移、缩放锚点都只经过 setViewport / setScale。
 */

function reset(): void {
  useSlideStore.setState({
    doc: createDoc('viewport'),
    slideIndex: 0,
    selection: [],
    viewport: { scale: 1, width: 1000, height: 700, panX: 0, panY: 0 },
  });
}

/** 页面在 100% 下相对 1000×700 视口的最大滚动距离（负数） */
function panLimit() {
  const { doc } = useSlideStore.getState();
  return { panX: 1000 - doc.width, panY: 700 - doc.height };
}

describe('视口平移边界', () => {
  beforeEach(reset);

  it('平移被夹在页面边缘之间，正向平移直接归零', () => {
    useSlideStore.getState().setViewport({ panX: 800, panY: 500 });
    expect(useSlideStore.getState().viewport).toMatchObject({ panX: 0, panY: 0 });

    useSlideStore.getState().setViewport({ panX: -5000, panY: -5000 });
    expect(useSlideStore.getState().viewport).toMatchObject(panLimit());
  });

  it('缩小到整页可见时旧的平移被清掉，页面回到居中', () => {
    useSlideStore.getState().setScale(2);
    useSlideStore.getState().setViewport({ panX: -300, panY: -300 });
    expect(useSlideStore.getState().viewport.panY).toBe(-300);

    useSlideStore.getState().setScale(0.5);
    expect(useSlideStore.getState().viewport).toMatchObject({ scale: 0.5, panX: 0, panY: 0 });
  });

  it('打开新文档时重新适配并清掉平移，不会带着上一份文档的偏移', () => {
    useSlideStore.getState().setScale(2);
    useSlideStore.getState().setViewport({ panX: -300, panY: -300 });

    useSlideStore.getState().loadDoc(createDoc('next'));
    expect(useSlideStore.getState().viewport).toMatchObject({ scale: 0, panX: 0, panY: 0 });
  });
});

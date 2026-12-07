import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { useSlideStore } from '../store';
import { ZoomControl } from './ZoomControl';

/**
 * 状态栏缩放控件：百分比显示、±10% 步进、面板里输入任意百分比 / 重置为 100% / 适应窗口。
 * store 是模块级单例，每个用例先重置视口，避免上一个用例的 pan/scale 泄漏。
 */

beforeEach(() => {
  useSlideStore.setState({
    viewport: { scale: 1, width: 1000, height: 700, panX: 0, panY: 0 },
  });
});

const scaleNow = () => useSlideStore.getState().viewport.scale;

function openPanel() {
  fireEvent.click(screen.getByRole('button', { name: /tools\.slide\.zoomLevel/ }));
}

describe('状态栏缩放控件', () => {
  it('显示当前百分比，并能按 10% 步进放大 / 缩小', () => {
    useSlideStore.setState({
      viewport: { scale: 0.83, width: 1000, height: 700, panX: 0, panY: 0 },
    });
    render(<ZoomControl />);
    expect(screen.getByText('83%')).toBeTruthy();

    fireEvent.click(screen.getByTestId('status-zoom-in'));
    expect(scaleNow()).toBeCloseTo(0.93, 5);

    fireEvent.click(screen.getByTestId('status-zoom-out'));
    expect(scaleNow()).toBeCloseTo(0.83, 5);
  });

  it('到达上下限时对应的按钮禁用', () => {
    useSlideStore.setState({ viewport: { scale: 3, width: 1000, height: 700, panX: 0, panY: 0 } });
    const { unmount } = render(<ZoomControl />);
    expect(screen.getByTestId('status-zoom-in')).toBeDisabled();
    expect(screen.getByTestId('status-zoom-out')).not.toBeDisabled();
    unmount();

    useSlideStore.setState({
      viewport: { scale: 0.1, width: 1000, height: 700, panX: 0, panY: 0 },
    });
    render(<ZoomControl />);
    expect(screen.getByTestId('status-zoom-out')).toBeDisabled();
    expect(screen.getByTestId('status-zoom-in')).not.toBeDisabled();
  });

  it('面板里的"重置为 100%"把任意比例拉回 100%', () => {
    useSlideStore.setState({
      viewport: { scale: 0.42, width: 1000, height: 700, panX: 0, panY: 0 },
    });
    render(<ZoomControl />);
    openPanel();

    fireEvent.click(screen.getByTestId('status-zoom-reset'));
    expect(scaleNow()).toBe(1);
  });

  it('面板里可以输入任意百分比，回车生效并关闭面板', () => {
    render(<ZoomControl />);
    openPanel();

    const input = screen.getByTestId('status-zoom-input');
    fireEvent.change(input, { target: { value: '150' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(scaleNow()).toBeCloseTo(1.5, 5);
    expect(screen.queryByTestId('status-zoom-input')).toBeNull();
  });

  it('超出 10%–300% 的输入被夹到边界', () => {
    render(<ZoomControl />);
    openPanel();

    const input = screen.getByTestId('status-zoom-input');
    fireEvent.change(input, { target: { value: '900' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(scaleNow()).toBe(3);
  });

  it('"适应窗口"把 scale 归零交给画布重新适配，并清掉平移', () => {
    useSlideStore.setState({
      viewport: { scale: 2, width: 1000, height: 700, panX: 120, panY: -40 },
    });
    render(<ZoomControl />);
    openPanel();

    fireEvent.click(screen.getByTestId('status-zoom-fit'));
    expect(useSlideStore.getState().viewport).toMatchObject({ scale: 0, panX: 0, panY: 0 });
  });
});

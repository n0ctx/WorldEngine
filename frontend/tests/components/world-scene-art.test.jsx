import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import WorldSceneArt from '../../src/components/ui/WorldSceneArt.jsx';

it('同一角的横竖刻度能独立更新，不会争用同一个 React key', () => {
  const errors = vi.spyOn(console, 'error');
  try {
    const { container, rerender } = render(<WorldSceneArt name="海岛" />);
    rerender(<WorldSceneArt name="古城" />);
    expect(container.querySelectorAll('g > rect[x="8"][y="8"]')).toHaveLength(2);
    expect(errors.mock.calls.filter(([message]) => String(message).includes('same key'))).toEqual([]);
  } finally {
    errors.mockRestore();
  }
});

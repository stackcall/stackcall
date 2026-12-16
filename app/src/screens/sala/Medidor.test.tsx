import { act, render } from '@testing-library/react';
import { Medidor } from './Sala';

test('samples speech at a steady rate regardless of refresh rate and stops when hidden', () => {
  vi.useFakeTimers();
  try {
    const nivel = vi.fn(() => 0.5);
    const person = { speaking: true, nivel, level: 0 };
    const { container, rerender } = render(<Medidor ativo person={person} />);
    act(() => vi.advanceTimersByTime(1000));
    expect(container.querySelectorAll('[data-aceso]')).toHaveLength(4);
    expect(nivel.mock.calls.length).toBeLessThanOrEqual(21);
    expect(nivel.mock.calls.length).toBeGreaterThanOrEqual(15);
    rerender(<Medidor ativo={false} person={person} />);
    nivel.mockClear();
    act(() => vi.advanceTimersByTime(1000));
    expect(nivel).not.toHaveBeenCalled();
    expect(container.querySelectorAll('[data-aceso]')).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

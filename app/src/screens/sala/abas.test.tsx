import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../../App';

// Room tabs (Radix Tabs): arrows move between tabs and each tab is tied to its panel.

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 64,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, start: index * 64, key: index })),
    scrollToIndex: () => undefined,
    measureElement: () => undefined,
  }),
}));

beforeEach(() => {
  localStorage.clear();
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  Element.prototype.scrollIntoView = vi.fn();
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
});

test('the side tabs move with the arrows, keep one Tab stop and label their panel', async () => {
  history.replaceState(null, '', '/?demo=1');
  render(<App />);
  const conversa = await screen.findByRole('tab', { name: /^Conversa/ });
  const pessoas = screen.getByRole('tab', { name: /^Pessoas/ });
  expect(conversa).toHaveAttribute('aria-selected', 'true');
  expect(pessoas).toHaveAttribute('tabindex', '-1');
  expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', conversa.id);

  conversa.focus();
  await userEvent.keyboard('{ArrowRight}');
  expect(pessoas).toHaveFocus();
  expect(pessoas).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', pessoas.id);
  expect(conversa).toHaveAttribute('aria-controls');
});

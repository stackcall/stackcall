import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ChatMessage } from '../../room/model';
import { Conversa, useNovas } from './Sala';

// The chat follows new messages only from the bottom; reading the history, "N novas" waits.

const rolar = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 64,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, start: index * 64, key: index })),
    scrollToIndex: rolar,
    measureElement: () => undefined,
  }),
}));

const msg = (n: number, mine = false): ChatMessage => ({ id: `m${n}`, who: mine ? 'Eu' : 'Ju', hora: '21:00', text: `oi ${n}`, mine });
const lista = () => screen.getByRole('log');
const posicao = (scrollTop: number) => {
  Object.defineProperties(lista(), {
    scrollHeight: { value: 1000, configurable: true }, clientHeight: { value: 300, configurable: true },
    scrollTop: { value: scrollTop, configurable: true, writable: true },
  });
  fireEvent.scroll(lista());
};

beforeEach(() => rolar.mockClear());

test('at the bottom, a new message scrolls; reading above, it waits behind "N novas"', async () => {
  let chat = [msg(1), msg(2)];
  const { rerender } = render(<Conversa sala="CS" chat={chat} onSend={() => undefined} />);
  expect(rolar).toHaveBeenLastCalledWith(1, { align: 'end' });

  posicao(100); // reading the history
  rolar.mockClear();
  chat = [...chat, msg(3), msg(4)];
  rerender(<Conversa sala="CS" chat={chat} onSend={() => undefined} />);
  expect(rolar).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: '2 novas' }));
  expect(rolar).toHaveBeenLastCalledWith(3, { align: 'end' });
  expect(screen.queryByRole('button', { name: /novas?/ })).toBeNull();
});

test('my own message always scrolls, and reaching the bottom clears the count', () => {
  let chat = [msg(1)];
  const { rerender } = render(<Conversa sala="CS" chat={chat} onSend={() => undefined} />);
  posicao(0);
  chat = [...chat, msg(2)];
  rerender(<Conversa sala="CS" chat={chat} onSend={() => undefined} />);
  expect(screen.getByRole('button', { name: '1 nova' })).toBeInTheDocument();
  posicao(690); // 1000 - 690 - 300 = 10 px from the bottom
  expect(screen.queryByRole('button', { name: /nova/ })).toBeNull();

  posicao(0);
  rolar.mockClear();
  chat = [...chat, msg(3, true)];
  rerender(<Conversa sala="CS" chat={chat} onSend={() => undefined} />);
  expect(rolar).toHaveBeenLastCalledWith(2, { align: 'end' });
});

test('the Conversa tab counts what arrived while it was closed, and opening it clears the count', () => {
  const { result, rerender } = renderHook(({ total, aberta }) => useNovas(total, aberta), { initialProps: { total: 5, aberta: false } });
  expect(result.current).toBe(0); // what was there before does not count
  rerender({ total: 7, aberta: false });
  expect(result.current).toBe(2);
  rerender({ total: 7, aberta: true });
  expect(result.current).toBe(0);
  rerender({ total: 8, aberta: true });
  rerender({ total: 8, aberta: false });
  expect(result.current).toBe(0);
  rerender({ total: 9, aberta: false });
  expect(result.current).toBe(1);
});

test('links in a message open safely and my own message is marked "você"', () => {
  render(<Conversa sala="CS" chat={[
    { id: 'a', who: 'Ju', hora: '21:00', text: 'olha https://fivestack.gg/p/1. e javascript:alert(1)', mine: false },
    { id: 'b', who: 'Eu', hora: '21:01', text: 'boa', mine: true },
  ]} onSend={() => undefined} />);
  const link = screen.getByRole('link', { name: 'https://fivestack.gg/p/1' });
  expect(link).toHaveAttribute('href', 'https://fivestack.gg/p/1');
  expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  expect(link).toHaveAttribute('target', '_blank');
  expect(screen.getAllByRole('link')).toHaveLength(1);
  expect(screen.getAllByText('você')).toHaveLength(1);
});

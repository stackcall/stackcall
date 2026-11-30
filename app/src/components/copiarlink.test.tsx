import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CopiarLinkApp } from './CopiarLinkApp';
import { LINK_BAIXAR, LINK_VERSOES, linkNotas } from '../lib/ajuda';

test('the links point to the releases page, the full list and the tag of each version', () => {
  expect(LINK_BAIXAR).toBe('https://github.com/stackcall/releases/releases/latest');
  expect(LINK_VERSOES).toBe('https://github.com/stackcall/releases/releases');
  expect(linkNotas('0.10.0')).toBe('https://github.com/stackcall/releases/releases/tag/v0.10.0');
  expect(linkNotas('v0.9.0')).toBe('https://github.com/stackcall/releases/releases/tag/v0.9.0');
});

test('"Copiar link para baixar o app" copies the releases page and says so', async () => {
  const escrever = vi.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: escrever } });
  render(<CopiarLinkApp />);
  await userEvent.click(screen.getByRole('button', { name: 'Copiar link para baixar o app' }));
  expect(escrever).toHaveBeenCalledWith(LINK_BAIXAR);
  expect(screen.getByRole('button', { name: 'Link copiado' })).toBeInTheDocument();
});

test('a refused clipboard shows the link to copy by hand', async () => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('não'); } } });
  render(<CopiarLinkApp />);
  await userEvent.click(screen.getByRole('button', { name: 'Copiar link para baixar o app' }));
  expect(screen.getByLabelText('Link para baixar o app')).toHaveValue(LINK_BAIXAR);
});

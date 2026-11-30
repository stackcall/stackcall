import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PaginaAjuda } from './Ajuda';

let web = false;
vi.mock('../../lib/ambiente', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/ambiente')>()),
  ambiente: () => (web ? 'web' : 'demo'),
}));
beforeEach(() => {
  web = false;
});

test('in the browser, app-only tasks say so and link the download page', () => {
  web = true;
  render(<PaginaAjuda visiveis={['voz', 'seguranca', 'sobre']} onAbrir={() => undefined} />);
  const replay = screen.getByRole('region', { name: 'Replay e clipes' });
  expect(replay).toHaveTextContent('só existem no app do Windows');
  expect(within(replay).getByRole('link', { name: 'Baixar o app para Windows' })).toHaveAttribute('href', 'https://github.com/stackcall/releases/releases/latest');
  // The Clipes page is not visible on the web: no button to it.
  expect(within(replay).queryByRole('button')).toBeNull();
  // Sobre shows on the web, but the GPU test is app-only.
  expect(within(screen.getByRole('region', { name: 'Transmitir a sua tela' })).queryByRole('button', { name: 'Testar a placa' })).toBeNull();
});

test('a task button opens its settings page', async () => {
  const onAbrir = vi.fn();
  render(<PaginaAjuda visiveis={['seguranca', 'sobre']} onAbrir={onAbrir} />);
  await userEvent.click(within(screen.getByRole('region', { name: 'Transmitir a sua tela' })).getByRole('button', { name: 'Testar a placa' }));
  expect(onAbrir).toHaveBeenCalledWith('sobre');
});

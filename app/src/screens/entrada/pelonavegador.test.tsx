import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { servidorFalso } from '../../lib/falso';
import { Entrada } from '../Entrada';

let celular = false;
vi.mock('../../lib/ambiente', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/ambiente')>()),
  naWeb: () => true,
  ehCelular: () => celular,
}));
beforeEach(() => {
  celular = false;
  localStorage.clear();
});

const abrir = () => render(<Entrada link={{ servidor: 'https://galera.test', codigo: 'abcdef1234', aparelho: false }}
  servidorDe={() => servidorFalso('https://galera.test')} onLink={() => undefined} onEntrou={() => undefined} onConfig={() => undefined} />);

test('web invite: says the browser streams without game audio, copies the link for the app, links the download', async () => {
  const escrever = vi.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: escrever } });
  abrir();
  expect(await screen.findByText('Pelo navegador você fala, assiste e transmite a tela (sem o som do jogo).')).toBeInTheDocument();
  expect(screen.getByText('Já usa o app no Windows? Abra o app e cole este link.')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Copiar o link' }));
  expect(escrever).toHaveBeenCalledWith('https://galera.test/c/abcdef1234');
  expect(screen.getByRole('link', { name: 'Baixar o app para Windows' })).toHaveAttribute('href', 'https://github.com/stackcall/releases/releases/latest');
});

test('phone invite: talks and watches, no download', async () => {
  celular = true;
  abrir();
  expect(await screen.findByText('Pelo celular você fala e assiste às telas da galera.')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Baixar o app para Windows' })).toBeNull();
});

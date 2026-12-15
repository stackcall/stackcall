import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../lib/servidor';
import { servidorFalso } from '../lib/falso';
import { PaginaAparelhos } from './config/Aparelhos';

// Configurações › Aparelhos against the fake server (porteiro contract: GET/DELETE /api/eu/aparelhos).

const linha = (nome: RegExp) => screen.getAllByRole('listitem').find((li) => nome.test(li.textContent ?? ''))!;

afterEach(() => vi.useRealTimers());

test('lists my devices, marks this one and gives it no Remover', async () => {
  // Mid-afternoon, so "3 h ago" stays on the same day whatever time CI runs.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 14, 15, 0));
  render(<PaginaAparelhos servidor={servidorFalso()} />);
  expect(await screen.findByText('PC do quarto')).toBeInTheDocument();
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(within(linha(/PC do quarto/)).getByText('este aparelho')).toBeInTheDocument();
  expect(within(linha(/PC do quarto/)).queryByRole('button')).toBeNull();
  expect(within(linha(/iPhone/)).getByText(/Último uso: há 3 h/)).toBeInTheDocument();
});

test('Remover asks first; Cancelar keeps it, Confirmar takes it out of the list', async () => {
  render(<PaginaAparelhos servidor={servidorFalso()} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Remover iPhone (Safari)' }));
  expect(screen.getByText(/Uma chamada aberta nele pode continuar até sair da sala/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(screen.getByText('iPhone (Safari)')).toBeInTheDocument();

  await userEvent.click(screen.getByRole('button', { name: 'Remover iPhone (Safari)' }));
  await userEvent.click(screen.getByRole('button', { name: 'Confirmar remoção' }));
  expect(await screen.findByRole('status')).toHaveTextContent('iPhone (Safari) saiu da sua conta.');
  expect(screen.queryByText('iPhone (Safari)')).toBeNull();
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
});

test('a server error says so and offers to try again', async () => {
  const servidor = servidorFalso();
  const aparelhos = vi.spyOn(servidor, 'aparelhos').mockRejectedValueOnce(new ApiError(503, 'Servidor ocupado.'));
  render(<PaginaAparelhos servidor={servidor} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Não deu para ler ou remover o aparelho. Servidor ocupado.');
  await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
  expect(await screen.findByText('PC do quarto')).toBeInTheDocument();
  expect(aparelhos).toHaveBeenCalledTimes(2);
});

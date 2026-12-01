import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CriarComunidade, motivoSemCriar } from './CriarComunidade';
import { ApiError, type Comunidade } from '../lib/servidor';

const nova: Comunidade = { id: 'cs', nome: 'CS', papel: 'dono', convidadoAte: null, padrao: false, emCall: false, membrosConvidam: false };

test('creates with the typed name and hands the new community over', async () => {
  const criar = vi.fn(async () => nova);
  const onCriada = vi.fn();
  render(<CriarComunidade criacao={{ permitido: true, usados: 1, limite: 3 }} criar={criar} onCriada={onCriada} />);
  expect(screen.getByText('1/3')).toBeInTheDocument();
  await userEvent.type(screen.getByLabelText('Nome da comunidade'), ' CS ');
  await userEvent.click(screen.getByRole('button', { name: 'Criar comunidade' }));
  expect(criar).toHaveBeenCalledWith('CS');
  expect(onCriada).toHaveBeenCalledWith(nova);
});

test('a full quota or the admins-only policy says why, and the button stays off', () => {
  render(<CriarComunidade criacao={{ permitido: true, usados: 3, limite: 3 }} criar={vi.fn()} onCriada={vi.fn()} />);
  expect(screen.getByText(/já é dono de 3 de 3 comunidades/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Criar comunidade' })).toBeDisabled();
  expect(motivoSemCriar({ permitido: false, usados: 0, limite: 3 })).toMatch(/só o dono e os admins da instância/);
});

test('403 and 409 from the porteiro become clear text even when the quota on screen was stale', async () => {
  const criar = vi.fn().mockRejectedValueOnce(new ApiError(409, 'Limite de comunidades atingido')).mockRejectedValueOnce(new ApiError(403, 'x'));
  render(<CriarComunidade criacao={{ permitido: true, usados: 2, limite: 3 }} criar={criar} onCriada={vi.fn()} />);
  await userEvent.type(screen.getByLabelText('Nome da comunidade'), 'CS');
  await userEvent.click(screen.getByRole('button', { name: 'Criar comunidade' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('já é dono de 3 de 3 comunidades');
  await userEvent.click(screen.getByRole('button', { name: 'Criar comunidade' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('só o dono e os admins da instância');
});

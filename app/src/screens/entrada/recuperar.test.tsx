import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { servidorFalso } from '../../lib/falso';
import { codigoRecuperacao } from '../../lib/servidores';
import { Recuperar } from './Recuperar';

const abrir = (codigo = 'rec123456', s = servidorFalso()) => {
  const onEntrou = vi.fn();
  const onSair = vi.fn();
  render(<Recuperar servidor={s} codigo={codigo} onEntrou={onEntrou} onSair={onSair} />);
  return { s, onEntrou, onSair };
};

test('the screen names the account and warns before any button', async () => {
  abrir();
  expect(await screen.findByRole('heading', { name: /Conta de Caio/ })).toBeInTheDocument();
  expect(screen.getByText('Isto troca as formas de entrar desta conta.')).toBeInTheDocument();
});

test('with only a password left, a login is required, then it enters', async () => {
  const { s, onEntrou } = abrir();
  const senha = vi.spyOn(s, 'recuperarSenha');
  await userEvent.click(await screen.findByRole('button', { name: 'Criar uma senha' }));
  await userEvent.type(screen.getByLabelText('Senha nova'), 'frase-do-caio-1');
  await userEvent.click(screen.getByRole('button', { name: 'Criar senha e entrar' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Usuário: use de 3 a 24');
  expect(senha).not.toHaveBeenCalled();
  await userEvent.type(screen.getByLabelText('Usuário'), 'Caio');
  await userEvent.click(screen.getByRole('button', { name: 'Criar senha e entrar' }));
  await waitFor(() => expect(onEntrou).toHaveBeenCalled());
  expect(senha).toHaveBeenCalledWith('rec123456', 'frase-do-caio-1', 'caio');
  expect(onEntrou.mock.calls[0][2]).toMatchObject({ nome: 'Caio', login: 'caio', temSenha: true });
});

test('a used or expired link says so and leads to Entrar', async () => {
  const { onSair } = abrir('vencido');
  expect(await screen.findByRole('alert')).toHaveTextContent('Este link já foi usado ou venceu.');
  await userEvent.click(screen.getByRole('button', { name: 'Ir para Entrar' }));
  expect(onSair).toHaveBeenCalled();
});

test('the code is read from the fragment once and leaves the address bar', () => {
  history.replaceState(null, '', '/app/#recuperar=abcdef123');
  expect(codigoRecuperacao()).toBe('abcdef123');
  expect(location.hash).toBe('');
  expect(codigoRecuperacao()).toBeNull();
});

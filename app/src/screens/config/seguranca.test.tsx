import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { servidorFalso } from '../../lib/falso';
import { paginasVisiveis } from '../../lib/buscaConfig';
import { PaginaSeguranca } from './Seguranca';

let desktop = false;
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({ ...(await importOriginal<object>()), isTauri: () => desktop }));
beforeEach(() => {
  desktop = false;
});

test('creating a login: a taken one says so, a free one shows up', async () => {
  const onEu = vi.fn();
  render(<PaginaSeguranca servidor={servidorFalso()} onEu={onEu} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Criar usuário' }));
  await userEvent.type(screen.getByLabelText('Usuário para entrar'), 'rafa');
  await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Este usuário já existe. Escolha outro.');
  await userEvent.clear(screen.getByLabelText('Usuário para entrar'));
  await userEvent.type(screen.getByLabelText('Usuário para entrar'), 'Bronze');
  await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
  expect(await screen.findByText('@bronze')).toBeInTheDocument();
  expect(onEu).toHaveBeenLastCalledWith(expect.objectContaining({ login: 'bronze' }));
});

test('changing the password asks for the current one; a wrong one is refused', async () => {
  const s = servidorFalso();
  await s.definirSenha('primeira-senha-1');
  render(<PaginaSeguranca servidor={s} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Trocar senha' }));
  const form = screen.getByRole('form', { name: 'Trocar senha' });
  await userEvent.type(within(form).getByLabelText('Senha atual'), 'errada-errada');
  await userEvent.type(within(form).getByLabelText('Senha nova'), 'segunda-senha-2');
  await userEvent.click(within(form).getByRole('button', { name: 'Trocar senha' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('A senha atual não confere.');
  await userEvent.type(within(form).getByLabelText('Senha atual'), 'primeira-senha-1');
  await userEvent.click(within(form).getByRole('button', { name: 'Trocar senha' }));
  expect(await screen.findByText('Senha trocada.')).toBeInTheDocument();
});

test('removing the only way in is explained', async () => {
  const s = servidorFalso();
  await s.registrarPasskey({ id: 'pk-1' }, 'Windows · Chrome');
  render(<PaginaSeguranca servidor={s} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Remover a passkey Windows · Chrome' }));
  await userEvent.click(screen.getByRole('button', { name: 'Confirmar remoção' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Esta é a sua única passkey. Para remover, crie antes um usuário e uma senha');
});

test('the desktop sends passkey creation to the browser', async () => {
  desktop = true;
  render(<PaginaSeguranca servidor={servidorFalso()} />);
  expect(await screen.findByRole('button', { name: 'Criar passkey no navegador' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Adicionar passkey' })).toBeNull();
});

test('a guest has no Segurança page', () => {
  expect(paginasVisiveis(true, false).map((p) => p.id)).toContain('seguranca');
  expect(paginasVisiveis(true, false, true).map((p) => p.id)).not.toContain('seguranca');
});

test('signing out is reachable here (the web has no Servidores page)', async () => {
  const onSair = vi.fn();
  render(<PaginaSeguranca servidor={servidorFalso()} onSair={onSair} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Sair deste aparelho' }));
  expect(onSair).toHaveBeenCalled();
});

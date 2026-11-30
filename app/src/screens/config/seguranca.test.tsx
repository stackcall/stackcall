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

const membro = async () => {
  // The fake's account is the owner; a member is who can delete (the owner must transfer ownership first).
  history.replaceState(null, '', '/?papel=membro');
  onTestFinished(() => history.replaceState(null, '', '/'));
  const s = servidorFalso();
  await s.definirSenha('senha-do-membro-1');
  return s;
};

test('deleting the account warns first, refuses a wrong password, then leaves', async () => {
  const s = await membro();
  const onExcluida = vi.fn();
  render(<PaginaSeguranca servidor={s} onExcluida={onExcluida} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir minha conta…' }));
  expect(screen.getByText(/todos os seus aparelhos são desconectados/)).toHaveTextContent('expiram em até 14 dias');
  await userEvent.type(screen.getByLabelText('Confirme com a sua senha'), 'errada-errada');
  await userEvent.click(screen.getByRole('button', { name: 'Excluir com a senha' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('A confirmação não conferiu.');
  expect(onExcluida).not.toHaveBeenCalled();
  await userEvent.type(screen.getByLabelText('Confirme com a sua senha'), 'senha-do-membro-1');
  await userEvent.click(screen.getByRole('button', { name: 'Excluir com a senha' }));
  await vi.waitFor(() => expect(onExcluida).toHaveBeenCalled());
});

test('the owner is told to transfer ownership first', async () => {
  const s = servidorFalso();
  await s.definirSenha('senha-do-dono-12');
  render(<PaginaSeguranca servidor={s} onExcluida={vi.fn()} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir minha conta…' }));
  await userEvent.type(screen.getByLabelText('Confirme com a sua senha'), 'senha-do-dono-12');
  await userEvent.click(screen.getByRole('button', { name: 'Excluir com a senha' }));
  expect(await screen.findByText('Transfira a posse do servidor antes')).toBeInTheDocument();
  expect(screen.getByText(/porteiro transferir-dono/)).toBeInTheDocument();
});

test('the desktop confirms a passkey deletion in the browser', async () => {
  desktop = true;
  const s = await membro();
  await s.registrarPasskey({ id: 'pk-1' }, 'Windows · Chrome');
  render(<PaginaSeguranca servidor={s} onExcluida={vi.fn()} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir minha conta…' }));
  expect(screen.getByRole('button', { name: 'Confirmar com passkey no navegador' })).toBeInTheDocument();
});

test('"Baixar meus dados" saves the server JSON as a file', async () => {
  const criar = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:dados');
  const clique = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  onTestFinished(() => { criar.mockRestore(); clique.mockRestore(); });
  render(<PaginaSeguranca servidor={servidorFalso()} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Baixar meus dados' }));
  expect(await screen.findByText('Arquivo stackcall-dados.json salvo.')).toBeInTheDocument();
  expect(clique).toHaveBeenCalled();
});

test('Segurança reads as two blocks: how you sign in, and your account here', async () => {
  render(<PaginaSeguranca servidor={servidorFalso()} onSair={vi.fn()} onExcluida={vi.fn()} />);
  const entrar = await screen.findByRole('group', { name: 'Como você entra' });
  expect(within(entrar).getByRole('heading', { name: 'Senha' })).toBeInTheDocument();
  const conta = screen.getByRole('group', { name: 'Sua conta neste servidor' });
  expect(within(conta).getByRole('button', { name: 'Sair deste aparelho' })).not.toHaveClass('text-perigo');
  expect(within(conta).getByRole('button', { name: 'Excluir minha conta…' })).toBeInTheDocument();
});

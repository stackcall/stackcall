import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { servidorFalso } from '../../lib/falso';
import { Entrada } from '../Entrada';

beforeEach(() => localStorage.clear());

function comPasskey() {
  vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {});
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: { create: async () => null, get: async () => null } });
  onTestFinished(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(navigator, 'credentials', { configurable: true, value: undefined });
  });
}

const abrir = (codigo: string, s = servidorFalso('https://galera.test')) => {
  const onEntrou = vi.fn();
  render(<Entrada link={{ servidor: 'https://galera.test', codigo, aparelho: false }} servidorDe={() => s} onLink={() => undefined} onEntrou={onEntrou} onConfig={() => undefined} />);
  return { s, onEntrou };
};

test('fixed member with a passkey browser: the login goes with the invite, then "Crie sua passkey"', async () => {
  comPasskey();
  const s = servidorFalso('https://galera.test');
  // The fake ceremony answers without a browser prompt.
  s.opcoesPasskey = async () => ({ falso: true });
  const aceitar = vi.spyOn(s, 'aceitar');
  const { onEntrou } = abrir('abcdef1234', s);
  await userEvent.type(await screen.findByLabelText('Seu nome'), 'San');
  await userEvent.type(screen.getByLabelText(/Usuário para entrar/), 'San');
  await userEvent.click(screen.getByRole('button', { name: /^Entrar/ }));
  expect(aceitar).toHaveBeenCalledWith('abcdef1234', 'San', 'san');
  await userEvent.click(await screen.findByRole('button', { name: 'Criar passkey' }));
  await waitFor(() => expect(onEntrou).toHaveBeenCalled());
  expect(await s.passkeys()).toHaveLength(1);
});

test('a taken login stays on the invite with the name kept', async () => {
  abrir('abcdef1234');
  await userEvent.type(await screen.findByLabelText('Seu nome'), 'San');
  await userEvent.type(screen.getByLabelText(/Usuário para entrar/), 'rafa');
  await userEvent.click(screen.getByRole('button', { name: /^Entrar/ }));
  expect(await screen.findByText('Este usuário já existe. Escolha outro.')).toBeInTheDocument();
  expect(screen.getByLabelText('Seu nome')).toHaveValue('San');
});

test('the PC step creates login and password', async () => {
  const s = servidorFalso('https://galera.test');
  const { onEntrou } = abrir('abcdef1234', s);
  await userEvent.type(await screen.findByLabelText('Seu nome'), 'San');
  await userEvent.click(screen.getByRole('button', { name: /^Entrar/ }));
  await userEvent.type(await screen.findByLabelText('Usuário'), 'san');
  await userEvent.type(screen.getByLabelText('Senha'), 'frase-do-san-1');
  await userEvent.click(screen.getByRole('button', { name: 'Criar senha' }));
  await waitFor(() => expect(onEntrou).toHaveBeenCalled());
  expect(await s.eu()).toMatchObject({ login: 'san', temSenha: true });
});

test('a guest invite has no login field and no step', async () => {
  const { onEntrou } = abrir('convidado123');
  await userEvent.type(await screen.findByLabelText('Seu nome'), 'Visita');
  expect(screen.queryByLabelText(/Usuário para entrar/)).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: /^Entrar/ }));
  await waitFor(() => expect(onEntrou).toHaveBeenCalled());
});

test('a new server offers the photo used elsewhere and uploads it after joining', async () => {
  const { guardarPerfilBase } = await import('../../lib/perfilBase');
  await guardarPerfilBase('San', new Blob([new Uint8Array([9])], { type: 'image/webp' }));
  const s = servidorFalso('https://galera.test');
  const imagem = vi.spyOn(s, 'imagem');
  const { onEntrou } = abrir('convidado123', s);
  expect(await screen.findByLabelText('Seu nome')).toHaveValue('San');
  expect(await screen.findByRole('checkbox', { name: /Usar a minha foto/ })).toBeChecked();
  await userEvent.click(screen.getByRole('button', { name: /^Entrar/ }));
  await waitFor(() => expect(onEntrou).toHaveBeenCalled());
  expect(imagem).toHaveBeenCalledWith('avatar', expect.any(Blob));
});

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { servidorFalso } from '../../lib/falso';
import { EntrarWeb } from './Entrar';

/** A browser with passkeys whose prompt does `get`. */
function comPasskey(get: () => Promise<unknown>) {
  vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {});
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get, create: get } });
  onTestFinished(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(navigator, 'credentials', { configurable: true, value: undefined });
  });
}

const tela = (s = servidorFalso('https://outro.exemplo')) => {
  const onEntrou = vi.fn();
  render(<EntrarWeb servidor={s} onEntrou={onEntrou} colarLink={<p>campo do convite</p>} />);
  return { s, onEntrou };
};

test('Rafa enters with login and password', async () => {
  const { onEntrou } = tela();
  await userEvent.type(screen.getByLabelText('Usuário'), 'Rafa');
  await userEvent.type(screen.getByLabelText('Senha'), 'senha-do-rafa');
  await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
  await waitFor(() => expect(onEntrou).toHaveBeenCalled());
  expect(onEntrou.mock.calls[0][2]).toMatchObject({ nome: 'Rafa', login: 'rafa' });
});

test('a wrong password and an unknown login read the same, and the password is cleared', async () => {
  tela();
  for (const login of ['rafa', 'ninguem']) {
    await userEvent.clear(screen.getByLabelText('Usuário'));
    await userEvent.type(screen.getByLabelText('Usuário'), login);
    await userEvent.type(screen.getByLabelText('Senha'), 'errada-errada');
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Usuário ou senha inválidos.');
    expect(screen.getByLabelText('Senha')).toHaveValue('');
  }
});

test('closing the passkey prompt (or a timeout) shows no error, only a calm line', async () => {
  comPasskey(() => Promise.reject(Object.assign(new Error('closed'), { name: 'NotAllowedError' })));
  const s = servidorFalso('https://outro.exemplo');
  s.opcoesEntrarPasskey = async () => ({ publicKey: { challenge: 'AQID' } });
  const { onEntrou } = tela(s);
  await userEvent.click(screen.getByRole('button', { name: 'Entrar com passkey' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Entrar com passkey' })).toBeEnabled());
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('A passkey não foi concluída');
  expect(onEntrou).not.toHaveBeenCalled();
});

test('an authenticator without a lock gets a clear sentence', async () => {
  comPasskey(() => Promise.reject(Object.assign(new Error('no uv'), { name: 'NotSupportedError' })));
  const s = servidorFalso('https://outro.exemplo');
  s.opcoesEntrarPasskey = async () => ({ publicKey: { challenge: 'AQID' } });
  tela(s);
  await userEvent.click(screen.getByRole('button', { name: 'Entrar com passkey' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('digital, rosto ou PIN');
});

test('a browser without passkeys hides the button and says why', () => {
  tela();
  expect(screen.queryByRole('button', { name: 'Entrar com passkey' })).toBeNull();
  expect(screen.getByText(/não tem passkey/)).toBeInTheDocument();
});

test('"Tenho um link de convite" opens the invite field and comes back', async () => {
  tela();
  await userEvent.click(screen.getByRole('button', { name: 'Tenho um link de convite' }));
  expect(screen.getByText('campo do convite')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Voltar para entrar' }));
  expect(screen.getByLabelText('Usuário')).toBeInTheDocument();
});

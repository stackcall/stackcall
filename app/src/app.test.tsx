import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { App } from './App';
import type { LinkConvite } from './lib/convite';

// Captures the deep link handler so the test can "open" an invite link.
let deepLink: ((l: LinkConvite) => void) | null = null;
vi.mock('./lib/servidores', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/servidores')>()),
  ouvirDeepLinks: async (f: (l: LinkConvite) => void) => {
    deepLink = f;
    return () => undefined;
  },
}));

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 64,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, start: index * 64, key: index })),
    scrollToIndex: () => undefined,
    measureElement: () => undefined,
  }),
}));

const convite: LinkConvite = { servidor: 'https://outra.turma', codigo: 'abcdef1234', aparelho: false };

beforeEach(() => {
  localStorage.clear();
  deepLink = null;
  history.replaceState(null, '', '/?demo=1');
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
});

test('an invite link during a call asks first and never drops the room', async () => {
  render(<App />);
  await screen.findByRole('button', { name: 'Sair da sala' });
  await vi.waitFor(() => expect(deepLink).not.toBeNull());

  act(() => deepLink!(convite));
  expect(screen.getByText('Convite recebido de outra.turma. Abrir?')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Sair da sala' })).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Agora não' }));
  expect(screen.queryByText(/Convite recebido/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Sair da sala' })).toBeVisible();

  act(() => deepLink!(convite));
  await userEvent.click(screen.getByRole('button', { name: 'Abrir' }));
  expect(await screen.findByRole('form', { name: 'Entrar no servidor' })).toBeInTheDocument();
  // The room is still mounted under the entry screen, so the voice keeps going.
  expect(screen.getByRole('button', { name: 'Sair da sala', hidden: true })).not.toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Voltar para o servidor' }));
  expect(screen.getByRole('button', { name: 'Sair da sala' })).toBeVisible();
});

test('an invite link outside a call opens the entry screen at once', async () => {
  history.replaceState(null, '', '/?demo=1&tela=saguao');
  render(<App />);
  await screen.findByRole('heading', { name: 'Escolha uma sala' });
  await vi.waitFor(() => expect(deepLink).not.toBeNull());
  act(() => deepLink!(convite));
  expect(await screen.findByRole('form', { name: 'Entrar no servidor' })).toBeInTheDocument();
});

test('session over: goes to the entry screen with a notice; the call stays only if confirmed', async () => {
  vi.stubGlobal('isTauri', true);
  mockIPC(() => null, { shouldMockEvents: true });
  onTestFinished(() => {
    clearMocks();
    vi.unstubAllGlobals();
  });
  render(<App />);
  await screen.findByRole('button', { name: 'Sair da sala' });

  await act(() => emit('sessao-encerrada'));
  expect(await screen.findByText(/Sua sessão neste aparelho acabou/)).toBeInTheDocument();
  expect(screen.getByRole('region', { name: /^Entrar/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Sair da sala', hidden: true })).not.toBeVisible();

  await userEvent.click(screen.getByRole('button', { name: 'Continuar na voz' }));
  expect(screen.getByText('Você continua na voz, sem sessão neste aparelho.')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Sair da voz' }));
  expect(screen.queryByRole('button', { name: 'Sair da sala', hidden: true })).not.toBeInTheDocument();
});

test('a session lost on another saved server does not drop the open one', async () => {
  vi.stubGlobal('isTauri', true);
  mockIPC(() => null, { shouldMockEvents: true });
  onTestFinished(() => {
    clearMocks();
    vi.unstubAllGlobals();
  });
  render(<App />);
  await screen.findByRole('button', { name: 'Sair da sala' });
  await act(() => emit('sessao-encerrada', { origem: 'https://outra.turma' }));
  expect(screen.queryByText(/Sua sessão neste aparelho acabou/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Sair da sala' })).toBeVisible();
  // The open server's own origin still ends the session.
  await act(() => emit('sessao-encerrada', { origem: 'https://galera.exemplo' }));
  expect(await screen.findByText(/Sua sessão neste aparelho acabou/)).toBeInTheDocument();
});

test('switching server from the bar asks first in a call, then loads the other server', async () => {
  history.replaceState(null, '', '/?demo=1&servidores=1');
  onTestFinished(() => history.replaceState(null, '', '/?demo=1'));
  render(<App />);
  await screen.findByRole('button', { name: 'Sair da sala' });
  await userEvent.click(screen.getByRole('button', { name: 'Fivestack' }));
  expect(screen.getByText(/Trocar de servidor sai da voz/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Trocar e sair da voz' }));
  expect(await screen.findByRole('complementary', { name: 'Servidor Fivestack' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Fivestack, aberto' })).toHaveAttribute('aria-current', 'true');
  expect(screen.queryByRole('button', { name: 'Sair da sala' })).toBeNull();
});

test('"+" on the server bar opens the invite field over the lobby and goes to the preview', async () => {
  history.replaceState(null, '', '/?demo=1&tela=saguao');
  render(<App />);
  await screen.findByRole('heading', { name: 'Escolha uma sala' });
  await userEvent.click(screen.getByRole('button', { name: 'Entrar em outro servidor' }));
  const dialogo = screen.getByRole('dialog', { name: 'Entrar em outro servidor' });
  await userEvent.type(within(dialogo).getByLabelText('Colar link de convite'), 'https://outra.turma/c/abcdef1234');
  await userEvent.click(within(dialogo).getByRole('button', { name: 'Continuar' }));
  expect(await screen.findByRole('form', { name: 'Entrar no servidor' })).toBeInTheDocument();
});

test('room in the desktop shell: "Você" sits in the rooms column; narrow, the conversation opens from the header', async () => {
  // Desktop narrower than 1280 px: neither the phone layout nor the wide one.
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
  onTestFinished(() => { vi.unstubAllGlobals(); });
  render(<App />);
  const coluna = await screen.findByRole('complementary', { name: 'Servidor Galera' });
  expect(await within(coluna).findByRole('button', { name: 'Sair da sala' })).toBeInTheDocument();
  expect(screen.queryByRole('tablist', { name: 'Painel lateral' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: /^Conversa/ }));
  expect(screen.getByRole('tablist', { name: 'Painel lateral' })).toBeInTheDocument();
});

test('phone: the server name opens the list of servers, and switching works from there', async () => {
  history.replaceState(null, '', '/?demo=1&servidores=1&tela=saguao');
  onTestFinished(() => { history.replaceState(null, '', '/?demo=1'); vi.unstubAllGlobals(); });
  // Phone width: the compact layout.
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width: 767px'), media: q, addEventListener() {}, removeEventListener() {} }));
  render(<App />);
  await userEvent.click(await screen.findByRole('button', { name: /Trocar de servidor/ }));
  const lista = screen.getByRole('dialog', { name: 'Servidores' });
  expect(within(lista).getByRole('button', { name: /Galera/ })).toHaveAttribute('aria-current', 'true');
  await userEvent.click(within(lista).getByRole('button', { name: /CS da firma/ }));
  expect(await screen.findByRole('button', { name: /Servidor CS da firma/ })).toBeInTheDocument();
});

test('desktop lobby: no second group list, the rooms column has the people', async () => {
  history.replaceState(null, '', '/?demo=1&tela=saguao');
  render(<App />);
  await screen.findByRole('heading', { name: 'Escolha uma sala' });
  expect(screen.queryByRole('region', { name: 'Galera' })).toBeNull();
  expect(within(screen.getByRole('complementary', { name: 'Servidor Galera' })).getByRole('list', { name: 'Quem está em CS' })).toBeInTheDocument();
});

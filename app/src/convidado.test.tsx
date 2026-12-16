import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PainelConvidar } from './components/Convidar';
import { App } from './App';
import type { LinkConvite } from './lib/convite';
import { servidorFalso } from './lib/falso';
import { Entrada } from './screens/Entrada';

// Guest and easy invite screens (docs/specs/convidado.md), against the fake server.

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

beforeEach(() => {
  localStorage.clear();
  deepLink = null;
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  Element.prototype.scrollIntoView = vi.fn();
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
});

test('guest invite: the preview says where and for how long; accepting returns the room', async () => {
  const servidor = servidorFalso('https://galera.test');
  const onEntrou = vi.fn();
  render(<Entrada link={{ servidor: 'https://galera.test', codigo: 'convidado1234', aparelho: false }} servidorDe={() => servidor}
    onLink={() => undefined} onEntrou={onEntrou} onConfig={() => undefined} />);
  expect(await screen.findByText(/Você entra direto na sala/)).toHaveTextContent('Você entra direto na sala CS. Acesso de convidado por 24 h');
  await userEvent.type(screen.getByLabelText('Seu nome'), 'Ju');
  await userEvent.click(screen.getByRole('button', { name: 'Entrar em galera.test' }));
  expect(onEntrou).toHaveBeenCalledWith(servidor, 'Galera', expect.objectContaining({ nome: 'Ju', salaId: 'cs', convidadoAte: expect.any(Number) }));
});

test('guest invite opened in the app: name, Entrar and straight into the invite room with the access strip', async () => {
  history.replaceState(null, '', '/?demo=1&tela=saguao');
  render(<App />);
  await screen.findByRole('heading', { name: 'Escolha uma sala' });
  await vi.waitFor(() => expect(deepLink).not.toBeNull());
  act(() => deepLink!({ servidor: 'https://galera.exemplo', codigo: 'convidado1234', aparelho: false }));
  await userEvent.clear(await screen.findByLabelText('Seu nome'));
  await userEvent.type(screen.getByLabelText('Seu nome'), 'Ju');
  await userEvent.click(screen.getByRole('button', { name: /^Entrar/ }));
  expect(await screen.findByRole('button', { name: 'Sair da sala' })).toBeVisible();
  expect(screen.getByRole('heading', { name: 'CS' })).toBeInTheDocument();
  expect(screen.getByText(/acesso até/)).toBeInTheDocument();
});

test('a guest sees no action the server refuses', async () => {
  history.replaceState(null, '', '/?demo=1&convidado=1');
  render(<App />);
  await screen.findByRole('button', { name: 'Sair da sala' });
  expect(screen.getByText('Convidado')).toBeInTheDocument();
  expect(screen.getByText(/acesso até amanhã/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Convidar/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /Bora\?/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /Transmitir/ })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Menu da sala' }));
  expect(screen.queryByRole('menuitem', { name: 'Convidar' })).toBeNull();
  await userEvent.keyboard('{Escape}');
  await userEvent.click(screen.getByRole('tab', { name: /Pessoas/ }));
  expect(screen.queryByRole('button', { name: /aos amigos/ })).toBeNull();
});

test('owner: Convidar in the room header makes a fixed-friend link for this room; Pessoas marks the guest', async () => {
  history.replaceState(null, '', '/?demo=1');
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  render(<App />);
  await userEvent.click(await screen.findByRole('button', { name: 'Convidar' }));
  const painel = screen.getByRole('dialog', { name: 'Convidar' });
  expect(within(painel).getByText('cai em CS')).toBeInTheDocument();
  await userEvent.click(within(painel).getByRole('radio', { name: /Amigo fixo/ }));
  await userEvent.click(within(painel).getByRole('button', { name: 'Gerar link' }));
  expect(await within(painel).findByText(/Vale uma vez/)).toBeInTheDocument();
  expect((within(painel).getByLabelText('Link do convite') as HTMLInputElement).value).not.toContain('convidado');
  expect(within(painel).getByRole('img', { name: 'QR code do convite' })).toBeInTheDocument();
  await userEvent.click(within(painel).getByText('O que a pessoa vai encontrar'));
  expect(within(painel).getByRole('region', { name: 'Beta · o que esperar' })).toBeVisible();
  await userEvent.keyboard('{Escape}');

  await userEvent.click(screen.getByRole('tab', { name: /Pessoas/ }));
  expect(screen.getByText(/convidado · \d+ h/)).toBeInTheDocument();
});

test('the QR that logs into my own account warns not to send it', async () => {
  history.replaceState(null, '', '/?demo=1&tela=config&pagina=celular');
  render(<App />);
  await userEvent.click(await screen.findByRole('button', { name: 'Mostrar QR code' }));
  expect(await screen.findByText('Isto entra na SUA conta. Não envie para ninguém.')).toBeInTheDocument();
});

test('the invite says what works in the beta, for who receives it and for who sends it', async () => {
  const servidor = servidorFalso('https://galera.test');
  render(<Entrada link={{ servidor: 'https://galera.test', codigo: 'abcdefgh', aparelho: false }} servidorDe={() => servidor}
    onLink={() => undefined} onEntrou={() => undefined} onConfig={() => undefined} />);
  const beta = await screen.findByRole('region', { name: 'Beta · o que esperar' });
  expect(beta).toHaveTextContent('Som do jogo na transmissão: só pelo app do Windows. O celular só assiste');
  expect(beta).toHaveTextContent('Achou um problema? Fale com quem te convidou.');
});

test('cannot switch invitation permissions while the link is being issued', async () => {
  const criar = vi.fn(() => new Promise<never>(() => {}));
  render(<PainelConvidar ancora={{ x: 0, y: 0 }} sala={null} podeConvidado criar={criar} onFechar={vi.fn()} />);
  const guest = screen.getByRole('radio', { name: /Não pode transmitir/ });
  const member = screen.getByRole('radio', { name: /e pode transmitir/ });
  await userEvent.click(screen.getByRole('button', { name: 'Gerar link' }));
  expect(criar).toHaveBeenCalledWith({ tipo: 'convidado', salaId: null });
  expect(member).toBeDisabled();
  expect(guest).toBeChecked();
});

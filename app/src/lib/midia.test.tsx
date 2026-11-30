import { act, render, screen } from '@testing-library/react';
import { Avatar } from '../components/Avatar';
import { partesMidia } from './midia';

// Desktop avatars and banners come from midia_carregar (contract with the core, PR #63); the web keeps the URL.

const mock = vi.hoisted(() => ({ tauri: true, invoke: vi.fn(), perdeu: null as ((s: string) => void) | null }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => mock.tauri, invoke: mock.invoke }));
vi.mock('./servidor', () => ({ aoPerderSessao: (f: (s: string) => void) => { mock.perdeu = f; return () => undefined; } }));

let n = 0;
const criar = vi.fn(() => `blob:stackcall/${++n}`);
const revogar = vi.fn();
beforeEach(() => {
  mock.tauri = true;
  mock.invoke.mockReset();
  criar.mockClear();
  revogar.mockClear();
  URL.createObjectURL = criar;
  URL.revokeObjectURL = revogar;
});

const ju = { nome: 'Ju', avatar: 'https://galera.test/media/abc.webp' };
const foto = () => document.querySelectorAll('img');

test('splits the absolute media URL into the login base and the /media route', () => {
  expect(partesMidia('https://galera.test/media/abc.webp')).toEqual({ servidor: 'https://galera.test', rota: '/media/abc.webp' });
  expect(partesMidia('https://galera.test/base/media/a.webp')).toEqual({ servidor: 'https://galera.test/base', rota: '/media/a.webp' });
  expect(partesMidia('blob:stackcall/1')).toBeNull();
  expect(partesMidia('https://galera.test/outra/a.webp')).toBeNull();
});

test('desktop: one load for every avatar of the same image, a webp blob, revoked when the last one goes', async () => {
  mock.invoke.mockResolvedValue(new ArrayBuffer(8));
  const { unmount } = render(<><Avatar pessoa={ju} /><Avatar pessoa={ju} tamanho={30} /></>);
  expect(screen.getAllByText('J')).toHaveLength(2); // the initial while it loads
  await vi.waitFor(() => expect(foto()).toHaveLength(2));
  expect(mock.invoke).toHaveBeenCalledOnce();
  expect(mock.invoke).toHaveBeenCalledWith('midia_carregar', { servidor: 'https://galera.test', rota: '/media/abc.webp' });
  expect((criar.mock.calls[0] as unknown as [Blob])[0].type).toBe('image/webp');
  expect(foto()[0]).toHaveAttribute('src', 'blob:stackcall/1');
  unmount();
  await vi.waitFor(() => expect(revogar).toHaveBeenCalledWith('blob:stackcall/1'));
});

test('a media error shows the initial without breaking the screen', async () => {
  mock.invoke.mockRejectedValue('MIDIA_NAO_ENCONTRADA');
  render(<Avatar pessoa={{ ...ju, avatar: 'https://galera.test/media/sumiu.webp' }} />);
  await vi.waitFor(() => expect(mock.invoke).toHaveBeenCalled());
  await act(async () => undefined);
  expect(foto()).toHaveLength(0);
  expect(screen.getByText('J')).toBeInTheDocument();
});

test('a lost session revokes the blob and asks again', async () => {
  mock.invoke.mockResolvedValue(new ArrayBuffer(8));
  render(<Avatar pessoa={{ ...ju, avatar: 'https://galera.test/media/s.webp' }} />);
  await vi.waitFor(() => expect(foto()).toHaveLength(1));
  const primeiro = foto()[0].getAttribute('src');
  mock.invoke.mockRejectedValue('MIDIA_SEM_SESSAO');
  act(() => mock.perdeu!('https://galera.test'));
  await vi.waitFor(() => expect(revogar).toHaveBeenCalledWith(primeiro));
  await vi.waitFor(() => expect(mock.invoke).toHaveBeenCalledTimes(2));
  await act(async () => undefined);
  expect(screen.getByText('J')).toBeInTheDocument();
});

test('web: the plain URL, with the cookie, and no IPC', () => {
  mock.tauri = false;
  render(<Avatar pessoa={ju} />);
  expect(foto()[0]).toHaveAttribute('src', ju.avatar);
  expect(mock.invoke).not.toHaveBeenCalled();
});

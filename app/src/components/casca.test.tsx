import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BarraServidores } from './BarraServidores';
import { ColunaSalas } from './ColunaSalas';
import type { Pessoa, Usuario } from '../lib/servidor';

const servidores = [
  { url: 'https://galera.exemplo', nome: 'Galera', atual: true },
  { url: 'https://fivestack.exemplo', nome: 'Fivestack', atual: false, call: true, avisos: 2 },
];

test('the server bar marks the open server, says what is going on elsewhere, and switches', async () => {
  const onTrocar = vi.fn();
  render(<BarraServidores servidores={servidores} web={false} onTrocar={onTrocar} onAdicionar={vi.fn()} onAjuda={vi.fn()} />);
  expect(screen.getByRole('button', { name: 'Galera, aberto' })).toHaveAttribute('aria-current', 'true');
  await userEvent.click(screen.getByRole('button', { name: 'Fivestack, tem gente em call, 2 avisos' }));
  expect(onTrocar).toHaveBeenCalledWith('https://fivestack.exemplo', undefined);
  expect(screen.getByRole('button', { name: 'Entrar em outro servidor' })).toBeInTheDocument();
});

test('phase 2: one square per community of the same origin, switching by (origin, community)', async () => {
  const onTrocar = vi.fn();
  render(<BarraServidores web={false} onTrocar={onTrocar} onAdicionar={vi.fn()} onAjuda={vi.fn()} servidores={[
    { url: 'https://galera.exemplo', nome: 'Galera', comunidade: 'galera', padrao: true, atual: true },
    { url: 'https://galera.exemplo', nome: 'CS da firma', comunidade: 'cs', atual: false },
    { url: 'https://antigo.exemplo', nome: 'Antigo', atual: false },
  ]} comunidades />);
  expect(screen.getByRole('button', { name: 'Galera, aberto' })).toHaveAttribute('aria-current', 'true');
  expect(screen.getByRole('button', { name: 'Criar comunidade ou colar convite' })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'CS da firma' }));
  expect(onTrocar).toHaveBeenCalledWith('https://galera.exemplo', 'cs');
  await userEvent.click(screen.getByRole('button', { name: 'Antigo' }));
  expect(onTrocar).toHaveBeenLastCalledWith('https://antigo.exemplo', undefined);
});

test('the web bar has no +: the web app belongs to its own server', () => {
  render(<BarraServidores servidores={servidores.slice(0, 1)} web onTrocar={vi.fn()} onAdicionar={vi.fn()} onAjuda={vi.fn()} />);
  expect(screen.queryByRole('button', { name: 'Entrar em outro servidor' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Como usar o Stackcall' })).toBeInTheDocument();
});

const pessoa = (id: string, nome: string, p: Partial<Pessoa> = {}): Pessoa => ({
  id, nome, papel: 'membro', avatar: null, banner: null, bio: '', tema: 'papel', cor: null, online: true, amigo: false, sala: null, jogo: null, ...p,
});
const eu: Usuario = { id: 'bronze', nome: 'bronze', papel: 'dono', avatar: null, banner: null, bio: '', tema: 'papel', cor: null };

test('the rooms column lists who is in each room and who is outside any call', async () => {
  const onSala = vi.fn();
  render(<ColunaSalas nomeServidor="Galera" eu={eu} sala="cs" onSala={onSala} onConfig={vi.fn()} onPerfil={vi.fn()} onBusca={vi.fn()} onCartao={vi.fn()}
    salas={[{ id: 'cs', nome: 'CS', ordem: 1, pessoas: 2, noAr: true }, { id: 'lobby', nome: 'Lobby', ordem: 2, pessoas: 0, noAr: false }]}
    pessoas={[pessoa('rafa', 'Rafa', { sala: 'cs' }), pessoa('bronze', 'bronze', { sala: 'cs' }), pessoa('tati', 'Tati'), pessoa('caio', 'Caio', { online: false })]} />);
  expect(screen.getByRole('button', { name: 'Sala CS, 2 pessoas, alguém no ar, você está aqui' })).toHaveAttribute('aria-current', 'true');
  const naCs = screen.getByRole('list', { name: 'Quem está em CS' });
  expect(within(naCs).getByText('Rafa')).toBeInTheDocument();
  expect(within(naCs).getByText('bronze (você)')).toBeInTheDocument();
  expect(screen.getByText('Galera · 1 fora de call')).toBeInTheDocument();
  expect(screen.getByText('offline')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: /^Sala Lobby/ }));
  expect(onSala).toHaveBeenCalledWith('lobby');
});

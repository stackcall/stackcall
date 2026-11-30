import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Usuario } from '../lib/servidor';
import { Saguao } from './Saguao';

// The empty lobby says what to do next, and gives the button to whoever can create a room.

const eu = { id: 'eu', nome: 'Filippe', papel: 'dono', avatar: null, banner: null, convidadoAte: null } as unknown as Usuario;
const montar = (onCriarSala?: () => void) => render(
  <Saguao nomeServidor="Galera" eu={eu} salas={[]} pessoas={[]} cutucada={null} onSala={vi.fn()} onConfig={vi.fn()}
    onCriarSala={onCriarSala} onPerfil={vi.fn()} onCartao={vi.fn()} onFecharCutucada={vi.fn()} />,
);

test('owner or admin: "Criar sala" opens the rooms settings', async () => {
  const criar = vi.fn();
  montar(criar);
  expect(screen.getByText('Crie a primeira sala para a galera entrar.')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Criar sala' }));
  expect(criar).toHaveBeenCalledOnce();
});

test('member: no button, and who to ask', () => {
  montar();
  expect(screen.queryByRole('button', { name: 'Criar sala' })).toBeNull();
  expect(screen.getByText('Peça ao dono ou a um admin para criar uma sala.')).toBeInTheDocument();
});

test('"Primeiros passos": counts what is done, opens the right page and hides for good', async () => {
  localStorage.clear();
  localStorage.setItem('stackcall.passos.mic', '1');
  const abrir = vi.fn();
  const { unmount } = render(
    <Saguao nomeServidor="Galera" eu={eu} salas={[]} pessoas={[]} cutucada={null} onSala={vi.fn()} onConfig={vi.fn()}
      onPasso={abrir} onPerfil={vi.fn()} onCartao={vi.fn()} onFecharCutucada={vi.fn()} />,
  );
  const passos = screen.getByRole('region', { name: 'Primeiros passos' });
  expect(passos).toHaveTextContent('1 de 3');
  expect(screen.getByText('Testar o microfone')).toHaveTextContent('(feito)');
  await userEvent.click(screen.getByRole('button', { name: 'Escolher atalho' }));
  expect(abrir).toHaveBeenCalledWith('atalhos');
  await userEvent.click(screen.getByRole('button', { name: 'Testar a placa' }));
  expect(abrir).toHaveBeenLastCalledWith('sobre');
  await userEvent.click(screen.getByRole('button', { name: 'Esconder' }));
  expect(screen.queryByRole('region', { name: 'Primeiros passos' })).toBeNull();
  unmount();
  render(<Saguao nomeServidor="Galera" eu={eu} salas={[]} pessoas={[]} cutucada={null} onSala={vi.fn()} onConfig={vi.fn()}
    onPasso={abrir} onPerfil={vi.fn()} onCartao={vi.fn()} onFecharCutucada={vi.fn()} />);
  expect(screen.queryByRole('region', { name: 'Primeiros passos' })).toBeNull();
  // Hidden steps still leave the way to "Como usar".
  await userEvent.click(screen.getByRole('button', { name: 'Como usar o Stackcall' }));
  expect(abrir).toHaveBeenLastCalledWith('ajuda');
});

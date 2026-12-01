import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Entrada } from '../Entrada';
import { servidorFalso } from '../../lib/falso';

const link = { servidor: 'https://galera.exemplo', codigo: 'cs12345678', aparelho: false };

test('phase 2: with a session here the invite joins the community with my own account', async () => {
  history.replaceState(null, '', '/?demo=1&comunidades=1');
  const servidor = servidorFalso('https://galera.exemplo');
  const participar = vi.spyOn(servidor, 'participar');
  const aceitar = vi.spyOn(servidor, 'aceitar');
  const onEntrou = vi.fn();
  render(<Entrada link={link} servidorDe={() => servidor} onLink={vi.fn()} onEntrou={onEntrou} onConfig={vi.fn()} />);
  expect(await screen.findByText('CS dos amigos')).toBeInTheDocument();
  await userEvent.click(await screen.findByRole('button', { name: 'Entrar como bronze' }));
  expect(participar).toHaveBeenCalledWith('cs12345678');
  expect(aceitar).not.toHaveBeenCalled();
  expect(onEntrou).toHaveBeenCalledWith(servidor, 'CS dos amigos', expect.objectContaining({ servidorId: 'cs-amigos' }));
});

test('phase 2: without a session the new account is created by /participar, not the legacy accept', async () => {
  history.replaceState(null, '', '/?demo=1&comunidades=1&tela=entrada');
  const servidor = servidorFalso('https://galera.exemplo');
  const participar = vi.spyOn(servidor, 'participar');
  render(<Entrada link={link} servidorDe={() => servidor} onLink={vi.fn()} onEntrou={vi.fn()} onConfig={vi.fn()} />);
  expect(await screen.findByText('Rafa chamou você para')).toBeInTheDocument();
  await userEvent.clear(screen.getByLabelText('Seu nome'));
  await userEvent.type(screen.getByLabelText('Seu nome'), 'Lia');
  await userEvent.click(screen.getByRole('button', { name: /^Entrar/ }));
  expect(participar).toHaveBeenCalledWith('cs12345678', { nome: 'Lia', login: undefined });
});

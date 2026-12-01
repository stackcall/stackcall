import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { servidorFalso } from '../../lib/falso';
import { ConfigComunidade, ConfigInstancia } from './Comunidade';

beforeEach(() => history.replaceState(null, '', '/?demo=1&comunidades=1'));
afterEach(() => history.replaceState(null, '', '/'));

test('the community owner renames it and turns member invites on', async () => {
  const s = servidorFalso('https://galera.exemplo', { id: 'galera', padrao: true });
  const salvar = vi.spyOn(s, 'salvarComunidade');
  const onSalvo = vi.fn();
  render(<ConfigComunidade servidor={s} onSalvo={onSalvo} />);
  const nome = await screen.findByRole('textbox', { name: 'Nome da comunidade' });
  expect(screen.getByRole('button', { name: 'Salvar nome' })).toBeDisabled();
  await userEvent.clear(nome);
  await userEvent.type(nome, 'Galera do CS');
  await userEvent.click(screen.getByRole('button', { name: 'Salvar nome' }));
  expect(salvar).toHaveBeenCalledWith({ nome: 'Galera do CS' });
  expect(onSalvo).toHaveBeenLastCalledWith(expect.objectContaining({ nome: 'Galera do CS' }));
  await userEvent.click(screen.getByRole('switch', { name: 'Membros convidam' }));
  expect(salvar).toHaveBeenLastCalledWith({ membrosConvidam: true });
  expect(screen.getByRole('switch', { name: 'Membros convidam' })).toHaveAttribute('aria-checked', 'true');
});

test('the instance owner limits creation to admins and changes the quota', async () => {
  const s = servidorFalso('https://galera.exemplo', { id: 'galera', padrao: true });
  const salvar = vi.spyOn(s, 'salvarInstancia');
  render(<ConfigInstancia servidor={s} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Só admins da instância' }));
  expect(salvar).toHaveBeenCalledWith({ criacaoServidores: 'admins' });
  const limite = screen.getByRole('spinbutton', { name: 'Comunidades por pessoa' });
  await userEvent.clear(limite);
  await userEvent.type(limite, '0');
  expect(screen.getByRole('button', { name: 'Salvar' })).toBeDisabled();
  await userEvent.clear(limite);
  await userEvent.type(limite, '5');
  await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
  expect(salvar).toHaveBeenLastCalledWith({ maxServidoresPorPessoa: 5 });
});

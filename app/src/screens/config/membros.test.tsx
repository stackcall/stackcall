import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { servidorFalso } from '../../lib/falso';
import type { Pessoa, Usuario } from '../../lib/servidor';
import { PaginaMembros } from '../Settings';

const gente = async () => (await servidorFalso().pessoas()) as Pessoa[];
const eu = (papel: Usuario['papel']): Usuario => ({ id: 'bronze', nome: 'bronze', papel, avatar: null, banner: null, bio: '', tema: 'papel', cor: null });

test('the owner gets a one-time recovery link for a member, with copy and the warning', async () => {
  const s = servidorFalso();
  render(<PaginaMembros servidor={s} eu={eu('dono')} pessoas={await gente()} onPessoas={() => undefined} />);
  await userEvent.click(screen.getByRole('button', { name: 'Gerar link de recuperação de Caio' }));
  const grupo = await screen.findByRole('group', { name: 'Link de recuperação de Caio' });
  expect((within(grupo).getByLabelText('Link de recuperação') as HTMLInputElement).value).toMatch(/^https:\/\/galera\.exemplo\/r\/rec/);
  expect(grupo).toHaveTextContent('Vale 24 h e uma vez só.');
  expect(grupo).toHaveTextContent('os outros aparelhos saem da conta');
});

test('no recovery link for a guest; an admin gets it only for members', async () => {
  const pessoas = await gente();
  const { unmount } = render(<PaginaMembros servidor={servidorFalso()} eu={eu('dono')} pessoas={pessoas} onPessoas={() => undefined} />);
  expect(screen.queryByRole('button', { name: 'Gerar link de recuperação de Ju' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Gerar link de recuperação de Nanda' })).toBeInTheDocument();
  unmount();
  render(<PaginaMembros servidor={servidorFalso()} eu={eu('admin')} pessoas={pessoas} onPessoas={() => undefined} />);
  expect(screen.queryByRole('button', { name: 'Gerar link de recuperação de Nanda' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Gerar link de recuperação de Caio' })).toBeInTheDocument();
});

test('phase 2: a manager kicks or bans in this community, and unbans from the list; recovery is the instance owner\'s', async () => {
  history.replaceState(null, '', '/?demo=1&comunidades=1');
  onTestFinished(() => history.replaceState(null, '', '/'));
  const s = servidorFalso('https://galera.exemplo', { id: 'galera', padrao: true });
  const banir = vi.spyOn(s, 'banir');
  const onPessoas = vi.fn();
  render(<PaginaMembros servidor={s} eu={{ ...eu('admin'), papelInstancia: 'conta' }} pessoas={await gente()} onPessoas={onPessoas} />);
  expect(screen.queryByRole('button', { name: /Gerar link de recuperação/ })).toBeNull();
  const caio = screen.getByText('Caio').closest('li')!;
  await userEvent.click(within(caio).getByRole('button', { name: 'Banir' }));
  await userEvent.click(within(caio).getByRole('button', { name: 'Confirmar banir Caio' }));
  expect(banir).toHaveBeenCalledWith('caio', true);
  expect(onPessoas).toHaveBeenCalled();
  const banidos = await screen.findByRole('region', { name: 'Banidos' });
  await userEvent.click(await within(banidos).findByRole('button', { name: 'Desbanir Zeca' }));
  expect(banir).toHaveBeenCalledWith('zeca', false);
  // An admin does not moderate another admin.
  expect(within(screen.getByText('Nanda').closest('li')!).queryByRole('button', { name: 'Expulsar' })).toBeNull();
});

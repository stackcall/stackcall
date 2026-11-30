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

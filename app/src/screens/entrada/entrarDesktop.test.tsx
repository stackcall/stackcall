import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { servidorFalso } from '../../lib/falso';
import { EntrarDesktop } from './EntrarDesktop';

test('"Entrar pelo navegador" shows the short code, the address and signs in once authorized', async () => {
  const s = servidorFalso('https://outro.exemplo');
  s.pedirCodigo = async () => ({ codigoCurto: 'WXYZ-5678', consulta: 'q', expiraEm: Date.now() / 1000 + 600 });
  let autorizado = false;
  s.consultarCodigo = async () => (autorizado ? { estado: 'entrou', eu: { id: 'u', nome: 'San', papel: 'membro' } as never } : { estado: 'esperando' });
  const onEntrou = vi.fn();
  render(<EntrarDesktop servidor={s} onEntrou={onEntrou} colarLink={null} />);
  await userEvent.click(screen.getByRole('button', { name: 'Entrar pelo navegador' }));
  expect(await screen.findByLabelText('Código W X Y Z - 5 6 7 8')).toHaveTextContent('WXYZ-5678');
  expect(screen.getByText('https://outro.exemplo/app/')).toBeInTheDocument();
  expect(screen.getByText('Vale por mais 9 min.')).toBeInTheDocument();
  autorizado = true;
  await waitFor(() => expect(onEntrou).toHaveBeenCalled(), { timeout: 4000 });
  expect(onEntrou.mock.calls[0][2]).toMatchObject({ nome: 'San' });
});

test('an expired code offers a new one', async () => {
  const s = servidorFalso('https://outro.exemplo');
  s.consultarCodigo = async () => ({ estado: 'vencido' });
  const pedir = vi.spyOn(s, 'pedirCodigo');
  render(<EntrarDesktop servidor={s} onEntrou={vi.fn()} colarLink={null} />);
  await userEvent.click(screen.getByRole('button', { name: 'Entrar pelo navegador' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Gerar outro código' }, { timeout: 4000 }));
  expect(pedir).toHaveBeenCalledTimes(2);
});

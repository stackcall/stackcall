import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { servidorFalso } from '../../lib/falso';
import { PaginaAparelhos } from './Aparelhos';

test('the typed code is normalized, the device is shown, and only then authorized', async () => {
  const s = servidorFalso();
  const autorizar = vi.spyOn(s, 'autorizarAparelho');
  render(<PaginaAparelhos servidor={s} />);
  await screen.findByRole('list', { name: 'Seus aparelhos' });
  await userEvent.type(screen.getByLabelText('Código que aparece no aparelho'), 'abcd 1234');
  expect(screen.getByLabelText('Código que aparece no aparelho')).toHaveValue('ABCD-1234');
  await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
  const grupo = await screen.findByRole('group', { name: 'Confirmar o aparelho' });
  expect(grupo).toHaveTextContent('Conectar PC com Windows?');
  expect(autorizar).not.toHaveBeenCalled();
  await userEvent.click(within(grupo).getByRole('button', { name: 'Conectar' }));
  expect(await screen.findByText('Pronto. PC com Windows entrou na sua conta.')).toBeInTheDocument();
  expect(autorizar).toHaveBeenCalledWith('ABCD-1234');
  expect(await screen.findByText('PC com Windows')).toBeInTheDocument();
});

test('a wrong code reads as wrong or expired', async () => {
  render(<PaginaAparelhos servidor={servidorFalso()} />);
  await userEvent.type(screen.getByLabelText('Código que aparece no aparelho'), 'ZZZZ9999');
  await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Código errado ou vencido. Gere outro no aparelho.');
});

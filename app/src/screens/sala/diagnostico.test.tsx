import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PainelDiagnostico } from './Diagnostico';

// "Diagnóstico da transmissão": five samples in a readable table, copied as plain text.

const amostra = (fps: number) => ({ fps_captura: fps, fps_codificado: fps, fps_sdk: fps - 1, descartados: 0, encode_p95_ms: 4.2, kbps_pedido: 12000, kbps_aplicado: 11800, kbps_rtp: null, caminho: 'gpu' as const });
const montar = (diagnosticar: () => Promise<unknown>) =>
  render(<PainelDiagnostico ancora={{ x: 0, y: 0 }} diagnosticar={diagnosticar as never} onFechar={() => undefined} />);

test('five samples in a table, null as "—", and Copiar puts plain text in the clipboard', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  montar(async () => [60, 60, 59, 58, 60].map(amostra));
  const tabela = await screen.findByRole('table');
  expect(within(tabela).getAllByRole('columnheader')).toHaveLength(6);
  const rtp = within(tabela).getByRole('rowheader', { name: 'kbps RTP' }).closest('tr')!;
  expect(within(rtp).getAllByRole('cell').map((c) => c.textContent)).toEqual(['—', '—', '—', '—', '—']);
  expect(within(within(tabela).getByRole('rowheader', { name: 'Caminho' }).closest('tr')!).getAllByText('GPU')).toHaveLength(5);
  await userEvent.click(screen.getByRole('button', { name: 'Copiar' }));
  expect(writeText.mock.calls[0][0]).toMatch(/^Diagnóstico da transmissão \(Stackcall\)\n# \| FPS captura/);
  expect(screen.getByRole('status')).toHaveTextContent('Copiado em texto puro.');
});

test('an error says why and offers to measure again', async () => {
  const diagnosticar = vi.fn().mockRejectedValueOnce(new Error('A transmissão terminou antes do fim do diagnóstico.')).mockResolvedValue([amostra(60)]);
  montar(diagnosticar);
  expect(await screen.findByRole('alert')).toHaveTextContent('A transmissão terminou antes do fim do diagnóstico.');
  await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
  expect(await screen.findByRole('table')).toBeInTheDocument();
  expect(diagnosticar).toHaveBeenCalledTimes(2);
});

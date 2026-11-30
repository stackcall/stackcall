import { render, screen } from '@testing-library/react';
import { Clipes } from './Clipes';

test('with no automatic play tonight, Clipes shows one quiet line instead of the summary box', async () => {
  render(<Clipes onFechar={() => undefined} onReplay={() => undefined} />);
  expect(await screen.findByText(/Nenhum lance automático hoje/)).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Resumo da noite' })).toBeNull();
  expect(screen.queryByRole('button', { name: /Fivestack/ })).toBeNull();
});

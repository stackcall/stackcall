import { render, screen } from '@testing-library/react';
import { Deslizante } from './Controles';

test('the slider shows only its value, not the "0%" and "100%" ends', () => {
  render(<Deslizante valor={70} min={0} max={100} rotulo="Volume" onMudar={() => undefined} />);
  expect(screen.getByRole('slider', { name: 'Volume' })).toHaveAttribute('aria-valuetext', '70%');
  expect(screen.getByText('70%')).toBeInTheDocument();
  expect(screen.queryByText('0%')).toBeNull();
  expect(screen.queryByText('100%')).toBeNull();
});

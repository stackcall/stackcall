import { describe, expect, it } from 'vitest';
import { resumoRespostas } from './bora';
import { lerBora } from './servidor';
import { linkDoEndereco } from './servidores';
import { enderecoCelular } from '../screens/config/Celular';

describe('Bora?', () => {
  it('lê o chamado do servidor e resume as respostas', () => {
    const b = lerBora({
      id: 'b1', autor: 'a', sala: 's', recado: 'premier', criado_em: 10, expira_em: 7210,
      respostas: [{ usuario: 'a', resposta: 'dentro', em: 1 }, { usuario: 'b', resposta: '10min', em: 2 }, { usuario: 'c', resposta: 'talvez', em: 3 }],
    });
    expect(b.respostas).toHaveLength(2);
    expect(resumoRespostas(b)).toBe('1 dentro · 1 em 10 min');
  });
});

describe('celular', () => {
  it('troca o link stackcall://aparelho pelo endereço do app web', () => {
    const codigo = 'a'.repeat(64);
    expect(enderecoCelular(`stackcall://aparelho?servidor=https%3A%2F%2Fgalera.test&codigo=${codigo}`))
      .toBe(`https://galera.test/app/#entrar=${codigo}`);
    expect(enderecoCelular('stackcall://aparelho?servidor=https%3A%2F%2Fgalera.test')).toBeNull();
  });

  it('lê o convite ou o código do endereço e limpa a barra', () => {
    history.replaceState(null, '', '/app/#convite=abc123XYZ');
    expect(linkDoEndereco()).toEqual({ servidor: location.origin, codigo: 'abc123XYZ', aparelho: false });
    expect(location.hash).toBe('');
    history.replaceState(null, '', `/app/#entrar=${'f'.repeat(64)}`);
    expect(linkDoEndereco()?.aparelho).toBe(true);
    history.replaceState(null, '', '/app/#convite=<script>');
    expect(linkDoEndereco()).toBeNull();
  });
});

describe('troca de comunidade (fase 2, item 4)', () => {
  it('drops the old list at once and ignores a late answer from the community left behind', async () => {
    const { renderHook, waitFor, act } = await import('@testing-library/react');
    const { useBoras } = await import('./bora');
    const b = (id: string) => lerBora({ id, autor: 'x', criado_em: 1, expira_em: 9e9 });
    let soltarVelha!: (v: ReturnType<typeof b>[]) => void;
    const velha = { boras: () => new Promise((r) => (soltarVelha = r)) } as never;
    const nova = { boras: async () => [b('cs')] } as never;
    const { result, rerender } = renderHook(({ srv }) => useBoras(srv, 'eu', [], () => null, true), { initialProps: { srv: velha } });
    rerender({ srv: nova });
    await waitFor(() => expect(result.current.boras.map((x) => x.id)).toEqual(['cs']));
    await act(async () => soltarVelha([b('galera')]));
    expect(result.current.boras.map((x) => x.id)).toEqual(['cs']);
  });
});

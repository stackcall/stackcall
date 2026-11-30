import { AJUSTES, PAGINAS, buscarAjustes } from './buscaConfig';
import { TAREFAS, linhasPara } from './ajuda';

test('every task is in the search, and its button goes to a page that exists', () => {
  const paginas = new Set(PAGINAS.map((p) => p.id));
  for (const t of TAREFAS) {
    expect(AJUSTES.some((a) => a.id === `ajuda-${t.id}` && a.pagina === 'ajuda')).toBe(true);
    if (t.destino) expect(paginas.has(t.destino.pagina)).toBe(true);
    // Every platform gets at least one sentence.
    for (const p of ['app', 'navegador', 'celular'] as const) expect(linhasPara(t, p).length).toBeGreaterThan(0);
  }
});

test('tasks the settings never answered now have a result', () => {
  for (const [busca, id] of [['transmitir', 'ajuda-transmitir'], ['assistir', 'ajuda-assistir'], ['cutucar', 'ajuda-cutucar'],
    ['bora', 'ajuda-cutucar'], ['diagnostico', 'ajuda-diagnostico'], ['baixar', 'ajuda-baixar'], ['esqueci a senha', 'ajuda-entrar']]) {
    expect(buscarAjustes(busca).map((a) => a.id)).toContain(id);
  }
});

test('the phone is told it does not stream; the browser, that it streams without game audio', () => {
  const t = TAREFAS.find((x) => x.id === 'transmitir')!;
  expect(linhasPara(t, 'celular').map((l) => l.texto).join(' ')).toContain('O celular não transmite');
  expect(linhasPara(t, 'navegador').map((l) => l.texto).join(' ')).toContain('sem o som do jogo');
});

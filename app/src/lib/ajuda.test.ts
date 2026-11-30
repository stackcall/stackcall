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

test('the palette hint follows the keyboard: ⌘K on a Mac, Ctrl+K elsewhere', async () => {
  const { teclaPaleta } = await import('./ajuda');
  const ua = vi.spyOn(navigator, 'userAgent', 'get');
  ua.mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Safari/605');
  expect(teclaPaleta()).toBe('⌘K');
  ua.mockReturnValue('Mozilla/5.0 (Windows NT 10.0) Chrome/130');
  expect(teclaPaleta()).toBe('Ctrl+K');
  ua.mockRestore();
});

test('"Baixe o app" shows only in a Windows browser and hides for 30 days after "Agora não"', async () => {
  const { mostrarBaixarApp, adiarBaixarApp } = await import('./ajuda');
  localStorage.clear();
  const win = 'Mozilla/5.0 (Windows NT 10.0) Chrome/130';
  expect(mostrarBaixarApp('navegador', win, 1000)).toBe(true);
  expect(mostrarBaixarApp('navegador', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Safari/605', 1000)).toBe(false);
  expect(mostrarBaixarApp('celular', win, 1000)).toBe(false);
  expect(mostrarBaixarApp('app', win, 1000)).toBe(false);
  adiarBaixarApp(1000);
  expect(mostrarBaixarApp('navegador', win, 1000 + 29 * 86_400_000)).toBe(false);
  expect(mostrarBaixarApp('navegador', win, 1000 + 30 * 86_400_000)).toBe(true);
});

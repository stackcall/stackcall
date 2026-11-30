import { textoDiagnostico, textoMotivo } from './diagnostico';

test('plain text: one line per sample, null fields as "—"', () => {
  const texto = textoDiagnostico([
    { fps_captura: 60, fps_codificado: 59.6, fps_sdk: 59.6, descartados: 2, encode_p95_ms: 4.25, kbps_pedido: 12000, kbps_aplicado: 11500, kbps_rtp: 11250.7, caminho: 'gpu' },
    { fps_captura: 30, fps_codificado: null, fps_sdk: null, descartados: 0, encode_p95_ms: null, kbps_pedido: null, kbps_aplicado: null, kbps_rtp: null, caminho: null },
  ]);
  expect(texto.split('\n')).toEqual([
    'Diagnóstico da transmissão (Stackcall)',
    '# | FPS captura | FPS codificado | FPS SDK | Descartados | Encode p95 (ms) | kbps pedido | kbps aplicado | kbps RTP | Caminho',
    '1 | 60,0 | 59,6 | 59,6 | 2 | 4,3 | 12.000 | 11.500 | 11.251 | GPU',
    '2 | 30,0 | — | — | 0 | — | — | — | — | —',
    '',
  ]);
});

test('reasons from the core read as sentences; anything unknown is "indisponível"', () => {
  expect(textoMotivo('ocupado')).toMatch(/em andamento/);
  expect(textoMotivo('encerrado')).toMatch(/terminou/);
  expect(textoMotivo('qualquer')).toBe(textoMotivo('indisponivel'));
});

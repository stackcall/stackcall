import { descreverEfetivo, qualidadeDe } from './replayTexto';

test('describes what the replay really records', () => {
  expect(descreverEfetivo({ origem: 'transmissao', codec: 'av1', largura: 1920, altura: 1080, fps: 60, duracao: 57.6 }))
    .toBe('1080p60 · AV1 · últimos 58 s · da transmissão');
  expect(descreverEfetivo({ origem: 'local', codec: 'h264', largura: 1280, altura: 720, fps: 30, duracao: 60 }))
    .toBe('720p30 · H.264 · últimos 60 s · da tela');
  expect(qualidadeDe({ origem: 'transmissao', codec: 'h264', largura: 3840, altura: 2160, fps: 30, duracao: 10 })).toBe('4K30 · H.264');
  expect(descreverEfetivo(null)).toBe('parado');
});

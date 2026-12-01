import { describe, expect, it } from 'vitest';
import { alertaDetalhes, decodificaNaPlaca, lerDetalhes, rotulosDetalhes, textoDetalhes } from './detalhesImagem';

const relatorio = (video: Record<string, unknown>) =>
  new Map<string, unknown>([
    ['C1', { type: 'codec', id: 'C1', mimeType: 'video/AV1' }],
    ['V1', { type: 'inbound-rtp', kind: 'video', codecId: 'C1', ...video }],
    ['A1', { type: 'inbound-rtp', kind: 'audio', packetsLost: 99 }],
  ]) as unknown as RTCStatsReport;

const base = {
  decoderImplementation: 'libdav1d', powerEfficientDecoder: false, frameWidth: 1920, frameHeight: 1080, framesPerSecond: 41.6,
  framesDropped: 30, framesDecoded: 970, freezeCount: 3, totalFreezesDuration: 2.25, packetsLost: 5, packetsReceived: 995,
  jitter: 0.0123, bytesReceived: 1_000_000,
};

describe('lerDetalhes', () => {
  it('converte os stats de vídeo recebido em rótulos claros', () => {
    const d = lerDetalhes(relatorio(base), null, 0)!;
    expect(rotulosDetalhes(d)).toEqual([
      ['Codec', 'AV1'],
      ['Decodifica no', 'processador'],
      ['Decodificador', 'libdav1d'],
      ['Resolução', '1920×1080'],
      ['Quadros por segundo', '42'],
      ['Recebendo', 'medindo'],
      ['Quadros perdidos', '30 (3,0%)'],
      ['Travadas', '3 (2,3 s no total)'],
      ['Pacotes perdidos', '5 (0,5%)'],
      ['Variação de chegada', '12 ms'],
    ]);
    expect(alertaDetalhes(d)).toBe('Seu computador está decodificando no processador; a imagem pode travar.');
  });

  it('calcula a taxa recebida a partir da leitura anterior', () => {
    const antes = lerDetalhes(relatorio(base), null, 0)!;
    const d = lerDetalhes(relatorio({ ...base, bytesReceived: 3_000_000 }), antes, 2000)!;
    expect(d.mbps).toBeCloseTo(8);
    expect(rotulosDetalhes(d)[5]).toEqual(['Recebendo', '8,0 Mb/s']);
  });

  it('placa de vídeo, ou sem quadros perdidos, não mostra o alerta', () => {
    expect(alertaDetalhes(lerDetalhes(relatorio({ ...base, powerEfficientDecoder: true }), null, 0)!)).toBeNull();
    expect(alertaDetalhes(lerDetalhes(relatorio({ ...base, framesDropped: 0 }), null, 0)!)).toBeNull();
  });

  it('sem vídeo recebido devolve null', () => {
    expect(lerDetalhes(new Map() as unknown as RTCStatsReport, null, 0)).toBeNull();
  });

  it('o texto copiado traz a tela e as linhas', () => {
    const t = textoDetalhes(lerDetalhes(relatorio(base), null, 0)!, 'Rafa');
    expect(t.split('\n')[0]).toBe('Detalhes da imagem (tela de Rafa)');
    expect(t).toContain('Decodifica no: processador');
    expect(t.endsWith('a imagem pode travar.')).toBe(true);
  });
});

describe('decodificaNaPlaca', () => {
  it('usa powerEfficientDecoder e, sem ele, o nome do decodificador', () => {
    expect(decodificaNaPlaca('libvpx', true)).toBe(true);
    expect(decodificaNaPlaca('ExternalDecoder (D3D11VideoDecoder)', undefined)).toBe(true);
    expect(decodificaNaPlaca('libvpx', undefined)).toBe(false);
    expect(decodificaNaPlaca('', undefined)).toBeNull();
  });
});

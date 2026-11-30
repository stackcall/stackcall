/**
 * "Diagnóstico da transmissão" (contract with the core, PR #63): five samples of what the stream really does,
 * per stage. A field the core cannot measure comes as null and reads "—".
 */
export type AmostraDiagnostico = {
  fps_captura?: number | null;
  fps_codificado?: number | null;
  fps_sdk?: number | null;
  descartados?: number | null;
  encode_p95_ms?: number | null;
  kbps_pedido?: number | null;
  kbps_aplicado?: number | null;
  kbps_rtp?: number | null;
  caminho?: 'gpu' | 'cpu' | null;
};

export type MotivoDiagnostico = 'ocupado' | 'encerrado' | 'indisponivel';
const MOTIVOS: Record<MotivoDiagnostico, string> = {
  ocupado: 'Já há um diagnóstico em andamento. Espere ele terminar.',
  encerrado: 'A transmissão terminou antes do fim do diagnóstico.',
  indisponivel: 'O diagnóstico não está disponível nesta transmissão.',
};
export const SEM_RESPOSTA = 'O núcleo não respondeu ao diagnóstico. Tente de novo.';
export const textoMotivo = (motivo: string) => MOTIVOS[motivo as MotivoDiagnostico] ?? MOTIVOS.indisponivel;

const num = (v: number | null | undefined, casas = 0) =>
  typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString('pt-BR', { maximumFractionDigits: casas, minimumFractionDigits: casas }) : '—';

/** Columns of the table and of the copied text, in this order. */
export const COLUNAS: { titulo: string; valor(a: AmostraDiagnostico): string }[] = [
  { titulo: 'FPS captura', valor: (a) => num(a.fps_captura, 1) },
  { titulo: 'FPS codificado', valor: (a) => num(a.fps_codificado, 1) },
  { titulo: 'FPS SDK', valor: (a) => num(a.fps_sdk, 1) },
  { titulo: 'Descartados', valor: (a) => num(a.descartados) },
  { titulo: 'Encode p95 (ms)', valor: (a) => num(a.encode_p95_ms, 1) },
  { titulo: 'kbps pedido', valor: (a) => num(a.kbps_pedido) },
  { titulo: 'kbps aplicado', valor: (a) => num(a.kbps_aplicado) },
  { titulo: 'kbps RTP', valor: (a) => num(a.kbps_rtp) },
  { titulo: 'Caminho', valor: (a) => (a.caminho === 'gpu' ? 'GPU' : a.caminho === 'cpu' ? 'CPU' : '—') },
];

/** Plain text to paste in a chat or an issue: one line per sample, columns separated by " | ". */
export function textoDiagnostico(amostras: AmostraDiagnostico[]) {
  const linhas = [['#', ...COLUNAS.map((c) => c.titulo)], ...amostras.map((a, i) => [String(i + 1), ...COLUNAS.map((c) => c.valor(a))])];
  return `Diagnóstico da transmissão (Stackcall)\n${linhas.map((l) => l.join(' | ')).join('\n')}\n`;
}

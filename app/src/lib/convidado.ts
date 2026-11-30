/** Texts for a guest's access (docs/specs/convidado.md): `ate` is the Unix second it ends. */

const hhmm = (d: Date) => d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const mesmoDia = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** "21:40", "amanhã 21:40" or "02/12 21:40": access starts 24 h long, so it usually ends tomorrow. */
export function acessoAte(ate: number, agora = new Date()) {
  const fim = new Date(ate * 1000);
  if (mesmoDia(fim, agora)) return hhmm(fim);
  const amanha = new Date(agora);
  amanha.setDate(agora.getDate() + 1);
  if (mesmoDia(fim, amanha)) return `amanhã ${hhmm(fim)}`;
  return `${fim.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${hhmm(fim)}`;
}

/** Time left, rounded up: "23 h", "40 min", "acabou". */
export function faltaAcesso(ate: number, agora = Date.now()) {
  const min = Math.ceil((ate * 1000 - agora) / 60_000);
  if (min <= 0) return 'acabou';
  return min >= 60 ? `${Math.ceil(min / 60)} h` : `${min} min`;
}

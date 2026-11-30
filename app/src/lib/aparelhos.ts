/** Texts for Configurações › Aparelhos. Times are Unix seconds, like the porteiro sends them. */

const mesmoDia = (a: Date, b: Date) => a.toDateString() === b.toDateString();
export const dataCurta = (s: number) => new Date(s * 1000).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });

/** Last use: "agora", "há 12 min", "há 3 h", "ontem 21:40" or "25/11/2026". */
export function usadoEm(s: number, agora = new Date()) {
  const quando = new Date(s * 1000);
  const min = Math.floor((agora.getTime() - quando.getTime()) / 60_000);
  if (min < 2) return 'agora';
  if (min < 60) return `há ${min} min`;
  if (mesmoDia(quando, agora)) return `há ${Math.floor(min / 60)} h`;
  const ontem = new Date(agora);
  ontem.setDate(agora.getDate() - 1);
  if (mesmoDia(quando, ontem)) return `ontem ${quando.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
  return dataCurta(s);
}

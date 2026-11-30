import type { Servidor, Usuario } from './servidor';

export const CONSULTA_MS = 2500;

/**
 * PC app waiting for the short code to be authorized in a signed-in browser (docs/specs/conta.md):
 * polls every 2.5 s until signed in or expired. A network error keeps polling (the browser step
 * takes a while). Returns `parar`.
 */
export function esperarCodigo(servidor: Servidor, consulta: string, eventos: { aoEntrar(eu: Usuario): void; aoVencer(): void }, intervalo = CONSULTA_MS) {
  let vivo = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const proxima = () => {
    if (vivo) timer = setTimeout(rodar, intervalo);
  };
  async function rodar() {
    try {
      const r = await servidor.consultarCodigo(consulta);
      if (!vivo) return;
      if (r.estado === 'entrou') return eventos.aoEntrar(r.eu);
      if (r.estado === 'vencido') return eventos.aoVencer();
    } catch {
      // shortcut: errors are retried silently; the code's own expiry ends the wait.
    }
    proxima();
  }
  proxima();
  return () => {
    vivo = false;
    clearTimeout(timer);
  };
}

/** "vale por mais 9 min" until the last minute, then "vale por menos de 1 min". */
export function validadeCodigo(expiraEm: number, agora = Date.now() / 1000) {
  const min = Math.floor((expiraEm - agora) / 60);
  return min >= 1 ? `Vale por mais ${min} min.` : 'Vale por menos de 1 min.';
}

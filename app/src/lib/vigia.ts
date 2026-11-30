import { ApiError, type Bora, type Pessoa, type Servidor } from './servidor';
import { cutucadasPendentes } from './cutucadas';
import type { Cutucada } from './cutucar';

/**
 * Notices from the other saved servers (docs/specs/multiservidor.md, item 4), desktop only.
 * Every 30 s, for each server that is not open: who is in a call, pokes waiting for me (the
 * porteiro hands each one once, on my own profile) and new Bora? calls. Two requests per server.
 * The chat lives in LiveKit, not on the server: unread messages elsewhere cannot be counted.
 */
export const VIGIA_MS = 30_000;

export type EstadoServidor = { call: boolean; avisos: number; semSessao: boolean };
export type ServidorVigiado = { url: string; nome: string };
export type CutucadaDeOutro = Cutucada & { servidor: ServidorVigiado };

export type Eventos = {
  aoCutucada(c: CutucadaDeOutro): void;
  aoBora(b: Bora, autor: string, servidor: ServidorVigiado): void;
  /** A friend went from no call to a call there. */
  aoEntrouCall(p: Pessoa, servidor: ServidorVigiado): void;
  aoMudar(estado: Map<string, EstadoServidor>): void;
};

export function criarVigia(servidores: () => ServidorVigiado[], servidorDe: (url: string) => Servidor, eventos: Eventos, intervalo = VIGIA_MS) {
  const estado = new Map<string, EstadoServidor>();
  // Last seen state per server: the first round only records (no burst of notices at startup).
  const vistos = new Map<string, { salas: Map<string, string | null>; boras: Set<string> }>();
  let vivo = true;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function olhar(s: ServidorVigiado) {
    const srv = servidorDe(s.url);
    const atual = estado.get(s.url) ?? { call: false, avisos: 0, semSessao: false };
    try {
      const [pessoas, boras] = await Promise.all([srv.pessoas(), srv.boras().catch(() => [] as Bora[])]);
      const eu = pessoas.find((p) => p.cutucadas !== undefined);
      const antes = vistos.get(s.url);
      // Pokes are consumed by this read: each one is new.
      const cutucadas = eu ? cutucadasPendentes(pessoas, eu.id, []) : [];
      for (const c of cutucadas) eventos.aoCutucada({ ...c, servidor: s });
      let novasBoras = 0;
      for (const b of boras) {
        if (antes && !antes.boras.has(b.id) && b.autor !== eu?.id) {
          novasBoras++;
          eventos.aoBora(b, pessoas.find((p) => p.id === b.autor)?.nome ?? 'Alguém', s);
        }
      }
      if (antes) {
        for (const p of pessoas) {
          if (p.amigo && p.online && p.sala && !antes.salas.get(p.id)) eventos.aoEntrouCall(p, s);
        }
      }
      vistos.set(s.url, { salas: new Map(pessoas.map((p) => [p.id, p.online ? p.sala : null])), boras: new Set(boras.map((b) => b.id)) });
      estado.set(s.url, { call: pessoas.some((p) => p.online && !!p.sala), avisos: atual.avisos + cutucadas.length + novasBoras, semSessao: false });
    } catch (e) {
      // A dead session there marks the icon; any other error keeps the last state until next round.
      if (e instanceof ApiError && e.status === 401) estado.set(s.url, { ...atual, call: false, semSessao: true });
    }
  }

  async function rodada() {
    const lista = servidores();
    for (const url of [...estado.keys()]) if (!lista.some((s) => s.url === url)) estado.delete(url);
    await Promise.all(lista.map(olhar));
    if (!vivo) return;
    eventos.aoMudar(new Map(estado));
    timer = setTimeout(() => void rodada(), intervalo);
  }
  void rodada();

  return {
    /** The server was opened: its notices were seen. */
    limpar(url: string) {
      const e = estado.get(url);
      if (e) estado.set(url, { ...e, avisos: 0 });
      eventos.aoMudar(new Map(estado));
    },
    parar() {
      vivo = false;
      clearTimeout(timer);
    },
  };
}

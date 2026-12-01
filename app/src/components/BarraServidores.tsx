import { corDe } from './Avatar';
import { Icone } from './Icone';
import { chaveServidor, iniciaisServidor } from '../lib/servidores';

export type ItemServidor = {
  url: string;
  nome: string;
  /** Phase 2: one square per (origin, community); absent on an older instance (one square per origin). */
  comunidade?: string;
  /** The default community keeps the legacy routes (lib/servidor.ts). */
  padrao?: boolean;
  atual: boolean;
  /** Someone in a call there (lib/vigia.ts, desktop only). */
  call?: boolean;
  /** Pokes and Bora? not seen yet. */
  avisos?: number;
  /** That server's session ended: the icon asks to sign in again. */
  semSessao?: boolean;
};

/**
 * Server bar (docs/specs/multiservidor.md, item 1): one square per saved server (per community on a
 * phase 2 instance), the open one marked
 * with an ink bar (red is only for actions and "no ar"), then + (create a community, or another server's
 * invite) and ? (Como usar). The web app belongs to its own server: its + only exists to create a community.
 */
export function BarraServidores({ servidores, web, comunidades = false, onTrocar, onAdicionar, onAjuda }: {
  /** `comunidades`: the open instance has communities, so the web app gets the + too (create one there). */
  servidores: ItemServidor[]; web: boolean; comunidades?: boolean; onTrocar(url: string, comunidade?: string): void; onAdicionar(): void; onAjuda(): void;
}) {
  return (
    <nav aria-label="Servidores" className="flex min-h-0 flex-col items-center gap-3 overflow-y-auto py-1">
      {servidores.map((s) => {
        const extra = [s.call && 'tem gente em call', s.avisos && `${s.avisos} ${s.avisos === 1 ? 'aviso' : 'avisos'}`, s.semSessao && 'entre de novo'].filter(Boolean).join(', ');
        return (
          <span key={chaveServidor(s.url, s.comunidade)} className="relative flex">
            {s.atual && <span aria-hidden="true" className="absolute top-2 bottom-2 -left-3 w-1 bg-texto" />}
            <button type="button" onClick={() => !s.atual && onTrocar(s.url, s.comunidade)} aria-current={s.atual ? 'true' : undefined}
              aria-label={`${s.nome}${s.atual ? ', aberto' : ''}${extra ? `, ${extra}` : ''}`} title={s.nome}
              className={`grid size-11 place-items-center border border-texto font-display text-[17px] text-[#111] ${s.atual ? 'outline-2 outline-offset-2 outline-texto' : 'hover:outline-1 hover:outline-offset-2 hover:outline-texto'} ${s.semSessao ? 'opacity-60' : ''}`}
              style={{ background: corDe(chaveServidor(s.url, s.comunidade)) }}>
              {iniciaisServidor(s.nome)}
            </button>
            {s.call && <span aria-hidden="true" className="absolute -top-1.5 -right-1.5 size-3 border border-[#111] bg-lima" />}
            {!!s.avisos && (
              <span aria-hidden="true" className="absolute -right-2 -bottom-2 grid h-[18px] min-w-[18px] place-items-center border border-[#111] bg-lima px-1 font-mono text-[11px] font-bold text-[#111]">
                {s.avisos > 9 ? '9+' : s.avisos}
              </span>
            )}
          </span>
        );
      })}
      <span aria-hidden="true" className="h-px w-7 shrink-0 bg-borda" />
      {(!web || comunidades) && (
        <button type="button" className="btn btn-icone size-11 shrink-0" aria-label={comunidades ? 'Criar comunidade ou colar convite' : 'Entrar em outro servidor'}
          title={comunidades ? 'Criar comunidade ou colar convite' : 'Entrar em outro servidor'} onClick={onAdicionar}>
          <Icone nome="mais" />
        </button>
      )}
      <button type="button" className="btn btn-icone size-11 shrink-0 font-bold" aria-label="Como usar o Stackcall" title="Como usar" onClick={onAjuda}>?</button>
    </nav>
  );
}

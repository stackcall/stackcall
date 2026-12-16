import { useState } from 'react';
import { naWeb } from '../lib/ambiente';
import type { PaginaId } from '../lib/buscaConfig';
import { esconderPassos, lerPassos, passosOcultos } from '../lib/passos';

/** Lobby checklist before the first night (lib/passos.ts). Leaves when everything is done or on "Esconder". */
export function PrimeirosPassos({ onAbrir, recolhido = false }: { recolhido?: boolean; onAbrir(pagina: PaginaId): void }) {
  const [aberto, setAberto] = useState(!recolhido);
  const [oculto, setOculto] = useState(passosOcultos);
  const passos = lerPassos(naWeb());
  const feitos = passos.filter((p) => p.feito).length;
  // Done or hidden: only the way to "Como usar" stays in the lobby.
  if (oculto || feitos === passos.length) {
    return <button type="button" className="btn btn-fant self-start" onClick={() => onAbrir('ajuda')}>Como usar o Stackcall</button>;
  }
  return (
    <section className="janela" aria-labelledby="passos-titulo">
      <button type="button" className="flex min-h-11 w-full items-center gap-3 border-0 bg-transparent px-4 text-texto hover:bg-superficie-alta"
        aria-expanded={aberto} onClick={() => setAberto(!aberto)}>
        <b id="passos-titulo" className="rotulo">Primeiros passos</b>
        <span className="text-[13px]">{feitos} de {passos.length}</span>
        <span aria-hidden="true" className="ml-auto text-xl">{aberto ? '−' : '+'}</span>
      </button>
      <ol hidden={!aberto} className="m-0 list-none border-t border-borda p-0">
        {passos.map((p, i) => (
          <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-borda px-4 py-3 first:border-t-0">
            <span aria-hidden="true" className={`grid size-7 shrink-0 place-items-center border border-texto font-mono text-[13px] font-bold ${p.feito ? 'bg-texto text-superficie' : ''}`}>
              {p.feito ? '✓' : i + 1}
            </span>
            <div className="flex min-w-0 flex-1 basis-[220px] flex-col gap-0.5">
              <b className={p.feito ? 'text-texto-fraco' : ''}>{p.titulo}{p.feito && <span className="sr-only"> (feito)</span>}</b>
              <span className="text-[13px] text-texto-fraco">{p.texto}</span>
            </div>
            {!p.feito && <button type="button" className="btn max-md:ml-11" onClick={() => onAbrir(p.pagina)}>{p.acao}</button>}
          </li>
        ))}
      </ol>
      <div className={aberto ? "flex justify-between border-t border-borda px-2 py-1" : "hidden"} hidden={!aberto}>
        <button type="button" className="btn btn-fant btn-sm max-md:min-h-11" onClick={() => onAbrir('ajuda')}>Como usar o Stackcall</button>
        <button type="button" className="btn btn-fant btn-sm max-md:min-h-11" onClick={() => { esconderPassos(); setOculto(true); }}>Esconder</button>
      </div>
    </section>
  );
}

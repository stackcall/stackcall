import { Avatar } from './Avatar';
import { Icone } from './Icone';
import type { Pessoa, Sala, Usuario } from '../lib/servidor';
import { teclaPaleta } from '../lib/ajuda';

const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

/** Where "Você" (mic, sound, Transmitir) lands when a room is open (screens/sala/Sala.tsx portals into it). */
export const SLOT_VOCE = 'slot-voce';

/**
 * Rooms column of the desktop shell (docs/specs/multiservidor.md): the server, its actions, every room
 * with who is in it (like voice rooms), the people outside any call, and "Você" at the foot.
 */
export function ColunaSalas({ nomeServidor, salas, sala, pessoas, eu, onSala, onConfig, onPerfil, onBusca, onClipes, onBora, onCartao }: {
  nomeServidor: string; salas: Sala[]; sala: string | null; pessoas: Pessoa[]; eu: Usuario;
  onSala(id: string): void; onConfig(): void; onPerfil(): void; onBusca(): void; onClipes?(): void; onBora?(): void; onCartao(id: string): void;
}) {
  const porSala = new Map<string, Pessoa[]>();
  for (const p of pessoas) if (p.online && p.sala) porSala.set(p.sala, [...(porSala.get(p.sala) ?? []), p]);
  const fora = pessoas.filter((p) => p.id !== eu.id && !(p.online && p.sala && salas.some((s) => s.id === p.sala)))
    .sort((a, b) => Number(b.online) - Number(a.online) || a.nome.localeCompare(b.nome));
  const online = fora.filter((p) => p.online).length;

  return (
    <aside aria-label={`Servidor ${nomeServidor}`} className="janela flex min-h-0 flex-col">
      <div className="flex items-center gap-1 border-b border-borda py-1.5 pr-1.5 pl-3">
        {/* Community names run longer than "Galera": a long one drops a size and takes two lines instead of an ellipsis. */}
        <h2 className={`m-0 line-clamp-2 min-w-0 flex-1 break-words leading-none ${nomeServidor.length > 9 ? 'text-[18px]' : 'text-[24px]'}`} title={nomeServidor}>{nomeServidor}</h2>
        <button type="button" className="btn btn-fant btn-icone" aria-label={`Buscar sala, pessoa ou ajuste (${teclaPaleta()})`} title={`Buscar (${teclaPaleta()})`} onClick={onBusca}><Icone nome="busca" /></button>
        {onClipes && <button type="button" className="btn btn-fant btn-icone" aria-label="Clipes" title="Clipes" onClick={onClipes}><Icone nome="filme" /></button>}
        <button type="button" className="btn btn-fant btn-icone" aria-label="Configurações" title="Configurações" onClick={onConfig}><Icone nome="ajustes" /></button>
      </div>
      {onBora && (
        <div className="border-b border-borda p-2.5">
          <button type="button" className="btn w-full border-lima" title="Chamar a galera para jogar" onClick={onBora}><Icone nome="voz" />Bora?</button>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto py-2">
        <span className="rotulo px-3 pb-1">Salas</span>
        <ul className="m-0 list-none p-0">
          {salas.map((s) => {
            const quem = porSala.get(s.id) ?? [];
            const n = Math.max(s.pessoas, quem.length);
            const ativa = s.id === sala;
            return (
              <li key={s.id}>
                <button type="button" onClick={() => onSala(s.id)} aria-current={ativa ? 'true' : undefined}
                  aria-label={`Sala ${s.nome}, ${plural(n, 'pessoa', 'pessoas')}${s.noAr ? ', alguém no ar' : ''}${ativa ? ', você está aqui' : ''}`}
                  className={`flex min-h-9 w-full items-center gap-2 border-0 px-3 text-left font-bold ${ativa ? 'bg-texto text-superficie' : 'bg-transparent hover:bg-superficie-alta'}`}>
                  <span aria-hidden="true" className={`size-2 shrink-0 ${s.noAr ? 'bg-destaque' : n ? 'bg-lima outline outline-1 outline-texto' : 'border border-texto-fraco'}`} />
                  <span className="min-w-0 flex-1 truncate">{s.nome}</span>
                  {n > 0 && <span className="font-mono text-[12px] font-medium tabular-nums">{n}</span>}
                </button>
                {quem.length > 0 && (
                  <ul aria-label={`Quem está em ${s.nome}`} className="m-0 flex list-none flex-col p-0 pb-1">
                    {quem.map((p) => (
                      <li key={p.id}>
                        <button type="button" onClick={() => onCartao(p.id)} className="flex min-h-8 w-full items-center gap-2 border-0 bg-transparent py-0.5 pr-3 pl-7 text-left text-[13px] hover:bg-superficie-alta">
                          <Avatar pessoa={p} tamanho={20} />
                          <span className="min-w-0 truncate">{p.id === eu.id ? `${p.nome} (você)` : p.nome}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
        {fora.length > 0 && (
          <details className="mt-2 border-t border-borda pt-2" open>
            <summary className="rotulo flex min-h-8 cursor-pointer items-center px-3">Galera · {online} fora de call</summary>
            <ul className="m-0 list-none p-0">
              {fora.map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => onCartao(p.id)} className={`flex min-h-8 w-full items-center gap-2 border-0 bg-transparent px-3 text-left text-[13px] hover:bg-superficie-alta ${p.online ? '' : 'text-texto-fraco'}`}>
                    <Avatar pessoa={p} tamanho={20} className={p.online ? '' : 'opacity-60'} />
                    <span className="min-w-0 flex-1 truncate">{p.nome}</span>
                    <span className="truncate text-[12px] text-texto-fraco">{p.online ? p.jogo ?? '' : 'offline'}</span>
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <div id={SLOT_VOCE} className="empty:hidden" />
      <button type="button" onClick={onPerfil} className="flex min-h-12 items-center gap-2.5 border-0 border-t border-texto bg-superficie px-3 text-left hover:bg-superficie-alta" aria-label="Seu perfil">
        <Avatar pessoa={eu} tamanho={30} />
        <span className="min-w-0 flex-1 truncate font-bold">{eu.nome}</span>
        <span className="rotulo">perfil</span>
      </button>
    </aside>
  );
}

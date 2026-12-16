import { CopiarLinkApp } from './CopiarLinkApp';
import { useRef, useState } from 'react';
import type { Convite, TipoConvite } from '../lib/servidor';
import { Popover, type Ancora } from '../screens/sala/Popover';
import { Icone } from './Icone';
import { BlocoBeta } from './Beta';
import { Qr } from './Qr';

export type CriarConvite = (opcoes: { tipo: TipoConvite; salaId: string | null }) => Promise<Convite>;

const TIPOS: { id: TipoConvite; nome: string; texto: string }[] = [
  { id: 'convidado', nome: 'Convidado (24 h)', texto: 'Pode falar e assistir por 24 h. Não pode transmitir a tela.' },
  { id: 'membro', nome: 'Amigo fixo', texto: 'Entra no grupo sem prazo e pode transmitir a tela.' },
];

const validade = (c: Convite) => {
  const ate = new Date(c.expiraEm);
  const quando = Number.isNaN(ate.getTime()) ? ''
    : ` até ${ate.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${ate.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
  return `Vale ${c.usosMax === 1 ? 'uma vez' : `para ${c.usosMax} pessoas`}${quando}.`;
};

/**
 * "Convidar": guest for 24 h or fixed friend, a link that lands in `sala`, with Copiar and its QR code.
 * Guests are only for the owner and admins (`podeConvidado`): the porteiro refuses group links to members.
 */
export function PainelConvidar({ ancora, sala, podeConvidado, criar, onFechar }: {
  ancora: Ancora; sala: { id: string; nome: string } | null; podeConvidado: boolean; criar: CriarConvite; onFechar(): void;
}) {
  const tipos = podeConvidado ? TIPOS : TIPOS.filter((t) => t.id === 'membro');
  const [tipo, setTipo] = useState<TipoConvite>(tipos[0].id);
  const [convite, setConvite] = useState<Convite | null>(null);
  const [estado, setEstado] = useState<'' | 'gerando' | 'copiado' | 'sem-copia' | { erro: string }>('');
  const campo = useRef<HTMLInputElement>(null);

  async function gerar() {
    setEstado('gerando');
    try {
      const c = await criar({ tipo, salaId: sala?.id ?? null });
      if (!c.link) throw new Error('O servidor não devolveu o link do convite.');
      setConvite(c);
      setEstado('');
    } catch (e) {
      setEstado({ erro: e instanceof Error ? e.message : String(e) });
    }
  }

  async function copiar() {
    if (!convite?.link) return;
    try {
      await navigator.clipboard.writeText(convite.link);
      setEstado('copiado');
    } catch {
      // Clipboard refused (Safari without a gesture, http): leave the link selected to copy by hand.
      campo.current?.select();
      setEstado('sem-copia');
    }
  }

  return (
    <Popover ancora={ancora} onFechar={onFechar} rotulo="Convidar" className="flex w-[400px] max-w-[calc(100vw-16px)] flex-col">
      <div className="barra">Convidar<span className="ml-auto truncate font-medium normal-case">{sala ? `cai em ${sala.nome}` : tipo === 'convidado' ? 'cai na primeira sala' : 'cai no saguão'}</span></div>
      <div className="flex max-h-[calc(100dvh-80px)] flex-col gap-3 overflow-y-auto p-4">
        <fieldset disabled={estado === 'gerando'} className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-2 p-0 font-bold">Quem vai entrar</legend>
          {tipos.map((t) => (
            <label key={t.id} className={`flex min-h-11 cursor-pointer items-start gap-3 border px-3 py-2 ${tipo === t.id ? 'border-texto bg-superficie-alta' : 'border-borda'}`}>
              <input type="radio" name="tipo-convite" value={t.id} checked={tipo === t.id} className="mt-1 accent-[var(--color-destaque)]"
                onChange={() => { setTipo(t.id); setConvite(null); setEstado(''); }} />
              <span className="flex flex-col">
                <b>{t.nome}</b>
                <span className="text-[13px] text-texto-fraco">{t.texto}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {convite?.link ? (
          <div className="flex flex-col gap-3">
            <label htmlFor="link-convite" className="font-bold">Link do convite</label>
            <div className="flex gap-2">
              <input id="link-convite" ref={campo} className="campo min-w-0 flex-1 font-mono text-[13px]" value={convite.link} readOnly
                onFocus={(e) => e.currentTarget.select()} aria-describedby="convite-validade" />
              <button type="button" className="btn btn-prim" onClick={() => void copiar()}><Icone nome="link" tamanho={16} />Copiar</button>
            </div>
            <p id="convite-validade" className="m-0 text-[13px] text-texto-fraco">{validade(convite)}</p>
            {estado === 'copiado' && <p role="status" className="m-0 text-[13px]">Link copiado.</p>}
            {estado === 'sem-copia' && <p role="alert" className="m-0 text-[13px] text-perigo">Não deu para copiar sozinho. O link está selecionado: copie com Ctrl+C (⌘C no Mac).</p>}
            <div className="flex items-center gap-3">
              <Qr texto={convite.link} rotulo="QR code do convite" className="size-[132px]" />
              <p className="m-0 text-[13px] text-texto-fraco">Quem está do seu lado aponta a câmera do celular para o código e entra pelo navegador.</p>
            </div>
            <div className="flex flex-col gap-2 border-t border-borda pt-3">
              <p className="m-0 text-[13px]"><b>Vai usar no Windows?</b> Mande também o link do app. {tipo === 'convidado' ? 'Para transmitir, a pessoa precisa de um convite de amigo fixo.' : 'O app permite transmitir com o som do jogo.'}</p>
              <CopiarLinkApp />
            </div>
            <details className="border border-borda px-3 py-2 text-[13px]">
              <summary className="cursor-pointer font-bold">O que a pessoa vai encontrar</summary>
              <div className="mt-2"><BlocoBeta /></div>
            </details>
          </div>
        ) : (
          <button type="button" className="btn btn-prim btn-lg" disabled={estado === 'gerando'} onClick={() => void gerar()}>
            {estado === 'gerando' ? 'Gerando…' : 'Gerar link'}
          </button>
        )}
        {typeof estado === 'object' && (
          <p role="alert" className="m-0 text-[13px] text-perigo">Não deu para gerar o convite. {estado.erro}</p>
        )}
      </div>
    </Popover>
  );
}

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import type { CodigoAparelho, Servidor } from '../../lib/servidor';
import { esperarCodigo, validadeCodigo } from '../../lib/codigoAparelho';
import { concluir, FormSenha, type AoEntrar } from './Entrar';

type Painel = 'inicio' | 'navegador' | 'senha' | 'convite';

/**
 * Desktop without a session (docs/specs/conta.md): the PC has no passkey (its WebView is not the
 * server's origin), so it signs in through a browser that already has one, with login and password,
 * or with an invite link.
 */
export function EntrarDesktop({ servidor, onEntrou, colarLink }: { servidor: Servidor; onEntrou: AoEntrar; colarLink: ReactNode }) {
  const [painel, setPainel] = useState<Painel>('inicio');
  const host = new URL(servidor.url).host;
  const voltar = <button type="button" className="btn btn-fant self-start" onClick={() => setPainel('inicio')}>Voltar</button>;

  if (painel === 'convite') return <div className="flex flex-col gap-2">{colarLink}{voltar}</div>;

  return (
    <section className="janela flex flex-col" aria-labelledby="entrar-titulo">
      <h2 id="entrar-titulo" className="barra m-0">
        {painel === 'navegador' ? 'Entrar pelo navegador' : painel === 'senha' ? 'Usuário e senha' : 'Entrar'}
        <span className="ml-auto truncate font-medium normal-case">{host}</span>
      </h2>
      <div className="flex flex-col gap-4 p-5">
        {painel === 'inicio' && (
          <>
            <div className="flex flex-col gap-2">
              <button type="button" className="btn btn-prim btn-lg" onClick={() => setPainel('navegador')}>Entrar pelo navegador</button>
              <span className="text-[13px] text-texto-fraco">Use o navegador onde você já entrou, ou entre lá com a sua passkey.</span>
            </div>
            <button type="button" className="btn btn-lg" onClick={() => setPainel('senha')}>Entrar com usuário e senha</button>
          </>
        )}
        {painel === 'navegador' && <PeloNavegador servidor={servidor} onEntrou={onEntrou} />}
        {painel === 'senha' && <FormSenha servidor={servidor} onEntrou={onEntrou} principal />}
        {painel !== 'inicio' && voltar}
      </div>
      {painel === 'inicio' && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-borda px-5 py-3 text-[14px]">
          <span className="basis-full text-[13px] text-texto-fraco">Recebeu um link de convite? Abra o link neste PC que o app entra sozinho, ou cole aqui.</span>
          <span className="text-texto-fraco">Ainda não tem conta?</span>
          <button type="button" className="btn btn-fant -ml-3" onClick={() => setPainel('convite')}>Tenho um link de convite</button>
        </div>
      )}
    </section>
  );
}

function PeloNavegador({ servidor, onEntrou }: { servidor: Servidor; onEntrou: AoEntrar }) {
  const [codigo, setCodigo] = useState<CodigoAparelho | null>(null);
  const [vencido, setVencido] = useState(false);
  const [erro, setErro] = useState<string>();
  const [copiado, setCopiado] = useState(false);
  const [rodada, setRodada] = useState(0);
  const [, setTique] = useState(0);
  const endereco = `${servidor.url.replace(/\/+$/, '')}/app/`;
  // App passes a new callback each render; the poll must not restart (and spend a new code) for it.
  const aoEntrar = useRef(onEntrou);
  aoEntrar.current = onEntrou;

  useEffect(() => {
    let parar: (() => void) | undefined;
    let vivo = true;
    setCodigo(null);
    setVencido(false);
    setErro(undefined);
    servidor.pedirCodigo().then((c) => {
      if (!vivo) return;
      setCodigo(c);
      parar = esperarCodigo(servidor, c.consulta, {
        aoEntrar: (eu) => void concluir(servidor, eu, aoEntrar.current),
        aoVencer: () => setVencido(true),
      });
    }, (e: Error) => vivo && setErro(e.message));
    return () => {
      vivo = false;
      parar?.();
    };
  }, [servidor, rodada]);

  // The minutes left only change once a minute; a 15 s tick keeps them honest.
  useEffect(() => {
    const t = setInterval(() => setTique((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, []);

  async function copiar() {
    if (!codigo) return;
    await navigator.clipboard?.writeText(codigo.codigoCurto).then(() => setCopiado(true), () => undefined);
  }

  if (erro) {
    return (
      <div className="flex flex-col gap-3">
        <p role="alert" className="m-0 text-perigo">Não deu para gerar o código. {erro}</p>
        <button type="button" className="btn self-start" onClick={() => setRodada((n) => n + 1)}>Tentar de novo</button>
      </div>
    );
  }
  if (vencido) {
    return (
      <div className="flex flex-col gap-3" role="status">
        <p className="m-0">O código venceu antes de ser usado.</p>
        <button type="button" className="btn btn-prim self-start" onClick={() => setRodada((n) => n + 1)}>Gerar outro código</button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <span className="rotulo">Seu código</span>
        {codigo ? (
          <b className="font-display text-[56px] leading-none tabular-nums tracking-wider max-md:text-[44px]"
            aria-label={`Código ${codigo.codigoCurto.split('').join(' ')}`}>{codigo.codigoCurto}</b>
        ) : <span className="skeleton h-14 w-64" aria-label="Gerando o código" />}
        {codigo && <span className="text-[13px] text-texto-fraco">{validadeCodigo(codigo.expiraEm)}</span>}
      </div>
      <ol className="m-0 flex list-decimal flex-col gap-1.5 pl-5 text-[15px]">
        <li>Abra <b className="break-all">{endereco}</b> no navegador onde você já entrou (ou entre lá com a sua passkey).</li>
        <li>Vá em Configurações › Aparelhos › Conectar um aparelho.</li>
        <li>Digite o código. Este PC entra sozinho.</li>
      </ol>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn" disabled={!codigo} onClick={() => void copiar()}>{copiado ? 'Código copiado' : 'Copiar código'}</button>
        <button type="button" className="btn" onClick={() => void (isTauri() ? openUrl(endereco).catch(() => undefined) : window.open(endereco, '_blank', 'noopener'))}>
          Abrir no navegador
        </button>
      </div>
      <p className="m-0 flex items-center gap-2 text-[13px] text-texto-fraco" aria-live="polite">
        {codigo && <><span className="inline-block size-2 animate-pulse bg-texto" aria-hidden="true" />Esperando a confirmação no navegador…</>}
      </p>
    </div>
  );
}

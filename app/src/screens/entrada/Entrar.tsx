import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, type Servidor, type Usuario } from '../../lib/servidor';
import { FalhaPasskey, passkeySuportada, usarPasskey } from '../../lib/passkey';
import { normalizarLogin } from '../../lib/conta';

/** Signed in: the screen hands the server, its name and me to App. */
export type AoEntrar = (servidor: Servidor, nomeServidor: string, eu: Usuario) => void;

/** Never says whether the login exists (docs/specs/conta.md): 401 is always the same sentence. */
export function erroDeEntrada(e: unknown) {
  if (e instanceof ApiError && e.status === 401) return 'Usuário ou senha inválidos.';
  if (e instanceof ApiError && e.status === 429) return 'Muitas tentativas. Espere um pouco e tente de novo.';
  return e instanceof Error ? e.message : String(e);
}

export async function concluir(servidor: Servidor, eu: Usuario, onEntrou: AoEntrar) {
  const info = await servidor.info().catch(() => ({ nome: new URL(servidor.url).host }));
  onEntrou(servidor, info.nome, eu);
}

/** Login and password, shared by the web and the desktop. */
export function FormSenha({ servidor, onEntrou, rotuloBotao = 'Entrar', principal = false }: {
  servidor: Servidor; onEntrou: AoEntrar; rotuloBotao?: string; principal?: boolean;
}) {
  const [login, setLogin] = useState('');
  const [senha, setSenha] = useState('');
  const [erro, setErro] = useState<string>();
  const [ocupado, setOcupado] = useState(false);
  const campoSenha = useRef<HTMLInputElement>(null);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    setOcupado(true);
    setErro(undefined);
    try {
      await concluir(servidor, await servidor.entrarSenha(normalizarLogin(login), senha), onEntrou);
    } catch (err) {
      setErro(erroDeEntrada(err));
      setSenha('');
      setOcupado(false);
      campoSenha.current?.focus();
    }
  }

  return (
    <form onSubmit={enviar} className="flex flex-col gap-3" aria-label="Entrar com usuário e senha">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="login" className="font-bold">Usuário</label>
        <input id="login" className="campo" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username"
          autoCapitalize="none" spellCheck={false} maxLength={24} required />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="senha" className="font-bold">Senha</label>
        <input id="senha" ref={campoSenha} type="password" className="campo" value={senha} onChange={(e) => setSenha(e.target.value)}
          autoComplete="current-password" required aria-invalid={!!erro} aria-describedby={erro ? 'senha-erro' : undefined} />
      </div>
      {erro && <p id="senha-erro" role="alert" className="m-0 text-perigo">{erro}</p>}
      <button type="submit" className={`btn btn-lg ${principal ? 'btn-prim' : ''}`} disabled={ocupado || !login.trim() || !senha}>
        {ocupado ? 'Entrando…' : rotuloBotao}
      </button>
    </form>
  );
}

/** Web without a session: passkey first, then login and password, then the invite link. */
export function EntrarWeb({ servidor, onEntrou, colarLink }: { servidor: Servidor; onEntrou: AoEntrar; colarLink: ReactNode }) {
  const [convite, setConvite] = useState(false);
  const [erro, setErro] = useState<string>();
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState<string>();
  const botao = useRef<HTMLButtonElement>(null);
  const suporta = passkeySuportada();

  async function comPasskey() {
    setOcupado(true);
    setErro(undefined);
    setAviso(undefined);
    try {
      const credencial = await usarPasskey(await servidor.opcoesEntrarPasskey());
      await concluir(servidor, await servidor.entrarPasskey(credencial), onEntrou);
    } catch (e) {
      setOcupado(false);
      // Closing the browser prompt is a choice, not an error: a calm line, focus back on the button.
      if (e instanceof FalhaPasskey && e.motivo === 'cancelada') {
        setAviso(e.message);
        return botao.current?.focus();
      }
      setErro(e instanceof FalhaPasskey ? e.message
        : e instanceof ApiError && e.status === 401 ? 'Esta passkey não entrou. Tente outra ou use usuário e senha.' : erroDeEntrada(e));
    }
  }

  if (convite) {
    return (
      <div className="flex flex-col gap-2">
        {colarLink}
        <button type="button" className="btn btn-fant self-start" onClick={() => setConvite(false)}>Voltar para entrar</button>
      </div>
    );
  }

  return (
    <section className="janela flex flex-col" aria-labelledby="entrar-titulo">
      <h2 id="entrar-titulo" className="barra m-0">Entrar</h2>
      <div className="flex flex-col gap-4 p-5">
        {suporta ? (
          <div className="flex flex-col gap-2">
            <button ref={botao} type="button" className="btn btn-prim btn-lg" disabled={ocupado} onClick={() => void comPasskey()}>
              {ocupado ? 'Esperando a passkey…' : 'Entrar com passkey'}
            </button>
            {erro ? <p role="alert" className="m-0 text-perigo">{erro}</p>
              : <span role="status" className="text-[13px] text-texto-fraco">{aviso ?? 'Digital, rosto ou PIN do aparelho. Não precisa digitar nada.'}</span>}
          </div>
        ) : (
          <p className="m-0 text-[14px] text-texto-fraco">Este navegador não tem passkey. Entre com usuário e senha.</p>
        )}
        {suporta && <div className="flex items-center gap-3 text-[13px] text-texto-fraco" aria-hidden="true"><span className="h-px flex-1 bg-borda" />ou<span className="h-px flex-1 bg-borda" /></div>}
        <FormSenha servidor={servidor} onEntrou={onEntrou} principal={!suporta} />
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-borda px-5 py-3 text-[14px]">
        <span className="text-texto-fraco">Ainda não tem conta?</span>
        <button type="button" className="btn btn-fant -ml-3" onClick={() => setConvite(true)}>Tenho um link de convite</button>
      </div>
    </section>
  );
}

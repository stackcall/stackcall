import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, type PreviaRecuperacao, type Servidor } from '../../lib/servidor';
import { FalhaPasskey, criarPasskey, passkeySuportada } from '../../lib/passkey';
import { LOGIN_PATTERN, SENHA_MIN, normalizarLogin } from '../../lib/conta';
import { concluir, type AoEntrar } from './Entrar';

const VENCIDO = 'Este link já foi usado ou venceu. Peça outro para o dono do servidor.';

/**
 * "Recuperar acesso" (`/r/CODE`, docs/specs/conta.md): the owner's one-time link. The person creates
 * a passkey or a password; either replaces the old ways in and ends the other sessions, so the screen
 * says that before the button.
 */
export function Recuperar({ servidor, codigo, onEntrou, onSair }: { servidor: Servidor; codigo: string; onEntrou: AoEntrar; onSair(): void }) {
  const [previa, setPrevia] = useState<PreviaRecuperacao | null>(null);
  const [erroPrevia, setErroPrevia] = useState<string>();
  const [comSenha, setComSenha] = useState(false);
  const [erro, setErro] = useState<string>();
  const [aviso, setAviso] = useState<string>();
  const [ocupado, setOcupado] = useState(false);
  const suporta = passkeySuportada();

  useEffect(() => {
    let vivo = true;
    servidor.previaRecuperacao(codigo).then((p) => vivo && setPrevia(p),
      (e: unknown) => vivo && setErroPrevia(e instanceof ApiError && e.status === 404 ? VENCIDO : e instanceof Error ? e.message : String(e)));
    return () => { vivo = false; };
  }, [servidor, codigo]);

  const falhou = (e: unknown) => {
    setOcupado(false);
    if (e instanceof FalhaPasskey && e.motivo === 'cancelada') return setAviso(e.message);
    if (e instanceof ApiError && e.status === 404) return setErroPrevia(VENCIDO);
    setErro(e instanceof Error ? e.message : String(e));
  };

  async function comPasskey() {
    setOcupado(true);
    setErro(undefined);
    setAviso(undefined);
    try {
      const credencial = await criarPasskey(await servidor.opcoesRecuperacao(codigo));
      await concluir(servidor, await servidor.recuperarPasskey(codigo, credencial), onEntrou);
    } catch (e) {
      falhou(e);
    }
  }

  return (
    <div className="flex h-full flex-col items-center overflow-y-auto px-4 py-10 max-md:py-6">
      <div className="flex w-full max-w-[560px] flex-col gap-5">
        <span className="font-display text-[34px] leading-none">stack<span className="text-destaque">call</span></span>
        <h1 className="text-[64px] max-md:text-[44px]">Recuperar acesso</h1>
        {erroPrevia ? (
          <section className="janela flex flex-col" aria-labelledby="rec-titulo">
            <h2 id="rec-titulo" className="barra m-0">Link de recuperação</h2>
            <div className="flex flex-col gap-3 p-5">
              <p role="alert" className="m-0 text-perigo">{erroPrevia}</p>
              <button type="button" className="btn self-start" onClick={onSair}>Ir para Entrar</button>
            </div>
          </section>
        ) : !previa ? (
          <div className="flex flex-col gap-3" aria-busy="true" aria-label="Lendo o link"><span className="skeleton h-6 w-64" /><span className="skeleton h-[220px]" /></div>
        ) : (
          <section className="janela flex flex-col" aria-labelledby="rec-titulo">
            <h2 id="rec-titulo" className="barra barra-lima m-0">Conta de {previa.nome}{previa.login && <span className="ml-auto font-mono font-medium normal-case">@{previa.login}</span>}</h2>
            <div className="flex flex-col gap-4 p-5">
              <p className="m-0 border border-texto bg-superficie-alta px-3 py-2 text-[14px]">
                <b>Isto troca as formas de entrar desta conta.</b> As passkeys e a senha antigas deixam de valer, e os outros aparelhos saem da conta. O link vale uma vez só.
              </p>
              {erro && <p role="alert" className="m-0 text-perigo">{erro}</p>}
              {aviso && !comSenha && <p role="status" className="m-0 text-[14px] text-texto-fraco">{aviso}</p>}
              {!comSenha && (
                <div className="flex flex-col gap-2">
                  {suporta && (
                    <button type="button" className="btn btn-prim btn-lg" disabled={ocupado} onClick={() => void comPasskey()}>
                      {ocupado ? 'Esperando a passkey…' : 'Criar passkey e entrar'}
                    </button>
                  )}
                  <button type="button" className={`btn btn-lg ${suporta ? '' : 'btn-prim'}`} disabled={ocupado} onClick={() => { setComSenha(true); setErro(undefined); }}>
                    Criar uma senha
                  </button>
                  {!suporta && <span className="text-[13px] text-texto-fraco">Este navegador não tem passkey. Dá para criar uma depois, em outro navegador ou no celular.</span>}
                </div>
              )}
              {comSenha && (
                <FormSenhaRecuperacao servidor={servidor} codigo={codigo} temLogin={!!previa.login} onEntrou={onEntrou} onFalha={falhou}
                  onVoltar={() => setComSenha(false)} />
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function FormSenhaRecuperacao({ servidor, codigo, temLogin, onEntrou, onFalha, onVoltar }: {
  servidor: Servidor; codigo: string; temLogin: boolean; onEntrou: AoEntrar; onFalha(e: unknown): void; onVoltar(): void;
}) {
  const [login, setLogin] = useState('');
  const [nova, setNova] = useState('');
  const [mostrar, setMostrar] = useState(false);
  const [erro, setErro] = useState<string>();
  const [ocupado, setOcupado] = useState(false);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    const l = normalizarLogin(login);
    // With only a password left, the account needs a login to type it with.
    if (!temLogin && !LOGIN_PATTERN.test(l)) return setErro('Usuário: use de 3 a 24 letras minúsculas, números, ponto, hífen ou sublinhado.');
    if (nova.length < SENHA_MIN) return setErro(`A senha precisa de pelo menos ${SENHA_MIN} caracteres.`);
    setOcupado(true);
    setErro(undefined);
    try {
      await concluir(servidor, await servidor.recuperarSenha(codigo, nova, temLogin ? undefined : l), onEntrou);
    } catch (err) {
      setOcupado(false);
      if (err instanceof ApiError && err.status === 409) return setErro('Este usuário já existe. Escolha outro.');
      if (err instanceof ApiError && err.status === 400) return setErro(err.message);
      onFalha(err);
    }
  }

  return (
    <form onSubmit={enviar} className="flex flex-col gap-3" aria-label="Criar uma senha">
      {!temLogin && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor="rec-login" className="font-bold">Usuário</label>
          <input id="rec-login" className="campo" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username"
            autoCapitalize="none" spellCheck={false} maxLength={24} autoFocus aria-describedby="rec-login-ajuda" />
          <span id="rec-login-ajuda" className="text-[13px] text-texto-fraco">É o que você vai digitar para entrar com a senha.</span>
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <label htmlFor="rec-senha" className="font-bold">Senha nova</label>
        <input id="rec-senha" type={mostrar ? 'text' : 'password'} className="campo" value={nova} onChange={(e) => setNova(e.target.value)}
          autoComplete="new-password" required minLength={SENHA_MIN} autoFocus={temLogin} aria-describedby="rec-regra" />
        <span id="rec-regra" className="text-[13px] text-texto-fraco">Pelo menos {SENHA_MIN} caracteres ({Math.min(nova.length, SENHA_MIN)} de {SENHA_MIN}).</span>
      </div>
      <label className="flex min-h-11 items-center gap-2 text-[14px]">
        <input type="checkbox" checked={mostrar} onChange={(e) => setMostrar(e.target.checked)} className="size-4" />Mostrar senha
      </label>
      {erro && <p role="alert" className="m-0 text-perigo">{erro}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-prim btn-lg flex-1" disabled={ocupado}>{ocupado ? 'Entrando…' : 'Criar senha e entrar'}</button>
        <button type="button" className="btn btn-lg" disabled={ocupado} onClick={onVoltar}>Voltar</button>
      </div>
    </form>
  );
}

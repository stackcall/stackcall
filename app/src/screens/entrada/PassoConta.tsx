import { useState, type FormEvent } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { ApiError, type Servidor } from '../../lib/servidor';
import { FalhaPasskey, criarPasskey, nomePasskey, passkeySuportada } from '../../lib/passkey';
import { LOGIN_PATTERN, SENHA_MIN, normalizarLogin } from '../../lib/conta';

/**
 * Right after accepting a fixed-member invite (docs/specs/conta.md): one step to make the account
 * reachable from other devices. The web creates a passkey; the PC (no passkey in its WebView) or a
 * browser without passkeys creates a password. "Pular" always goes on.
 */
export function PassoConta({ servidor, login, onFim }: { servidor: Servidor; login: string | null; onFim(): void }) {
  const comPasskey = !isTauri() && passkeySuportada();
  return comPasskey ? <PassoPasskey servidor={servidor} onFim={onFim} /> : <PassoSenha servidor={servidor} login={login} onFim={onFim} />;
}

function PassoPasskey({ servidor, onFim }: { servidor: Servidor; onFim(): void }) {
  const [erro, setErro] = useState<string>();
  const [aviso, setAviso] = useState<string>();
  const [ocupado, setOcupado] = useState(false);

  async function criar() {
    setOcupado(true);
    setErro(undefined);
    setAviso(undefined);
    try {
      await servidor.registrarPasskey(await criarPasskey(await servidor.opcoesPasskey()), nomePasskey());
      onFim();
    } catch (e) {
      setOcupado(false);
      if (e instanceof FalhaPasskey && e.motivo === 'cancelada') setAviso(e.message);
      else setErro(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section className="janela flex flex-col" aria-labelledby="passo-titulo">
      <h2 id="passo-titulo" className="barra barra-lima m-0">Você entrou</h2>
      <div className="flex flex-col gap-4 p-5">
        <div className="flex flex-col gap-1.5">
          <b className="font-display text-[40px] leading-none max-md:text-[32px]">Crie sua passkey</b>
          <p className="m-0 text-[15px]">Da próxima vez, você entra com a digital, o rosto ou o PIN deste aparelho (Windows Hello, Touch ID ou Face ID). Sem senha para lembrar.</p>
        </div>
        {erro && <p role="alert" className="m-0 text-perigo">{erro}</p>}
        {aviso && <p role="status" className="m-0 text-[14px] text-texto-fraco">{aviso}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-prim btn-lg flex-1" disabled={ocupado} onClick={() => void criar()}>
            {ocupado ? 'Esperando a passkey…' : 'Criar passkey'}
          </button>
          <button type="button" className="btn btn-lg" disabled={ocupado} onClick={onFim}>Pular</button>
        </div>
        <span className="text-[13px] text-texto-fraco">Dá para criar depois em Configurações › Segurança.</span>
      </div>
    </section>
  );
}

function PassoSenha({ servidor, login, onFim }: { servidor: Servidor; login: string | null; onFim(): void }) {
  const [novoLogin, setNovoLogin] = useState('');
  const [senha, setSenha] = useState('');
  const [erro, setErro] = useState<string>();
  const [ocupado, setOcupado] = useState(false);
  const [loginFeito, setLoginFeito] = useState(login);

  async function criar(e: FormEvent) {
    e.preventDefault();
    const l = normalizarLogin(novoLogin);
    if (!loginFeito && !LOGIN_PATTERN.test(l)) return setErro('Usuário: use de 3 a 24 letras minúsculas, números, ponto, hífen ou sublinhado.');
    if (senha.length < SENHA_MIN) return setErro(`A senha precisa de pelo menos ${SENHA_MIN} caracteres.`);
    setOcupado(true);
    setErro(undefined);
    try {
      // The password needs a login to be typed with; set it first (and keep it if the password fails).
      if (!loginFeito) {
        await servidor.definirLogin(l);
        setLoginFeito(l);
      }
      await servidor.definirSenha(senha);
      onFim();
    } catch (err) {
      setErro(err instanceof ApiError && err.status === 409 ? 'Este usuário já existe. Escolha outro.' : err instanceof Error ? err.message : String(err));
      setOcupado(false);
    }
  }

  return (
    <form onSubmit={criar} className="janela flex flex-col" aria-labelledby="passo-titulo">
      <h2 id="passo-titulo" className="barra barra-lima m-0">Você entrou</h2>
      <div className="flex flex-col gap-4 p-5">
        <div className="flex flex-col gap-1.5">
          <b className="font-display text-[40px] leading-none max-md:text-[32px]">Crie uma senha</b>
          <p className="m-0 text-[15px]">Com usuário e senha, você entra de novo em qualquer aparelho. No navegador, dá para usar uma passkey no lugar.</p>
        </div>
        {loginFeito ? (
          <p className="m-0 text-[14px]">Usuário: <b className="font-mono">@{loginFeito}</b></p>
        ) : (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="passo-login" className="font-bold">Usuário</label>
            <input id="passo-login" className="campo" value={novoLogin} onChange={(e) => setNovoLogin(e.target.value)} autoComplete="username"
              autoCapitalize="none" spellCheck={false} maxLength={24} autoFocus />
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="passo-senha" className="font-bold">Senha</label>
          <input id="passo-senha" type="password" className="campo" value={senha} onChange={(e) => setSenha(e.target.value)} autoComplete="new-password"
            minLength={SENHA_MIN} aria-describedby="passo-regra" autoFocus={!!loginFeito} />
          <span id="passo-regra" className="text-[13px] text-texto-fraco">Pelo menos {SENHA_MIN} caracteres. Uma frase que só você conhece funciona bem.</span>
        </div>
        {erro && <p role="alert" className="m-0 text-perigo">{erro}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="btn btn-prim btn-lg flex-1" disabled={ocupado}>{ocupado ? 'Salvando…' : 'Criar senha'}</button>
          <button type="button" className="btn btn-lg" disabled={ocupado} onClick={onFim}>Pular</button>
        </div>
        <span className="text-[13px] text-texto-fraco">Dá para criar depois em Configurações › Segurança.</span>
      </div>
    </form>
  );
}

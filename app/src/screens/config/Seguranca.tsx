import { useEffect, useState, type FormEvent } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Cabecalho } from '../../components/Controles';
import { Faixa } from '../../components/Faixa';
import { dataCurta, usadoEm } from '../../lib/aparelhos';
import { LOGIN_PATTERN, SENHA_MIN, normalizarLogin } from '../../lib/conta';
import { FalhaPasskey, criarPasskey, nomePasskey, passkeySuportada, usarPasskey } from '../../lib/passkey';
import { ApiError, type PasskeyConta, type Servidor, type Usuario } from '../../lib/servidor';

const textoDe = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Configurações › Segurança (docs/specs/conta.md): login, passkeys and password. The desktop
 * WebView cannot use passkeys (it is not the server's origin), so it lists and removes them and
 * sends the person to the web app to create one.
 */
export function PaginaSeguranca({ servidor, onEu, onSair, onExcluida }: { servidor: Servidor; onEu?(u: Usuario): void; onSair?(): void; onExcluida?(): void }) {
  const [eu, setEu] = useState<Usuario | null>(null);
  const [passkeys, setPasskeys] = useState<PasskeyConta[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  const carregar = () => {
    setErro(null);
    Promise.all([servidor.eu(), servidor.passkeys()]).then(([u, p]) => {
      setEu(u);
      setPasskeys(p);
      onEu?.(u);
    }, (e: unknown) => setErro(textoDe(e)));
  };
  useEffect(carregar, [servidor]);

  return (
    <>
      <Cabecalho rotulo="Você" titulo="Segurança">
        Como você entra na sua conta. Com uma passkey, o aparelho confirma que é você pela digital, pelo rosto ou pelo PIN, e não há senha para vazar.
      </Cabecalho>
      {erro && <Faixa acoes={[{ rotulo: 'Tentar de novo', onClick: carregar }]} onFechar={() => setErro(null)}>Não deu para ler a sua conta. {erro}</Faixa>}
      {!eu || !passkeys ? (
        !erro && <div className="flex flex-col gap-3" aria-busy="true" aria-label="Carregando a segurança"><div className="skeleton h-[120px]" /><div className="skeleton h-[160px]" /></div>
      ) : (
        <>
          {/* Two blocks instead of six windows (cleanup L2): how you sign in, and your account here. */}
          <div className="janela flex flex-col" role="group" aria-labelledby="grupo-entrar">
            <h2 id="grupo-entrar" className="barra m-0">Como você entra</h2>
            <SecaoUsuario servidor={servidor} login={eu.login ?? null} onMudou={carregar} />
            <SecaoPasskeys servidor={servidor} lista={passkeys} temSenha={!!eu.temSenha} onMudou={carregar} />
            <SecaoSenha servidor={servidor} temSenha={!!eu.temSenha} temLogin={!!eu.login} temPasskey={passkeys.length > 0} onMudou={carregar} />
          </div>
          <div className="janela flex flex-col" role="group" aria-labelledby="grupo-conta">
            <h2 id="grupo-conta" className="barra m-0">Sua conta neste servidor</h2>
          <SecaoDados servidor={servidor} />
          {/* The web has no Servidores page (where the PC signs out), so signing out lives here too. */}
          {onSair && (
            <section data-ajuste="seguranca-sair" className="flex flex-col border-t border-borda first:border-t-0" aria-labelledby="sair-titulo">
              <h3 id="sair-titulo" className="m-0 flex items-baseline gap-2 px-4 pt-3.5 text-[15px] font-bold">Este aparelho</h3>
              <div className="flex flex-wrap items-center gap-3 px-4 pt-2 pb-4">
                <span className="min-w-0 flex-1 basis-[220px] text-[14px] text-texto-fraco">
                  {eu.login || passkeys.length ? 'Para voltar, entre com a passkey ou com usuário e senha.' : 'Sem passkey nem senha, você só volta com um convite novo ou pelo navegador de outro aparelho.'}
                </span>
                <button type="button" className="btn" onClick={onSair}>Sair deste aparelho</button>
              </div>
            </section>
          )}
          {onExcluida && <SecaoExcluir servidor={servidor} temSenha={!!eu.temSenha} temPasskey={passkeys.length > 0} onExcluida={onExcluida} />}
          </div>
        </>
      )}
    </>
  );
}

function SecaoUsuario({ servidor, login, onMudou }: { servidor: Servidor; login: string | null; onMudou(): void }) {
  const [editando, setEditando] = useState(false);
  const [valor, setValor] = useState(login ?? '');
  const [erro, setErro] = useState<string>();
  const [ocupado, setOcupado] = useState(false);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    const novo = normalizarLogin(valor);
    if (!LOGIN_PATTERN.test(novo)) return setErro('Use de 3 a 24 letras minúsculas, números, ponto, hífen ou sublinhado.');
    setOcupado(true);
    setErro(undefined);
    try {
      await servidor.definirLogin(novo);
      setEditando(false);
      onMudou();
    } catch (err) {
      // Signed in: saying the login is taken does not reveal anything to a stranger.
      setErro(err instanceof ApiError && err.status === 409 ? 'Este usuário já existe. Escolha outro.' : textoDe(err));
    } finally {
      setOcupado(false);
    }
  }

  return (
    <section data-ajuste="seguranca-usuario" className="flex flex-col border-t border-borda first:border-t-0" aria-labelledby="usuario-titulo">
      <h3 id="usuario-titulo" className="m-0 flex items-baseline gap-2 px-4 pt-3.5 text-[15px] font-bold">Usuário</h3>
      <div className="flex flex-col gap-3 px-4 pt-2 pb-4">
        {editando ? (
          <form onSubmit={salvar} className="flex flex-col gap-2">
            <label htmlFor="novo-login" className="font-bold">Usuário para entrar</label>
            <div className="flex flex-wrap gap-2">
              <input id="novo-login" className="campo min-w-0 flex-1 basis-[200px]" value={valor} onChange={(e) => setValor(e.target.value)} autoComplete="username"
                autoCapitalize="none" spellCheck={false} maxLength={24} autoFocus aria-invalid={!!erro} aria-describedby="login-ajuda" />
              <button type="submit" className="btn btn-prim" disabled={ocupado || !valor.trim()}>{ocupado ? 'Salvando…' : 'Salvar'}</button>
              <button type="button" className="btn btn-fant" disabled={ocupado} onClick={() => { setEditando(false); setErro(undefined); setValor(login ?? ''); }}>Cancelar</button>
            </div>
            <span id="login-ajuda" className={`text-[13px] ${erro ? 'text-perigo' : 'text-texto-fraco'}`} role={erro ? 'alert' : undefined}>
              {erro ?? 'De 3 a 24 letras minúsculas, números, ponto, hífen ou sublinhado. O seu nome na sala continua o mesmo.'}
            </span>
          </form>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              {login ? <b className="font-mono text-[16px] break-all">@{login}</b> : <b>Sem usuário</b>}
              <span className="text-[13px] text-texto-fraco">{login ? 'É o que você digita para entrar com senha.' : 'Crie um usuário para poder entrar com senha.'}</span>
            </div>
            <button type="button" className="btn" onClick={() => setEditando(true)}>{login ? 'Trocar usuário' : 'Criar usuário'}</button>
          </div>
        )}
      </div>
    </section>
  );
}

function SecaoPasskeys({ servidor, lista, temSenha, onMudou }: { servidor: Servidor; lista: PasskeyConta[]; temSenha: boolean; onMudou(): void }) {
  const [erro, setErro] = useState<string>();
  const [aviso, setAviso] = useState<string>();
  const [ocupado, setOcupado] = useState(false);
  const [confirma, setConfirma] = useState<string | null>(null);
  const desktop = isTauri();
  const web = `${servidor.url.replace(/\/+$/, '')}/app/`;

  async function adicionar() {
    setOcupado(true);
    setErro(undefined);
    setAviso(undefined);
    try {
      const credencial = await criarPasskey(await servidor.opcoesPasskey());
      await servidor.registrarPasskey(credencial, nomePasskey());
      onMudou();
    } catch (e) {
      if (e instanceof FalhaPasskey && e.motivo === 'cancelada') setAviso(e.message);
      else setErro(textoDe(e));
    } finally {
      setOcupado(false);
    }
  }

  async function remover(id: string) {
    setOcupado(true);
    setErro(undefined);
    try {
      await servidor.removerPasskey(id);
      setConfirma(null);
      onMudou();
    } catch (e) {
      setErro(e instanceof ApiError && e.status === 409 ? 'Esta é a sua única passkey. Para remover, crie antes um usuário e uma senha, ou outra passkey.' : textoDe(e));
    } finally {
      setOcupado(false);
    }
  }

  return (
    <section data-ajuste="seguranca-passkeys" className="flex flex-col border-t border-borda first:border-t-0" aria-labelledby="passkeys-titulo">
      <h3 id="passkeys-titulo" className="m-0 flex items-baseline gap-2 px-4 pt-3.5 text-[15px] font-bold">Passkeys<span className="font-mono text-[12px] font-medium text-texto-fraco">{lista.length}</span></h3>
      <div className="flex flex-col gap-3 px-4 pt-2 pb-4">
        {lista.length ? (
          <ul aria-label="Suas passkeys" className="m-0 flex list-none flex-col p-0">
            {lista.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-borda py-2 first:border-t-0 first:pt-0">
                <div className="flex min-w-0 flex-1 basis-[220px] flex-col gap-0.5">
                  <b className="break-words">{p.nome}</b>
                  <span className="text-[13px] text-texto-fraco">Criada em {dataCurta(p.criadoEm)} · último uso: {p.ultimoUso ? usadoEm(p.ultimoUso) : 'nunca'}</span>
                </div>
                {confirma === p.id ? (
                  <span className="flex flex-wrap gap-2">
                    <button type="button" className="btn border-perigo text-perigo" disabled={ocupado} onClick={() => void remover(p.id)}>Confirmar remoção</button>
                    <button type="button" className="btn btn-fant" disabled={ocupado} onClick={() => setConfirma(null)}>Cancelar</button>
                  </span>
                ) : (
                  <button type="button" className="btn" aria-label={`Remover a passkey ${p.nome}`} onClick={() => { setConfirma(p.id); setErro(undefined); }}>Remover</button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-[14px] text-texto-fraco">Nenhuma passkey ainda.{temSenha ? '' : ' Sem passkey nem senha, você só entra por este aparelho.'}</p>
        )}
        {erro && <p role="alert" className="m-0 text-perigo">{erro}</p>}
        {aviso && <p role="status" className="m-0 text-[14px] text-texto-fraco">{aviso}</p>}
        {desktop ? (
          <div className="flex flex-col gap-1.5">
            <button type="button" className="btn self-start" onClick={() => void openUrl(web).catch(() => undefined)}>Criar passkey no navegador</button>
            <span className="text-[13px] text-texto-fraco">O app do PC não guarda passkey. No navegador, vá em Configurações › Segurança.</span>
          </div>
        ) : passkeySuportada() ? (
          <button type="button" className={`btn self-start ${lista.length ? '' : 'btn-prim'}`} disabled={ocupado} onClick={() => void adicionar()}>
            {ocupado ? 'Esperando a passkey…' : 'Adicionar passkey'}
          </button>
        ) : (
          <p className="m-0 text-[14px] text-texto-fraco">Este navegador não tem passkey. Abra o Stackcall em outro navegador ou no celular para criar uma.</p>
        )}
      </div>
    </section>
  );
}

function SecaoSenha({ servidor, temSenha, temLogin, temPasskey, onMudou }: {
  servidor: Servidor; temSenha: boolean; temLogin: boolean; temPasskey: boolean; onMudou(): void;
}) {
  const [modo, setModo] = useState<'ver' | 'definir' | 'remover'>('ver');
  const [atual, setAtual] = useState('');
  const [nova, setNova] = useState('');
  const [mostrar, setMostrar] = useState(false);
  const [erro, setErro] = useState<string>();
  const [feito, setFeito] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const fechar = () => {
    setModo('ver');
    setAtual('');
    setNova('');
    setErro(undefined);
  };

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (modo === 'definir' && nova.length < SENHA_MIN) return setErro(`A senha precisa de pelo menos ${SENHA_MIN} caracteres.`);
    setOcupado(true);
    setErro(undefined);
    try {
      if (modo === 'remover') await servidor.removerSenha(atual);
      else await servidor.definirSenha(nova, temSenha ? atual : undefined);
      setFeito(modo === 'remover' ? 'Senha removida. Você entra com a passkey.' : temSenha ? 'Senha trocada.' : 'Senha criada.');
      fechar();
      onMudou();
    } catch (err) {
      setErro(err instanceof ApiError && err.status === 403 ? 'A senha atual não confere.' : textoDe(err));
      setAtual('');
    } finally {
      setOcupado(false);
    }
  }

  return (
    <section data-ajuste="seguranca-senha" className="flex flex-col border-t border-borda first:border-t-0" aria-labelledby="senha-titulo">
      <h3 id="senha-titulo" className="m-0 flex items-baseline gap-2 px-4 pt-3.5 text-[15px] font-bold">Senha</h3>
      <div className="flex flex-col gap-3 px-4 pt-2 pb-4">
        {modo === 'ver' ? (
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex min-w-0 flex-1 basis-[220px] flex-col gap-0.5">
              <b>{temSenha ? 'Senha criada' : 'Sem senha'}</b>
              <span className="text-[13px] text-texto-fraco">
                {temSenha ? 'Serve para entrar onde não há passkey.' : temLogin ? 'Opcional. Serve para entrar onde não há passkey, como o app do PC.' : 'Opcional. Para entrar com senha, crie também um usuário.'}
              </span>
            </div>
            <span className="flex flex-wrap gap-2">
              <button type="button" className="btn" onClick={() => { setModo('definir'); setFeito(''); }}>{temSenha ? 'Trocar senha' : 'Criar senha'}</button>
              {temSenha && temPasskey && <button type="button" className="btn btn-fant" onClick={() => { setModo('remover'); setFeito(''); }}>Remover senha</button>}
            </span>
          </div>
        ) : (
          <form onSubmit={enviar} className="flex flex-col gap-3" aria-label={modo === 'remover' ? 'Remover senha' : temSenha ? 'Trocar senha' : 'Criar senha'}>
            {(temSenha || modo === 'remover') && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="senha-atual" className="font-bold">Senha atual</label>
                <input id="senha-atual" type={mostrar ? 'text' : 'password'} className="campo" value={atual} onChange={(e) => setAtual(e.target.value)}
                  autoComplete="current-password" required autoFocus />
              </div>
            )}
            {modo === 'definir' && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="senha-nova" className="font-bold">{temSenha ? 'Senha nova' : 'Senha'}</label>
                <input id="senha-nova" type={mostrar ? 'text' : 'password'} className="campo" value={nova} onChange={(e) => setNova(e.target.value)}
                  autoComplete="new-password" required minLength={SENHA_MIN} autoFocus={!temSenha} aria-describedby="senha-regra" />
                <span id="senha-regra" className="text-[13px] text-texto-fraco">
                  Pelo menos {SENHA_MIN} caracteres ({Math.min(nova.length, SENHA_MIN)} de {SENHA_MIN}). Uma frase que só você conhece funciona bem.
                </span>
              </div>
            )}
            <label className="flex min-h-11 items-center gap-2 text-[14px]">
              <input type="checkbox" checked={mostrar} onChange={(e) => setMostrar(e.target.checked)} className="size-4" />Mostrar senha
            </label>
            {modo === 'remover' && <p className="m-0 text-[14px]">Depois de remover, você só entra com a passkey ou pelo navegador.</p>}
            {erro && <p role="alert" className="m-0 text-perigo">{erro}</p>}
            <div className="flex flex-wrap gap-2">
              <button type="submit" className={`btn ${modo === 'remover' ? 'border-perigo text-perigo' : 'btn-prim'}`} disabled={ocupado}>
                {ocupado ? 'Salvando…' : modo === 'remover' ? 'Remover senha' : temSenha ? 'Trocar senha' : 'Criar senha'}
              </button>
              <button type="button" className="btn btn-fant" disabled={ocupado} onClick={fechar}>Cancelar</button>
            </div>
          </form>
        )}
        {feito && <p role="status" className="m-0 text-[14px]">{feito}</p>}
      </div>
    </section>
  );
}

/** "Baixar meus dados": the server's JSON as a file on this device. */
function SecaoDados({ servidor }: { servidor: Servidor }) {
  const [estado, setEstado] = useState<'pronto' | 'baixando' | 'feito'>('pronto');
  const [erro, setErro] = useState<string>();
  async function baixar() {
    setEstado('baixando');
    setErro(undefined);
    try {
      const dados = await servidor.dados();
      const url = URL.createObjectURL(new Blob([JSON.stringify(dados, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'stackcall-dados.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setEstado('feito');
    } catch (e) {
      setErro(textoDe(e));
      setEstado('pronto');
    }
  }
  return (
    <section data-ajuste="seguranca-dados" className="flex flex-col border-t border-borda first:border-t-0" aria-labelledby="dados-titulo">
      <h3 id="dados-titulo" className="m-0 flex items-baseline gap-2 px-4 pt-3.5 text-[15px] font-bold">Seus dados</h3>
      <div className="flex flex-wrap items-center gap-3 px-4 pt-2 pb-4">
        <span className="min-w-0 flex-1 basis-[240px] text-[14px] text-texto-fraco">Um arquivo com o seu perfil, aparelhos e o que este servidor guarda sobre você.</span>
        <button type="button" className="btn" disabled={estado === 'baixando'} onClick={() => void baixar()}>
          {estado === 'baixando' ? 'Preparando…' : 'Baixar meus dados'}
        </button>
        {estado === 'feito' && <p role="status" className="m-0 basis-full text-[14px]">Arquivo stackcall-dados.json salvo.</p>}
        {erro && <p role="alert" className="m-0 basis-full text-perigo">{erro}</p>}
      </div>
    </section>
  );
}

/**
 * "Excluir minha conta" (PR #71): says what happens before the confirmation, then asks for the
 * password or a passkey. The PC has no passkey (its WebView is not the server's origin), so it
 * sends that confirmation to the web app.
 */
function SecaoExcluir({ servidor, temSenha, temPasskey, onExcluida }: { servidor: Servidor; temSenha: boolean; temPasskey: boolean; onExcluida(): void }) {
  const [aberto, setAberto] = useState(false);
  const [senha, setSenha] = useState('');
  const [erro, setErro] = useState<string>();
  const [dono, setDono] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const desktop = isTauri();
  const web = `${servidor.url.replace(/\/+$/, '')}/app/`;

  const falhou = (e: unknown) => {
    setOcupado(false);
    if (e instanceof FalhaPasskey && e.motivo === 'cancelada') return setErro(e.message);
    if (e instanceof ApiError && e.status === 409) return setDono(true);
    setErro(e instanceof ApiError && e.status === 403 ? 'A confirmação não conferiu. Confira a senha ou use a passkey certa.'
      : e instanceof ApiError && e.status === 429 ? 'Muitas tentativas. Espere um pouco e tente de novo.' : textoDe(e));
  };
  async function comSenha(e: FormEvent) {
    e.preventDefault();
    setOcupado(true);
    setErro(undefined);
    try {
      await servidor.excluirConta({ senha_atual: senha });
      onExcluida();
    } catch (err) {
      setSenha('');
      falhou(err);
    }
  }
  async function comPasskey() {
    setOcupado(true);
    setErro(undefined);
    try {
      await servidor.excluirConta({ credencial: await usarPasskey(await servidor.opcoesExclusao()) });
      onExcluida();
    } catch (err) {
      falhou(err);
    }
  }

  return (
    <section data-ajuste="seguranca-excluir" className="flex flex-col border-t border-borda first:border-t-0" aria-labelledby="excluir-titulo">
      <h3 id="excluir-titulo" className="m-0 flex items-baseline gap-2 px-4 pt-3.5 text-[15px] font-bold">Excluir minha conta</h3>
      <div className="flex flex-col gap-3 px-4 pt-2 pb-4">
        {!aberto ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="min-w-0 flex-1 basis-[240px] text-[14px] text-texto-fraco">Apaga a sua conta neste servidor. Nos outros servidores, ela continua.</span>
            <button type="button" className="btn border-perigo text-perigo" onClick={() => setAberto(true)}>Excluir minha conta…</button>
          </div>
        ) : dono ? (
          <div role="alert" className="flex flex-col gap-2">
            <b>Transfira a posse do servidor antes</b>
            <p className="m-0 text-[14px]">
              Você é o dono deste servidor. Quem cuida da VPS escolhe um sucessor (um membro fixo com senha ou passkey) e roda{' '}
              <code className="font-mono">porteiro transferir-dono &lt;id do sucessor&gt;</code>. Depois disso, a exclusão funciona.
            </p>
            <button type="button" className="btn self-start" onClick={() => { setAberto(false); setDono(false); }}>Entendi</button>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="m-0 border border-texto bg-superficie-alta px-3 py-2 text-[14px]">
              <b>Isto não tem volta.</b> A sua conta, as passkeys, a senha e os aparelhos saem deste servidor, e todos os seus aparelhos são desconectados. As cópias de segurança antigas expiram em até 14 dias.
            </p>
            {temSenha && (
              <form onSubmit={comSenha} className="flex flex-col gap-2" aria-label="Confirmar com a senha">
                <label htmlFor="excluir-senha" className="font-bold">Confirme com a sua senha</label>
                <div className="flex flex-wrap gap-2">
                  <input id="excluir-senha" type="password" className="campo min-w-0 flex-1 basis-[200px]" value={senha} onChange={(e) => setSenha(e.target.value)} autoComplete="current-password" />
                  <button type="submit" className="btn border-perigo text-perigo" disabled={ocupado || !senha}>{ocupado ? 'Excluindo…' : 'Excluir com a senha'}</button>
                </div>
              </form>
            )}
            {temPasskey && (desktop ? (
              <div className="flex flex-col gap-1.5">
                <button type="button" className="btn self-start" onClick={() => void openUrl(web).catch(() => undefined)}>Confirmar com passkey no navegador</button>
                <span className="text-[13px] text-texto-fraco">O app do PC não usa passkey. No navegador, abra Configurações › Segurança › Excluir minha conta.</span>
              </div>
            ) : passkeySuportada() && (
              <button type="button" className="btn self-start border-perigo text-perigo" disabled={ocupado} onClick={() => void comPasskey()}>
                {ocupado ? 'Esperando a passkey…' : 'Excluir com a passkey'}
              </button>
            ))}
            {!temSenha && !temPasskey && <p className="m-0 text-[14px]">Para confirmar, crie antes uma senha ou uma passkey acima.</p>}
            {erro && <p role="alert" className="m-0 text-perigo">{erro}</p>}
            <button type="button" className="btn btn-fant self-start" disabled={ocupado} onClick={() => { setAberto(false); setErro(undefined); setSenha(''); }}>Cancelar</button>
          </div>
        )}
      </div>
    </section>
  );
}

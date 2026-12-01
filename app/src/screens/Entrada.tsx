import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { BlocoBeta } from '../components/Beta';
import { lerConvite, type LinkConvite } from '../lib/convite';
import { NAME_PATTERN, store } from '../lib/config';
import { ApiError, ehConvidado, type Previa, type Servidor, type Usuario } from '../lib/servidor';
import { LOGIN_PATTERN, normalizarLogin, sugerirLogin } from '../lib/conta';
import { SERVIDOR_OFICIAL, lerServidores, servidorAtual } from '../lib/servidores';
import { modoFalso } from '../lib/falso';
import { ehCelular, naWeb } from '../lib/ambiente';
import { LINK_BAIXAR } from '../lib/ajuda';
import { fotoBase, lerPerfilBase } from '../lib/perfilBase';
import { EntrarWeb } from './entrada/Entrar';
import { EntrarDesktop } from './entrada/EntrarDesktop';
import { PassoConta } from './entrada/PassoConta';

type Props = {
  /** Link that arrived by deep link or was pasted earlier. */
  link: LinkConvite | null;
  servidorDe(url: string): Servidor;
  onLink(link: LinkConvite | null): void;
  /** `eu.salaId`: the accepted invite's room, to go straight in. `eu.servidorId`: the community to open (phase 2). */
  onEntrou(servidor: Servidor, nomeServidor: string, eu: Usuario & { salaId?: string | null; servidorId?: string | null }): void;
  onConfig(): void;
  /** Already logged in somewhere: lets the person go back. */
  onVoltar?(): void;
};

/** No password and no address to type: the invite link brings the server, the person types a name. */
export function Entrada({ link, servidorDe, onLink, onEntrou, onConfig, onVoltar }: Props) {
  // Where "Entrar" signs in: the web app's own origin, or the PC's last server (the official one at first).
  const url = naWeb() ? location.origin : servidorAtual() ?? SERVIDOR_OFICIAL;
  const servidor = useMemo(() => servidorDe(url), [servidorDe, url]);
  const colar = <ColarLink onLink={onLink} />;
  return (
    <div className="grid h-full grid-cols-[minmax(0,1.1fr)_minmax(380px,0.9fr)] items-center gap-10 overflow-y-auto px-14 py-10 max-md:grid-cols-1 max-md:content-start max-md:gap-5 max-md:px-4 max-md:py-6">
      <div className="flex flex-col gap-5">
        <span className="font-display text-[34px] leading-none">stack<span className="text-destaque">call</span></span>
        <h1 className="text-[96px] max-md:text-[56px]">Bora pra <span className="font-pincel inline-block -rotate-3 text-[0.8em] text-destaque normal-case">call</span></h1>
        <p className="m-0 max-w-[46ch] text-[17px] text-texto-fraco">
          Voz, tela e conversa com a sua turma. Entre com a sua passkey ou com usuário e senha. Quem ainda não tem conta entra pelo link de convite de alguém do grupo.
        </p>
        <span className="rotulo">v{__APP_VERSION__}</span>
      </div>
      <div className="flex flex-col gap-3">
        {link ? (
          <ComLink key={`${link.servidor}/${link.codigo}`} link={link} servidor={servidorDe(link.servidor)} onTrocar={() => onLink(null)} onEntrou={onEntrou} />
        ) : naWeb() ? (
          // The web app only talks to the server that served it.
          <EntrarWeb servidor={servidor} onEntrou={onEntrou} colarLink={colar} />
        ) : (
          <EntrarDesktop servidor={servidor} onEntrou={onEntrou} colarLink={colar} />
        )}
        <div className="flex flex-wrap items-center gap-2">
          {onVoltar && <button type="button" className="btn btn-fant" onClick={onVoltar}>Voltar para o servidor</button>}
          {!naWeb() && <button type="button" className="btn btn-fant ml-auto" onClick={onConfig}>Sobre e atualizações</button>}
        </div>
      </div>
    </div>
  );
}

export function ColarLink({ onLink }: { onLink(link: LinkConvite): void }) {
  const [texto, setTexto] = useState('');
  const [erro, setErro] = useState<string>();
  function enviar(e: FormEvent) {
    e.preventDefault();
    const link = lerConvite(texto);
    if (!link) return setErro('Isso não parece um link de convite. Ele começa com https:// e tem /c/ no meio.');
    setErro(undefined);
    onLink(link);
  }
  return (
    <form onSubmit={enviar} className="janela flex flex-col" aria-label="Entrar com convite">
      <div className="barra">Entrar com convite</div>
      <div className="flex flex-col gap-3 p-5">
        <label htmlFor="link" className="font-bold">Colar link de convite</label>
        <input id="link" autoFocus className="campo" value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="https://servidor/c/…"
          autoComplete="off" spellCheck={false} aria-invalid={!!erro} aria-describedby="link-ajuda" />
        <span id="link-ajuda" className={`text-[13px] ${erro ? 'text-perigo' : 'text-texto-fraco'}`} role={erro ? 'alert' : undefined}>
          {erro ?? (naWeb() ? 'Abra o link de convite que recebeu, ou no PC vá em Configurações › Celular e aponte a câmera para o QR code.' : 'Recebeu o link no celular? Cole aqui. Se abrir o link neste PC, o app já entra sozinho.')}
        </span>
        <button type="submit" className="btn btn-prim btn-lg" disabled={!texto.trim()}>Continuar</button>
      </div>
    </form>
  );
}

function ComLink({ link, servidor, onTrocar, onEntrou }: {
  link: LinkConvite; servidor: Servidor; onTrocar(): void; onEntrou: Props['onEntrou'];
}) {
  const [previa, setPrevia] = useState<Previa | null>(null);
  const [erroPrevia, setErroPrevia] = useState<string>();
  const [nome, setNome] = useState(() => store.get('nome') ?? lerPerfilBase()?.nome ?? '');
  // The photo used in the other servers, offered for this one (multi-server item 5).
  const [base] = useState(lerPerfilBase);
  const [usarBase, setUsarBase] = useState(true);
  const [erro, setErro] = useState<string>();
  const [ocupado, setOcupado] = useState(false);
  // The web app only ever talks to the server that served it.
  const conhecido = naWeb() || link.servidor === SERVIDOR_OFICIAL || lerServidores().some((s) => s.url === link.servidor);
  const host = new URL(link.servidor).host;
  // The session lives in Windows' credential store, outside the WebView profile. If this PC is
  // already in the server (the server list was lost, e.g. EBWebView deleted), reuse that account
  // instead of creating a second one with the invite.
  const [jaSou, setJaSou] = useState<Usuario | null>(null);
  // Fixed member only: optional login in the invite, then one step to create a passkey or password.
  const [login, setLogin] = useState('');
  const [erroLogin, setErroLogin] = useState<string>();
  const [passo, setPasso] = useState<{ eu: Usuario & { salaId?: string | null; servidorId?: string | null }; nomeServidor: string } | null>(null);
  const fixo = !link.aparelho && !!previa && previa.tipo !== 'convidado';
  // Phase 2 instance: the invite joins a community; with a session here it uses my own account (/participar).
  const [comunidades, setComunidades] = useState(false);
  const [contaAqui, setContaAqui] = useState<Usuario | null>(null);

  useEffect(() => {
    if (link.aparelho) return;
    let vivo = true;
    servidor.previa(link.codigo).then((p) => vivo && setPrevia(p), (e: Error) => vivo && setErroPrevia(e.message));
    // Only when the server fell off this PC's list but the credential survived (the case that made
    // a second account); with the server listed, the normal entry flow stays.
    // The demo has a single fake server for every link, so it would always look "already in".
    const listado = modoFalso() || lerServidores().some((s) => s.url === link.servidor);
    void Promise.all([servidor.info().catch(() => null), servidor.temSessao()]).then(async ([info, tem]) => {
      if (!vivo) return;
      if (info?.comunidades) {
        setComunidades(true);
        const eu = tem ? await servidor.eu().catch(() => null) : null;
        if (vivo) setContaAqui(eu);
        return;
      }
      const eu = !listado && tem ? await servidor.eu().catch(() => null) : null;
      if (vivo) setJaSou(eu);
    }, () => undefined);
    return () => { vivo = false; };
  }, [servidor, link]);

  async function participarComConta() {
    setOcupado(true);
    setErro(undefined);
    try {
      onEntrou(servidor, previa?.servidor || host, await servidor.participar(link.codigo));
    } catch (e) {
      setErro(e instanceof ApiError && e.status === 403
        ? 'Este convite não deixa você entrar com a sua conta. Se você foi banido desta comunidade, peça para um admin desbanir.'
        : e instanceof Error ? e.message : String(e));
      setOcupado(false);
    }
  }

  async function continuarComo(eu: Usuario) {
    setOcupado(true);
    const info = await servidor.info().catch(() => ({ nome: previa?.servidor || host, versao: '' }));
    onEntrou(servidor, info.nome, eu);
  }

  if (jaSou) {
    return (
      <div className="janela flex flex-col" aria-label="Você já está neste servidor">
        <div className="barra barra-lima">Convite<span className="ml-auto truncate font-medium">{host}</span></div>
        <div className="flex flex-col gap-4 p-5">
          <p className="m-0">Este PC já está neste servidor como <b>{jaSou.nome}</b>. Não precisa usar o convite de novo.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-prim btn-lg flex-1" disabled={ocupado} onClick={() => void continuarComo(jaSou)}>
              Entrar como {jaSou.nome}
            </button>
            <button type="button" className="btn" disabled={ocupado} onClick={() => setJaSou(null)}>Criar outra conta</button>
          </div>
        </div>
      </div>
    );
  }

  if (contaAqui && previa) {
    const visita = previa.tipo === 'convidado';
    return (
      <div className="janela flex flex-col" aria-label="Entrar com a sua conta">
        <div className="barra barra-lima">Convite<span className="ml-auto truncate font-medium">{host}</span></div>
        <div className="flex flex-col gap-4 p-5">
          <div className="flex flex-col gap-1">
            <span className="rotulo">{previa.convidadoPor ? `${previa.convidadoPor} chamou você para` : 'Você foi chamado para'}</span>
            <b className="font-display text-[48px] max-md:text-[36px]">{previa.servidor || host}</b>
          </div>
          <p className="m-0">
            {visita
              ? <>Este é um convite de visita, e você já tem conta neste servidor como <b>{contaAqui.nome}</b>. Peça um convite de membro para entrar com a sua conta.</>
              : <>Você já tem conta neste servidor como <b>{contaAqui.nome}</b>. Entre nesta comunidade com a mesma conta: sem cadastro novo, e as suas outras comunidades continuam.</>}
          </p>
          {erro && <p role="alert" className="m-0 text-perigo">{erro}</p>}
          <div className="flex gap-2">
            <button type="button" className="btn" onClick={onTrocar} disabled={ocupado}>Outro link</button>
            {!visita && (
              <button type="button" className="btn btn-prim btn-lg flex-1" disabled={ocupado} onClick={() => void participarComConta()}>
                {ocupado ? 'Entrando…' : `Entrar como ${contaAqui.nome}`}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (passo) return <PassoConta servidor={servidor} login={passo.eu.login ?? null} onFim={() => onEntrou(servidor, passo.nomeServidor, passo.eu)} />;

  async function entrar(e: FormEvent) {
    e.preventDefault();
    if (!link.aparelho && !NAME_PATTERN.test(nome.trim())) return setErro('O nome deve ter de 1 a 32 caracteres, sem dois-pontos.');
    const l = normalizarLogin(login);
    if (fixo && l && !LOGIN_PATTERN.test(l)) return setErroLogin('Use de 3 a 24 letras minúsculas, números, ponto, hífen ou sublinhado.');
    setOcupado(true);
    setErro(undefined);
    setErroLogin(undefined);
    try {
      const login = fixo && l ? l : undefined;
      // Phase 2: a new account joins the invite's community (/participar); an older instance keeps /aceitar.
      const eu = link.aparelho ? await servidor.entrarAparelho(link.codigo)
        : comunidades ? await servidor.participar(link.codigo, { nome: nome.trim(), login }) : await servidor.aceitar(link.codigo, nome.trim(), login);
      store.set('nome', eu.nome);
      // Best effort: the account exists already; a failed photo just leaves the initial.
      if (!link.aparelho && usarBase && base?.avatar) Object.assign(eu, await servidor.imagem('avatar', fotoBase(base.avatar)).catch(() => ({})));
      const info = await servidor.info().catch(() => ({ nome: previa?.servidor || host, versao: '' }));
      if (fixo && !ehConvidado(eu)) return setPasso({ eu, nomeServidor: info.nome });
      onEntrou(servidor, info.nome, eu);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 400) && l) setErroLogin(e.status === 409 ? 'Este usuário já existe. Escolha outro.' : e.message);
      else setErro(e instanceof Error ? e.message : String(e));
      setOcupado(false);
    }
  }

  if (erroPrevia) {
    return (
      <div className="janela flex flex-col">
        <div className="barra">Convite</div>
        <div className="flex flex-col gap-3 p-5">
          <p role="alert" className="m-0 text-perigo">{erroPrevia}</p>
          <button type="button" className="btn" onClick={onTrocar}>Colar outro link</button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={entrar} className="janela flex flex-col" aria-label="Entrar no servidor" aria-busy={!previa && !link.aparelho}>
      <div className="barra barra-lima">{link.aparelho ? 'Entrar neste aparelho' : 'Convite'}<span className="ml-auto truncate font-medium">{host}</span></div>
      <div className="flex flex-col gap-4 p-5">
        {link.aparelho ? (
          <p className="m-0">Este link entra com a sua conta neste PC. Ele vale uma vez só, por 10 minutos.</p>
        ) : previa ? (
          <div className="flex flex-col gap-1">
            <span className="rotulo">{previa.convidadoPor ? `${previa.convidadoPor} chamou você para` : 'Você foi chamado para'}</span>
            <b className="font-display text-[48px] max-md:text-[36px]">{previa.servidor || host}</b>
            {(previa.tipo === 'convidado' || previa.sala) && (
              <p className="m-0 text-[15px]">
                {previa.sala ? <>Você entra direto na sala <b>{previa.sala.nome}</b>.</> : 'Você entra direto na primeira sala.'}
                {previa.tipo === 'convidado' && ' Acesso de convidado por 24 h: dá para assistir, ouvir e falar.'}
              </p>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-2"><span className="skeleton h-4 w-40" /><span className="skeleton h-12 w-64" /></div>
        )}
        {!conhecido && (
          <p className="m-0 border border-texto bg-superficie-alta px-3 py-2 text-[14px]">
            Este servidor não é o oficial: <b>{host}</b>. Entre só se conhece quem mandou o link.
          </p>
        )}
        {!link.aparelho && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="nome" className="font-bold">Seu nome</label>
            <input id="nome" className="campo" value={nome} onChange={(e) => setNome(e.target.value)} autoComplete="nickname" maxLength={32}
              aria-invalid={!!erro} aria-describedby="nome-ajuda" autoFocus />
            <span id="nome-ajuda" className="text-[13px] text-texto-fraco">É como a galera vê você.</span>
          </div>
        )}
        {!link.aparelho && previa && base?.avatar && (
          <label className="flex min-h-11 items-center gap-3">
            <input type="checkbox" className="size-4" checked={usarBase} onChange={(e) => setUsarBase(e.target.checked)} />
            <img src={base.avatar} alt="" width={40} height={40} className="size-10 shrink-0 border border-texto object-cover" />
            <span className="flex flex-col"><b>Usar a minha foto</b><span className="text-[13px] text-texto-fraco">A mesma dos outros servidores. Cada servidor guarda a sua cópia.</span></span>
          </label>
        )}
        {fixo && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="convite-login" className="font-bold">Usuário para entrar <span className="font-normal text-texto-fraco">(opcional)</span></label>
            <input id="convite-login" className="campo" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username"
              autoCapitalize="none" spellCheck={false} maxLength={24} placeholder={sugerirLogin(nome) || 'seu.usuario'}
              aria-invalid={!!erroLogin} aria-describedby="convite-login-ajuda" />
            <span id="convite-login-ajuda" className={`text-[13px] ${erroLogin ? 'text-perigo' : 'text-texto-fraco'}`} role={erroLogin ? 'alert' : undefined}>
              {erroLogin ?? 'Serve para entrar com senha em outro aparelho. Dá para criar depois.'}
            </span>
          </div>
        )}
        {erro && <p role="alert" className="m-0 text-perigo">{erro}</p>}
        <div className="flex gap-2">
          <button type="button" className="btn" onClick={onTrocar} disabled={ocupado}>Outro link</button>
          <button type="submit" className="btn btn-prim btn-lg flex-1" disabled={ocupado || (!previa && !link.aparelho)}>
            {ocupado ? 'Entrando…' : conhecido ? 'Entrar' : `Entrar em ${host}`}
          </button>
        </div>
        {!link.aparelho && previa && naWeb() && <PeloNavegador link={`${link.servidor}/c/${link.codigo}`} />}
        {!link.aparelho && previa && <BlocoBeta />}
      </div>
    </form>
  );
}

/**
 * Web invite preview: what this device does, and the way into the Windows app for whoever has it
 * (`/c/` now lands here, so the old "Abrir no app" link lives here too).
 */
function PeloNavegador({ link }: { link: string }) {
  const [copiado, setCopiado] = useState(false);
  if (ehCelular()) return <p className="m-0 text-[14px] text-texto-fraco">Pelo celular você fala e assiste às telas da galera.</p>;
  return (
    <div className="flex flex-col gap-2 border-t border-borda pt-3 text-[14px]">
      <p className="m-0">Pelo navegador você fala, assiste e transmite a tela (sem o som do jogo).</p>
      <p className="m-0 text-texto-fraco">Já usa o app no Windows? Abra o app e cole este link.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(link).then(() => setCopiado(true), () => undefined)}>
          {copiado ? 'Link copiado' : 'Copiar o link'}
        </button>
        <a className="btn btn-fant" href={LINK_BAIXAR} target="_blank" rel="noopener noreferrer">Baixar o app para Windows</a>
      </div>
    </div>
  );
}

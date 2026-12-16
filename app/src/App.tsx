import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { demoScreen, store } from './lib/config';
import { SERVIDORES_DEMO, comServidoresDemo, modoFalso, servidorFalso } from './lib/falso';
import { ApiError, aoPerderSessao, ehConvidado, servidorReal, type Comunidade, type Escopo, type Pessoa, type Sala, type Servidor, type Usuario } from './lib/servidor';
import {
  chaveServidor, codigoRecuperacao, comunidadeAtual, comunidadeDoEndereco, escolherComunidade, escolherServidor, esquecerServidor, iniciaisServidor, lerServidores, mesmaOrigem,
  ouvirDeepLinks, salvarServidor, servidorAtual, type ServidorSalvo,
} from './lib/servidores';
import { naWeb, temNucleo, useCompacto } from './lib/ambiente';
import { Recuperar } from './screens/entrada/Recuperar';
import type { LinkConvite } from './lib/convite';
import { useUpdater } from './lib/updater';
import { useJanelaVisivel } from './lib/leveza';
import { agendarPresenca } from './lib/presenca';
import { RoomScreen } from './screens/Room';
import { ColarLink, Entrada } from './screens/Entrada';
import { Settings } from './screens/Settings';
import { Novidades } from './screens/Novidades';
import { Perfil } from './screens/Perfil';
import { CartaoPerfil } from './components/CartaoPerfil';
import { UpdateBanner } from './components/UpdateBanner';
import { Faixa, type Acao } from './components/Faixa';
import { Camada05 } from './components/Camada05';
import type { CriarConvite } from './components/Convidar';
import { FaixaConvidado } from './components/Convidado';
import { Saguao } from './screens/Saguao';
import { BarraServidores, type ItemServidor } from './components/BarraServidores';
import { ColunaSalas } from './components/ColunaSalas';
import { CriarComunidade } from './components/CriarComunidade';
import { corDe } from './components/Avatar';
import { abrir as abrirCamada } from './lib/paleta';
import { aoReceberCutucada, receberCutucada, type Cutucada } from './lib/cutucar';
import { criarVigia, type CutucadaDeOutro, type EstadoServidor } from './lib/vigia';
import { somSilenciado } from './lib/cutucadas';
import { iniciarDeteccaoJogo } from './lib/jogo';
import type { PaginaId } from './lib/buscaConfig';
import { aoGsi } from './lib/nucleo';
import { lerPreferencias } from './lib/preferencias';
import { avisar as avisarBora, useBoras } from './lib/bora';
import { FaixaBora, NovoBora } from './components/FaixaBora';
import { destinoCs2, salasVisiveis, subSala } from './lib/cs2';
import { adiarProteger, precisaProteger } from './lib/conta';

export type Overlay = null | 'settings' | 'perfil' | { novidades: string | null } | { cartao: string };

type Aviso = { tipo: 'erro' | 'aviso'; texto: string; acoes?: Acao[] };

type Estado =
  | { fase: 'carregando' }
  | { fase: 'entrada'; voltar?: boolean }
  | { fase: 'erro'; mensagem: string }
  | { fase: 'pronto' };

export function App() {
  const [falso] = useState(modoFalso);
  // Fake mode: one fake server per address (multi-server demo), like one porteiro per instance.
  const falsos = useRef(new Map<string, Servidor>());
  // Phase 2: one client per (origin, community); the session stays per origin.
  const servidorDe = useCallback((url: string, escopo?: Escopo) => {
    if (!falso) return servidorReal(url, escopo);
    const chave = chaveServidor(url, escopo?.id);
    const s = falsos.current.get(chave) ?? servidorFalso(url, escopo);
    falsos.current.set(chave, s);
    return s;
  }, [falso]);
  const [fake] = useState(() => (falso ? servidorDe('https://galera.exemplo') : null));
  const urlFalsa = useRef(fake?.url ?? null);
  const [estado, setEstado] = useState<Estado>({ fase: 'carregando' });
  const [srv, setSrv] = useState<Servidor | null>(null);
  const [nomeServidor, setNomeServidor] = useState('');
  const [membrosConvidam, setMembrosConvidam] = useState(false);
  /** Communities of the open origin (phase 2); null on an older instance. */
  const [comunidades, setComunidades] = useState<Comunidade[] | null>(null);
  const [eu, setEu] = useState<Usuario | null>(null);
  const [salas, setSalas] = useState<Sala[]>([]);
  const [pessoas, setPessoas] = useState<Pessoa[]>([]);
  const [sala, setSala] = useState<string | null>(() => (modoFalso() && demoScreen() !== 'saguao' ? 'cs' : null));
  const visivel = useJanelaVisivel();
  const compacto = useCompacto();
  const visivelRef = useRef(visivel);
  visivelRef.current = visivel;
  const agendaPresenca = useRef<ReturnType<typeof agendarPresenca> | null>(null);
  const avisarPresenca = useCallback(() => agendaPresenca.current?.avisar(), []);
  const escolherSala = useCallback((id: string | null) => {
    setSala(id);
    avisarPresenca();
  }, [avisarPresenca]);
  const [link, setLink] = useState<LinkConvite | null>(null);
  const [aviso, setAviso] = useState<Aviso | null>(null);
  const salaRef = useRef(sala);
  salaRef.current = sala;
  const tela = falso ? demoScreen() : null;
  const [overlay, setOverlay] = useState<Overlay>(
    tela === 'config' ? 'settings' : tela === 'novidades' ? { novidades: null } : tela === 'perfil' ? 'perfil' : null,
  );
  const updater = useUpdater(!!sala, falso);
  const [paginaConfig, setPaginaConfig] = useState<PaginaId>();
  // Demo lobby shows a poke received, as in the prototype; real ones come from aoReceberCutucada.
  const [cutucada, setCutucada] = useState<Cutucada | null>(() => (falso && tela === 'saguao' && new URLSearchParams(location.search).get('grupo') !== 'pequeno'
    ? { id: 'demo', de: 'Rafa', recado: 'a sala tá pronta', salaId: 'cs', salaNome: 'CS' } : null));
  // A poke from another saved server (lib/vigia.ts) asks to go there; one from the open server shows the strip.
  const deOutroServidor = useRef<(c: CutucadaDeOutro) => void>(() => undefined);
  useEffect(() => aoReceberCutucada((c) => ((c as CutucadaDeOutro).servidor ? deOutroServidor.current(c as CutucadaDeOutro) : setCutucada(c))), []);
  // CS2 team sub-room: kept here until GET /api/salas lists it (only occupied ones are listed).
  const [subSalaAtual, setSubSalaAtual] = useState<Sala | null>(null);
  const salaAtual = salas.find((s) => s.id === sala) ?? (subSalaAtual?.id === sala ? subSalaAtual : undefined);
  const [boraAberto, setBoraAberto] = useState(false);
  const [protejaAdiado, setProtejaAdiado] = useState(false);
  // Recovery link (web): `/r/CODE` arrives as `#recuperar=CODE` and wins over any session in this browser.
  const [recuperar, setRecuperar] = useState(() => (naWeb() ? codigoRecuperacao() : null));
  const srvRecuperar = useMemo(() => (recuperar ? servidorDe(location.origin) : null), [recuperar, servidorDe]);
  const bora = useBoras(estado.fase === 'pronto' ? srv : null, eu?.id ?? null, pessoas, (id) => salas.find((s) => s.id === id)?.nome ?? null, visivel);
  const visiveis = salasVisiveis(salas, salaAtual);

  // Only the latest load may write: a slow answer from the community left behind is dropped (phase 2, item 4).
  const geracao = useRef(0);
  /**
   * `entrarEm`: the invite's room right after accepting it; 'primeira' for a guest invite without one.
   * `comunidade`: on a phase 2 instance, the community to open (else the last one on this origin, else the default).
   */
  const carregar = useCallback(async (s0: Servidor, entrarEm?: string | 'primeira', comunidade?: string | null) => {
    const minha = ++geracao.current;
    try {
      const info = await s0.info().catch(() => null);
      let s = s0;
      let lista: Comunidade[] | null = null;
      if (info?.comunidades) {
        lista = await s0.comunidades();
        const quero = comunidade ?? comunidadeAtual(s0.url);
        const escolhida = lista.find((c) => c.id === quero) ?? lista.find((c) => c.padrao) ?? lista[0];
        if (!escolhida) {
          if (minha === geracao.current) setEstado({ fase: 'erro', mensagem: 'Você não está em nenhuma comunidade deste servidor. Peça um convite novo.' });
          return;
        }
        s = servidorDe(s0.url, { id: escolhida.id, padrao: escolhida.padrao });
      }
      const com = lista?.find((c) => c.id === s.escopo?.id);
      // Presence comes from LiveKit; if it is down the rest of the app still opens.
      const [u, ss, ps, det] = await Promise.all([s.eu(), s.salas(), s.pessoas().catch(() => []), com ? s.configComunidade().catch(() => com) : null]);
      if (minha !== geracao.current) return;
      setSrv(s);
      // /api/eu carries the default community's role: here the role is this community's.
      setEu(com ? { ...u, papel: com.papel, convidadoAte: com.convidadoAte } : u);
      setSalas(ss);
      setPessoas(ps);
      setComunidades(lista);
      const nomeInstancia = info?.nome ?? new URL(s.url).host;
      setNomeServidor(com?.nome ?? nomeInstancia);
      setMembrosConvidam(det ? !!det.membrosConvidam : !!info?.membrosConvidam);
      const primeira = [...ss].sort((a, b) => a.ordem - b.ordem)[0]?.id;
      const destino = entrarEm === 'primeira' ? primeira : entrarEm && ss.some((x) => x.id === entrarEm) ? entrarEm : undefined;
      if (destino) escolherSala(destino);
      if (com) escolherComunidade(s.url, com.id);
      if (!fake) salvarServidor({ url: s.url, nome: nomeInstancia, ...(lista ? { comunidades: lista.map(({ id, nome, padrao }) => ({ id, nome, padrao })) } : {}) });
      setEstado({ fase: 'pronto' });
    } catch (e) {
      if (minha !== geracao.current) return;
      if (e instanceof ApiError && e.status === 401) setEstado({ fase: 'entrada' });
      else setEstado({ fase: 'erro', mensagem: e instanceof Error ? e.message : String(e) });
    }
  }, [fake, escolherSala, servidorDe]);

  const iniciar = useCallback(async () => {
    setEstado({ fase: 'carregando' });
    const url = urlFalsa.current ?? servidorAtual();
    if (!url) return setEstado({ fase: 'entrada' });
    const s = servidorDe(url);
    if (!(await s.temSessao())) return setEstado({ fase: 'entrada' });
    // A web push click lands as /app/#servidor=ID: open that community of this origin.
    await carregar(s, undefined, naWeb() ? comunidadeDoEndereco() : undefined);
  }, [carregar, fake, servidorDe]);

  useEffect(() => void iniciar(), [iniciar]);

  function irParaConvite(l: LinkConvite) {
    setAviso(null);
    setLink(l);
    setOverlay(null);
    setEstado((e) => (e.fase === 'pronto' ? { fase: 'entrada', voltar: true } : { fase: 'entrada' }));
  }

  // Invite links opened in the browser come back as stackcall://entrar and land here.
  // In a call the link only asks; the call keeps running even after "Abrir" (the room stays mounted).
  const abrirConvite = useRef((l: LinkConvite) => irParaConvite(l));
  abrirConvite.current = (l: LinkConvite) => {
    if (!salaRef.current) return irParaConvite(l);
    setAviso({
      tipo: 'aviso',
      texto: `Convite recebido de ${new URL(l.servidor).host}. Abrir?`,
      acoes: [{ rotulo: 'Abrir', principal: true, onClick: () => irParaConvite(l) }, { rotulo: 'Agora não', onClick: () => setAviso(null) }],
    });
  };
  useEffect(() => {
    let parar: (() => void) | undefined;
    let vivo = true;
    void ouvirDeepLinks((l) => abrirConvite.current(l)).then((f) => (vivo ? (parar = f) : f()));
    return () => {
      vivo = false;
      parar?.();
    };
  }, []);

  // Session over (401 from any call, or the Rust event): back to the entry screen. A call in
  // progress keeps running only if the person says so. Only the open server counts: other saved
  // servers are polled in the background (multi-server) and their 401 must not drop this one.
  const srvRef = useRef(srv);
  srvRef.current = srv;
  useEffect(() => {
    const encerrar = (origemPerdida?: string) => {
      if (origemPerdida && !mesmaOrigem(origemPerdida, srvRef.current?.url ?? servidorAtual())) return;
      setOverlay(null);
      setEstado({ fase: 'entrada' });
      const texto = 'Sua sessão neste aparelho acabou. Entre de novo com um convite.';
      if (!salaRef.current) return setAviso({ tipo: 'aviso', texto });
      setAviso({
        tipo: 'aviso',
        texto: `${texto} Você ainda está na voz: quer continuar?`,
        acoes: [
          { rotulo: 'Sair da voz', principal: true, onClick: () => { setSala(null); setAviso(null); } },
          { rotulo: 'Continuar na voz', onClick: () => setAviso({
            tipo: 'aviso', texto: 'Você continua na voz, sem sessão neste aparelho.',
            acoes: [{ rotulo: 'Sair da voz', onClick: () => { setSala(null); setAviso(null); } }],
          }) },
        ],
      });
    };
    const parar = aoPerderSessao((url) => encerrar(url));
    let pararEvento: (() => void) | undefined;
    let vivo = true;
    if (isTauri()) void listen<{ origem?: string }>('sessao-encerrada', (e) => encerrar(e.payload?.origem)).then((f) => (vivo ? (pararEvento = f) : f()), () => undefined);
    return () => {
      vivo = false;
      parar();
      pararEvento?.();
    };
  }, []);

  useEffect(() => {
    if (!srv || estado.fase !== 'pronto') return;
    let ativa = true;
    const agenda = agendarPresenca(async () => {
      const [ps, ss] = await Promise.allSettled([srv.pessoas(), srv.salas()]);
      if (ativa) {
        if (ps.status === 'fulfilled') setPessoas(ps.value);
        if (ss.status === 'fulfilled') setSalas(ss.value);
      }
      return [ps, ss].some((r) => r.status === 'rejected' && r.reason instanceof ApiError && r.reason.status === 429);
    }, visivelRef.current);
    agendaPresenca.current = agenda;
    window.addEventListener('focus', avisarPresenca);
    return () => {
      ativa = false;
      agenda.parar();
      agendaPresenca.current = null;
      window.removeEventListener('focus', avisarPresenca);
    };
  }, [srv, estado.fase, avisarPresenca]);
  useEffect(() => agendaPresenca.current?.visibilidade(visivel), [visivel]);

  // Game in the presence: the core is asked every 30 s while the preference is on.
  useEffect(() => {
    if (!srv || estado.fase !== 'pronto' || falso) return;
    return iniciarDeteccaoJogo(srv);
  }, [srv, estado.fase, falso]);

  // Opens "Novidades" once after an update.
  useEffect(() => {
    if (fake) return;
    const seen = store.get('versaoVista');
    if (seen && seen !== updater.current) setOverlay({ novidades: seen });
    store.set('versaoVista', updater.current);
  }, [updater.current]);

  /** 204 from DELETE /api/eu/conta: the session is gone already (the Rust side dropped it too). */
  function contaExcluida() {
    if (srv && !falso) esquecerServidor(srv.url);
    setSala(null);
    setOverlay(null);
    setSrv(null);
    setEstado({ fase: 'entrada' });
    setAviso({ tipo: 'aviso', texto: 'Conta excluída deste servidor. As cópias de segurança antigas expiram em até 14 dias.' });
  }

  async function sairDoAparelho() {
    if (!srv) return;
    await srv.sair();
    if (!falso) esquecerServidor(srv.url);
    setSala(null);
    setOverlay(null);
    setSrv(null);
    setEstado({ fase: 'entrada' });
  }

  // "+" on the server bar: create a community here (phase 2) or paste an invite, over the current screen.
  const [adicionando, setAdicionando] = useState(false);
  const [listaServidores, setListaServidores] = useState(false);
  function pedirAdicionar() {
    if (!salaRef.current) return setAdicionando(true);
    setAviso({
      tipo: 'aviso',
      texto: comunidades ? 'Criar ou entrar em outra comunidade sai da voz quando ela abrir.' : 'Entrar em outro servidor sai da voz quando você entrar nele.',
      acoes: [
        { rotulo: 'Continuar', principal: true, onClick: () => { setAviso(null); setAdicionando(true); } },
        { rotulo: 'Ficar', onClick: () => setAviso(null) },
      ],
    });
  }

  deOutroServidor.current = (c) => setAviso({
    tipo: 'aviso',
    texto: `${c.de} te cutucou em ${c.servidor.nome}${c.recado.trim() ? `: “${c.recado.trim()}”` : '.'}`,
    acoes: [
      { rotulo: `Ir para ${c.servidor.nome}`, principal: true, onClick: () => { setAviso(null); pedirTroca(c.servidor.url, c.servidor.comunidade); } },
      { rotulo: 'Fechar', onClick: () => setAviso(null) },
    ],
  });

  // Other saved servers, watched in the background on the desktop (multi-server item 4).
  const [estadoVigia, setEstadoVigia] = useState<Map<string, EstadoServidor>>(new Map());
  const vigia = useRef<ReturnType<typeof criarVigia> | null>(null);
  const vigiadosRef = useRef<ItemServidor[]>([]);
  useEffect(() => {
    // The web app watches only the other communities of its own origin (the bar lists nothing else there).
    if (estado.fase !== 'pronto' || !srv || !(isTauri() || falso || naWeb())) return;
    const v = criarVigia(() => vigiadosRef.current.filter((x) => !x.atual), servidorDe, {
      aoCutucada: (c) => receberCutucada(c, { silenciado: somSilenciado() }),
      aoBora: (b, autor, s) => {
        const ir = () => { setAviso(null); pedirTrocaRef.current(s.url, s.comunidade); };
        avisarBora(b, autor, null, s.nome, ir);
        setAviso({
          tipo: 'aviso', texto: `${autor} chamou: bora? em ${s.nome}${b.recado ? `: “${b.recado}”` : '.'}`,
          acoes: [{ rotulo: `Ir para ${s.nome}`, principal: true, onClick: ir }, { rotulo: 'Fechar', onClick: () => setAviso(null) }],
        });
      },
      aoEntrouCall: (p, s) => {
        if (!lerPreferencias().avisoCallOutros || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
        new Notification(`${p.nome} entrou em call`, { body: s.nome, tag: `call-${chaveServidor(s.url, s.comunidade)}-${p.id}` });
      },
      aoMudar: setEstadoVigia,
    });
    vigia.current = v;
    return () => { v.parar(); vigia.current = null; };
  }, [estado.fase, srv, falso, servidorDe]);

  /**
   * Switching server or community leaves the call and stops the screen (Filippe's choice for phases 1 and 2):
   * ask first when in one. Unmounting the room ends voice and the native transmission (useLiveRoom).
   */
  function pedirTroca(url: string, comunidade?: string) {
    if (!salaRef.current) return trocarServidor(url, comunidade);
    const nomeSala = salas.find((s) => s.id === salaRef.current)?.nome ?? 'uma sala';
    const qual = srv && mesmaOrigem(url, srv.url) && comunidade ? 'comunidade' : 'servidor';
    setAviso({
      tipo: 'aviso',
      texto: `Você está na voz em ${nomeSala}, em ${nomeServidor}. Trocar de ${qual} sai da voz e para a sua transmissão.`,
      acoes: [
        { rotulo: 'Trocar e sair da voz', principal: true, onClick: () => { setAviso(null); trocarServidor(url, comunidade); } },
        { rotulo: 'Ficar', onClick: () => setAviso(null) },
      ],
    });
  }

  // The watcher and the hash listener outlive renders: they call the latest pedirTroca.
  const pedirTrocaRef = useRef(pedirTroca);
  pedirTrocaRef.current = pedirTroca;
  useEffect(() => {
    if (!naWeb()) return;
    const aoMudar = () => {
      const id = comunidadeDoEndereco();
      if (id && id !== srvRef.current?.escopo?.id) pedirTrocaRef.current(location.origin, id);
    };
    window.addEventListener('hashchange', aoMudar);
    return () => window.removeEventListener('hashchange', aoMudar);
  }, []);

  function trocarServidor(url: string, comunidade?: string) {
    if (falso) urlFalsa.current = url;
    vigia.current?.limpar(chaveServidor(url, comunidade));
    escolherServidor(url);
    if (comunidade) escolherComunidade(url, comunidade);
    const saiuDe = salaRef.current ? `${salas.find((s) => s.id === salaRef.current)?.nome ?? 'a sala'}, em ${nomeServidor}` : null;
    // Nothing of the old community stays on screen: rooms, people, the chat (it lives in the room) and pokes.
    setSala(null);
    setSubSalaAtual(null);
    setSalas([]);
    setPessoas([]);
    setCutucada(null);
    setOverlay(null);
    void iniciar().then(() => saiuDe && setAviso({ tipo: 'aviso', texto: `Você saiu da voz em ${saiuDe}. Se estava transmitindo, a transmissão parou.` }));
  }

  const criarConvite: CriarConvite = async ({ tipo, salaId }) => {
    if (!srv) throw new Error('Sem servidor.');
    return srv.criarConvite({ tipo, salaId });
  };

  async function remover(p: Pessoa | Usuario) {
    if (!srv) return;
    setAviso(null);
    try {
      // Phase 2: kick from this community; the legacy route would remove the account from the instance.
      await (srv.escopo ? srv.expulsar(p.id) : srv.remover(p.id));
      setPessoas((ps) => ps.filter((x) => x.id !== p.id));
    } catch (e) {
      setAviso({
        tipo: 'erro',
        texto: `Não deu para remover ${p.nome}. ${e instanceof Error ? e.message : String(e)}`,
        acoes: [{ rotulo: 'Tentar de novo', onClick: () => void remover(p) }],
      });
    }
  }

  async function amigo(id: string, sim: boolean) {
    if (!srv) return;
    setPessoas((ps) => ps.map((p) => (p.id === id ? { ...p, amigo: sim } : p)));
    await srv.amigo(id, sim).catch(() => setPessoas((ps) => ps.map((p) => (p.id === id ? { ...p, amigo: !sim } : p))));
  }

  const podeAdministrar = eu?.papel === 'dono' || eu?.papel === 'admin';
  // Same rule as the porteiro: owner and admins, members when membros_convidam is on; never a guest.
  const convidado = ehConvidado(eu);
  const convidar = !convidado && (podeAdministrar || membrosConvidam) ? criarConvite : undefined;
  const cartao = overlay && typeof overlay === 'object' && 'cartao' in overlay
    ? (overlay.cartao === eu?.id ? eu : pessoas.find((p) => p.id === overlay.cartao)) ?? null
    : null;

  // A call survives the entry screen (invite opened, session over): the room stays mounted, hidden.
  const comSala = !!(srv && eu && (estado.fase === 'pronto' || (estado.fase === 'entrada' && sala)));
  let corpo = null;
  if (recuperar && srvRecuperar) {
    corpo = (
      <Recuperar servidor={srvRecuperar} codigo={recuperar} onSair={() => { setRecuperar(null); setEstado({ fase: 'entrada' }); }}
        onEntrou={(s) => {
          setRecuperar(null);
          setLink(null);
          setSala(null);
          setAviso({ tipo: 'aviso', texto: 'Acesso recuperado. Os outros aparelhos saíram da conta.' });
          void carregar(s);
        }} />
    );
  } else if (estado.fase === 'carregando') {
    corpo = (
      <div className="grid h-full grid-rows-[auto_minmax(0,1fr)] gap-4 px-5 pt-4 pb-5" aria-busy="true" aria-label="Carregando">
        <div className="flex gap-3">
          <div className="skeleton h-[52px] w-[260px]" />
          <div className="skeleton h-[52px] w-[420px]" />
          <div className="skeleton ml-auto size-11" />
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_340px] gap-4"><div className="skeleton" /><div className="skeleton" /></div>
      </div>
    );
  } else if (estado.fase === 'erro') {
    corpo = (
      <div className="flex h-full items-center justify-center p-8">
        <div className="janela flex w-[520px] max-w-full flex-col">
          <div className="barra barra-ar">Sem conexão</div>
          <div className="flex flex-col gap-4 p-5">
            <h1 className="text-[40px]">Servidor fora do alcance</h1>
            <p role="alert" className="m-0">{estado.mensagem}</p>
            <p className="m-0 text-[14px] text-texto-fraco">Confira a internet. Se ela estiver boa, o servidor pode estar reiniciando.</p>
            <div className="flex gap-2">
              <button type="button" className="btn btn-prim" onClick={() => void iniciar()}>Tentar de novo</button>
              <button type="button" className="btn" onClick={() => setEstado({ fase: 'entrada', voltar: true })}>Usar outro convite</button>
            </div>
          </div>
        </div>
      </div>
    );
  } else if (estado.fase === 'entrada' || !srv || !eu) {
    corpo = (
      <Entrada
        link={link}
        servidorDe={servidorDe}
        onLink={setLink}
        onConfig={() => setOverlay('settings')}
        onVoltar={estado.fase === 'entrada' && estado.voltar && srv ? () => { setLink(null); setEstado({ fase: 'pronto' }); } : undefined}
        onEntrou={(s, _nome, novo) => {
          setLink(null);
          setSala(null);
          setAviso(null);
          if (!falso) escolherServidor(s.url);
          void carregar(s, novo.salaId ?? (ehConvidado(novo) ? 'primeira' : undefined), novo.servidorId);
        }}
      />
    );
  }

  // "Sala do mapa do CS2": the GSI team moves me to the CT/TR sub-room, and back at the end of the match.
  const cs2 = useRef({ srv, salaAtual, salas, ocupado: false });
  Object.assign(cs2.current, { srv, salaAtual, salas });
  useEffect(() => aoGsi((e) => {
    const c = cs2.current;
    if (!c.srv || c.ocupado || !lerPreferencias().cs2SalaMapa) return;
    const d = destinoCs2(e, c.salaAtual);
    if (!d) return;
    if (d.ir === 'pai') return escolherSala(d.pai);
    const pai = c.salas.find((s) => s.id === d.pai);
    if (!pai) return;
    c.ocupado = true;
    c.srv.tokenCs2(d.pai, d.time).then((id) => {
      setSubSalaAtual(subSala(id, pai, d.time));
      escolherSala(id);
    }, (err: unknown) => setAviso({ tipo: 'erro', texto: `Não deu para entrar na sala do time. ${err instanceof Error ? err.message : String(err)}` }))
      .finally(() => (c.ocupado = false));
  }), [escolherSala]);

  const casca = !compacto;
  // Saved servers for the bar; the open one first if it is not saved yet (demo, or before salvarServidor).
  const salvos: ServidorSalvo[] = falso ? [{ url: 'https://galera.exemplo', nome: 'Galera' }, ...(comServidoresDemo() ? SERVIDORES_DEMO : [])] : lerServidores();
  // The web app belongs to its own origin; the open origin uses the fresh community list.
  const origens: ServidorSalvo[] = srv ? (naWeb() ? [{ url: srv.url, nome: nomeServidor }]
    : [...(salvos.some((x) => mesmaOrigem(x.url, srv.url)) ? [] : [{ url: srv.url, nome: nomeServidor || new URL(srv.url).host }]), ...salvos]) : [];
  const itensServidor: ItemServidor[] = srv ? origens.flatMap((x): Omit<ItemServidor, 'atual'>[] => {
    const lista = mesmaOrigem(x.url, srv.url) ? comunidades ?? undefined : x.comunidades;
    return lista?.length ? lista.map((c) => ({ url: x.url, nome: c.nome, comunidade: c.id, padrao: c.padrao })) : [{ url: x.url, nome: x.nome }];
  }).map((x) => ({
    ...x, ...estadoVigia.get(chaveServidor(x.url, x.comunidade)),
    atual: mesmaOrigem(x.url, srv.url) && (x.comunidade ?? null) === (srv.escopo?.id ?? null),
  })) : [];
  vigiadosRef.current = itensServidor;
  const telaPrincipal = (
    <>
        {comSala && srv && eu && !sala && (
          <div hidden={!!corpo && !casca} className="h-full">
            <Saguao
              nomeServidor={nomeServidor} eu={eu} salas={visiveis} pessoas={pessoas} cutucada={cutucada}
              onSala={(id) => {
                if (cutucada?.salaId === id) setCutucada(null);
                escolherSala(id);
              }}
              onConfig={() => setOverlay('settings')} onServidores={() => setListaServidores(true)}
              onCriarSala={podeAdministrar ? () => { setPaginaConfig('salas'); setOverlay('settings'); } : undefined}
              onPasso={(pagina) => { setPaginaConfig(pagina); setOverlay('settings'); }}
              onPerfil={() => setOverlay('perfil')}
              onCartao={(id) => setOverlay({ cartao: id })}
              convidar={convidar} podeConvidado={podeAdministrar}
              onFecharCutucada={() => setCutucada(null)}
              onBora={convidado ? undefined : () => setBoraAberto(true)}
            />
          </div>
        )}
        {comSala && srv && eu && sala && (
          <div hidden={!!corpo && !casca} className="h-full">
            <RoomScreen
              servidor={srv} nomeServidor={nomeServidor} eu={eu} salas={visiveis} pessoas={pessoas} sala={sala} demo={falso}
              onSala={escolherSala}
              onPresenceChange={avisarPresenca}
              onConfig={() => setOverlay('settings')} onServidores={() => setListaServidores(true)}
              onPerfil={() => setOverlay('perfil')}
              onCartao={(id) => setOverlay({ cartao: id })}
              convidar={convidar} podeConvidado={podeAdministrar}
              onAmigo={(id, sim) => void amigo(id, sim)}
              cutucada={cutucada} onFecharCutucada={() => setCutucada(null)}
              onBora={convidado ? undefined : () => setBoraAberto(true)}
            />
          </div>
        )}
    </>
  );

  return (
    <div className="flex h-full flex-col overflow-clip">
      <UpdateBanner updater={updater} inCall={!!sala} room={salas.find((s) => s.id === sala)?.nome ?? ''} onNotes={() => setOverlay({ novidades: null })} />
      {aviso && (
        <Faixa tipo={aviso.tipo} acoes={aviso.acoes} onFechar={aviso.acoes?.length ? undefined : () => setAviso(null)} className="mx-5 mt-3 shrink-0">
          {aviso.texto}
        </Faixa>
      )}
      {comSala && eu?.convidadoAte != null && <FaixaConvidado ate={eu.convidadoAte} className="mx-5 mt-3 shrink-0 max-md:mx-2.5 max-md:mt-2" />}
      {comSala && !sala && eu && !recuperar && !protejaAdiado && precisaProteger(eu) && (
        <Faixa tipo="aviso" className="mx-5 mt-3 shrink-0 max-md:mx-2.5 max-md:mt-2" acoes={[
          { rotulo: 'Proteger', principal: true, onClick: () => { setPaginaConfig('seguranca'); setOverlay('settings'); } },
          { rotulo: 'Depois', onClick: () => { adiarProteger(); setProtejaAdiado(true); } },
        ]}>
          <b>Proteja sua conta:</b> crie seu usuário e uma passkey para entrar de qualquer aparelho.
        </Faixa>
      )}
      {comSala && eu && (
        <div className="mx-5 mt-3 empty:hidden max-md:mx-2.5 max-md:mt-2">
          <FaixaBora boras={bora.boras} euId={eu.id} pessoas={pessoas} salas={visiveis} salaAtual={sala}
            onResponder={(id, r) => void bora.responder(id, r).catch((e: Error) => setAviso({ tipo: 'erro', texto: `Não deu para responder. ${e.message}` }))}
            onEncerrar={(id) => void bora.encerrar(id).catch(() => undefined)}
            onEntrar={(id) => escolherSala(id)} />
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        {comSala && srv && eu && (casca ? (
          // Desktop shell (docs/specs/multiservidor.md): server bar, rooms column, then the lobby or the room.
          <div hidden={!!corpo} className="grid h-full grid-cols-[64px_256px_minmax(0,1fr)] gap-x-4 pt-4 pb-5 pl-5 max-[1279px]:grid-cols-[64px_232px_minmax(0,1fr)]">
            <BarraServidores servidores={itensServidor} web={naWeb()} comunidades={!!comunidades} onTrocar={pedirTroca}
              onAdicionar={pedirAdicionar}
              onAjuda={() => { setPaginaConfig('ajuda'); setOverlay('settings'); }} />
            <ColunaSalas nomeServidor={nomeServidor} salas={visiveis} sala={sala} pessoas={pessoas} eu={eu}
              onSala={(id) => { if (cutucada?.salaId === id) setCutucada(null); escolherSala(id); }}
              onConfig={() => setOverlay('settings')} onPerfil={() => setOverlay('perfil')} onBusca={() => abrirCamada('paleta')}
              onClipes={temNucleo() ? () => abrirCamada('clipes') : undefined}
              onBora={convidado ? undefined : () => setBoraAberto(true)} onCartao={(id) => setOverlay({ cartao: id })} />
            <div className="min-h-0 min-w-0">{telaPrincipal}</div>
          </div>
        ) : telaPrincipal)}
        {corpo}
        {listaServidores && (
          // Phone: the server bar becomes a list behind the server name (multi-server R3).
          <div role="dialog" aria-modal="true" aria-label="Servidores" className="absolute inset-0 z-30 flex flex-col bg-fundo p-2.5"
            onKeyDown={(e) => e.key === 'Escape' && setListaServidores(false)}>
            <div className="janela flex min-h-0 flex-col">
              <div className="barra">Servidores<button type="button" className="btn btn-fant btn-icone ml-auto text-superficie" aria-label="Fechar" autoFocus onClick={() => setListaServidores(false)}>✕</button></div>
              <ul className="m-0 flex list-none flex-col overflow-y-auto p-0">
                {itensServidor.map((x) => (
                  <li key={chaveServidor(x.url, x.comunidade)} className="border-t border-borda first:border-t-0">
                    <button type="button" aria-current={x.atual ? 'true' : undefined} onClick={() => { setListaServidores(false); if (!x.atual) pedirTroca(x.url, x.comunidade); }}
                      className={`flex min-h-14 w-full items-center gap-3 border-0 px-3 text-left ${x.atual ? 'bg-superficie-alta' : 'bg-transparent'}`}>
                      <span aria-hidden="true" className={`grid size-10 shrink-0 place-items-center border border-texto font-display text-[15px] text-[#111] ${x.atual ? 'outline-2 outline-offset-2 outline-texto' : ''}`} style={{ background: corDe(chaveServidor(x.url, x.comunidade)) }}>{iniciaisServidor(x.nome)}</span>
                      <b className="min-w-0 flex-1 truncate">{x.nome}</b>
                      <span className="text-[13px] text-texto-fraco">{x.atual ? 'aberto' : ''}</span>
                    </button>
                  </li>
                ))}
                {(!naWeb() || !!comunidades) && (
                  <li className="border-t border-borda">
                    <button type="button" className="flex min-h-14 w-full items-center gap-3 border-0 bg-transparent px-3 text-left font-bold" onClick={() => { setListaServidores(false); pedirAdicionar(); }}>
                      <span aria-hidden="true" className="grid size-10 place-items-center border border-texto text-[20px]">+</span>{comunidades ? 'Criar comunidade ou colar convite' : 'Entrar em outro servidor'}
                    </button>
                  </li>
                )}
                <li className="border-t border-borda">
                  <button type="button" className="flex min-h-14 w-full items-center gap-3 border-0 bg-transparent px-3 text-left" onClick={() => { setListaServidores(false); setOverlay('settings'); }}>
                    <span aria-hidden="true" className="grid size-10 place-items-center border border-texto">⚙</span>Configurações deste servidor
                  </button>
                </li>
              </ul>
            </div>
          </div>
        )}
        {adicionando && (
          <div role="dialog" aria-modal="true" aria-label={comunidades ? 'Criar comunidade ou colar convite' : 'Entrar em outro servidor'}
            className="absolute inset-0 z-30 flex items-center justify-center overflow-y-auto bg-fundo/85 p-4 max-md:items-start max-md:p-2.5"
            onKeyDown={(e) => e.key === 'Escape' && setAdicionando(false)}>
            <div className={`flex max-w-full flex-col gap-2 ${comunidades && eu?.criacao ? 'w-[920px]' : 'w-[480px]'}`}>
              <div className={comunidades && eu?.criacao ? 'grid grid-cols-2 items-start gap-4 max-md:grid-cols-1' : 'contents'}>
                {comunidades && eu?.criacao && srv && (
                  <CriarComunidade criacao={eu.criacao} criar={(nome) => srv.criarComunidade(nome)} onCriada={(c) => {
                    setAdicionando(false);
                    setComunidades((cs) => [...(cs ?? []), c]);
                    trocarServidor(srv.url, c.id);
                  }} />
                )}
                {/* The web app only opens invites to its own origin; the PC also takes another server's. */}
                <ColarLink onLink={(l) => { setAdicionando(false); irParaConvite(l); }} />
              </div>
              <button type="button" className="btn btn-fant self-start" onClick={() => setAdicionando(false)}>Cancelar</button>
            </div>
          </div>
        )}
        {boraAberto && (
          <NovoBora salas={visiveis} salaPadrao={sala} onFechar={() => setBoraAberto(false)} onEnviar={(o) => bora.criar(o)} />
        )}
        <Camada05 servidor={estado.fase === 'pronto' ? srv : null} eu={eu} pessoas={pessoas} salas={visiveis} sala={sala}
          onSala={escolherSala} onCartao={(id) => setOverlay({ cartao: id })}
          onConfig={(pagina) => { setPaginaConfig(pagina); setOverlay('settings'); }} />
        {overlay === 'settings' && (
          <Settings
            updater={updater} inCall={!!sala} servidor={estado.fase === 'pronto' ? srv : null} eu={eu} salas={salas} pessoas={pessoas}
            onClose={() => { setOverlay(null); setPaginaConfig(undefined); }} onNotes={() => setOverlay({ novidades: null })} onPerfil={() => setOverlay('perfil')}
            pagina={paginaConfig ?? (falso ? (new URLSearchParams(location.search).get('pagina') as PaginaId | null) ?? undefined : undefined)}
            onSalas={setSalas} onPessoas={setPessoas} onSair={() => void sairDoAparelho()} onTrocar={trocarServidor} onEu={setEu} onContaExcluida={contaExcluida}
            onComunidade={(c) => {
              setComunidades((cs) => cs?.map((x) => (x.id === c.id ? { ...x, nome: c.nome } : x)) ?? cs);
              setNomeServidor(c.nome);
              setMembrosConvidam(!!c.membrosConvidam);
            }}
            onColarConvite={() => { setOverlay(null); setLink(null); setEstado({ fase: 'entrada', voltar: !!srv }); }}
          />
        )}
        {overlay === 'perfil' && srv && eu && (
          <Perfil servidor={srv} eu={eu} onFechar={() => setOverlay(null)} onSalvo={(u) => {
            setEu(u);
            setOverlay(null);
          }} />
        )}
        {cartao && eu && (
          <CartaoPerfil
            pessoa={cartao} souEu={cartao.id === eu.id} comunidade={!!srv?.escopo}
            podeRemover={podeAdministrar && cartao.papel !== 'dono' && (eu.papel === 'dono' || cartao.papel === 'membro')}
            onAmigo={convidado ? undefined : (sim) => void amigo(cartao.id, sim)}
            onEditar={() => setOverlay('perfil')}
            onRemover={() => {
              setOverlay(null);
              void remover(cartao);
            }}
            onFechar={() => setOverlay(null)}
          />
        )}
        {overlay && typeof overlay === 'object' && 'novidades' in overlay && (
          <Novidades from={overlay.novidades} current={updater.current} onClose={() => setOverlay(null)} onHistory={() => setOverlay('settings')} />
        )}
      </div>
    </div>
  );
}

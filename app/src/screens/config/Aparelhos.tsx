import { useEffect, useState, type FormEvent } from 'react';
import { Cabecalho } from '../../components/Controles';
import { Faixa } from '../../components/Faixa';
import { dataCurta, usadoEm } from '../../lib/aparelhos';
import { ApiError, type Aparelho, type PreviaAparelho, type Servidor } from '../../lib/servidor';
import { codigoCurtoValido, normalizarCodigoCurto } from '../../lib/conta';

/**
 * "Aparelhos": where my account is open, most recently used first, and a way to remove one
 * (a QR sent by mistake, a lost phone). The current device has no Remover: the porteiro answers 409.
 */
export function PaginaAparelhos({ servidor }: { servidor: Servidor | null }) {
  const [lista, setLista] = useState<Aparelho[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [confirma, setConfirma] = useState<string | null>(null);
  const [removendo, setRemovendo] = useState<string | null>(null);
  const [aviso, setAviso] = useState('');

  const carregar = () => {
    if (!servidor) return;
    setErro(null);
    servidor.aparelhos().then(setLista, (e: unknown) => setErro(e instanceof Error ? e.message : String(e)));
  };
  useEffect(carregar, [servidor]);

  async function remover(a: Aparelho) {
    if (!servidor) return;
    setRemovendo(a.id);
    setAviso('');
    try {
      await servidor.removerAparelho(a.id);
      setLista((l) => l?.filter((x) => x.id !== a.id) ?? l);
      setConfirma(null);
      setAviso(`${a.nomeAparelho} saiu da sua conta.`);
    } catch (e) {
      setErro(e instanceof Error ? e.message : String(e));
    } finally {
      setRemovendo(null);
    }
  }

  return (
    <>
      <Cabecalho rotulo={lista ? `Você · ${lista.length} ${lista.length === 1 ? 'aparelho' : 'aparelhos'}` : 'Você'} titulo="Aparelhos">
        Onde a sua conta está aberta. Remova o que não é seu ou que você não usa mais, como um QR enviado por engano ou um celular perdido.
      </Cabecalho>
      {!servidor ? <p className="m-0 text-texto-fraco">Entre num servidor para ver os seus aparelhos.</p> : (
        <>
          {erro && <Faixa acoes={[{ rotulo: 'Tentar de novo', onClick: carregar }]} onFechar={() => setErro(null)}>Não deu para ler ou remover o aparelho. {erro}</Faixa>}
          <ConectarAparelho servidor={servidor} onConectou={carregar} />
          {aviso && <p role="status" className="m-0 text-[14px]">{aviso}</p>}
          {lista === null && !erro ? (
            <div className="flex flex-col gap-3" aria-busy="true" aria-label="Carregando os aparelhos">
              <div className="skeleton h-[76px]" /><div className="skeleton h-[76px]" />
            </div>
          ) : lista && (
            <ul aria-label="Seus aparelhos" className="m-0 flex list-none flex-col gap-3 p-0">
              {lista.map((a) => (
                <li key={a.id} className="janela flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
                  <div className="flex min-w-0 flex-1 basis-[240px] flex-col gap-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <b className="text-[16px] break-words">{a.nomeAparelho}</b>
                      {a.atual && <span className="rotulo border border-texto px-1.5 py-0.5 text-texto">este aparelho</span>}
                    </span>
                    <span className="text-[13px] text-texto-fraco">
                      Último uso: {a.atual ? 'agora' : usadoEm(a.ultimoUso)} · entrou em {dataCurta(a.criadoEm)}
                    </span>
                  </div>
                  {!a.atual && (confirma === a.id ? (
                    <div className="flex basis-full flex-col gap-2 border-t border-borda pt-3" role="group" aria-label={`Remover ${a.nomeAparelho}`}>
                      <p className="m-0 text-[14px]"><b>Remover {a.nomeAparelho}?</b> Ele sai da sua conta e só volta se entrar de novo. Uma chamada aberta nele pode continuar até sair da sala.</p>
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className="btn border-perigo text-perigo" disabled={removendo === a.id} onClick={() => void remover(a)}>
                          {removendo === a.id ? 'Removendo…' : 'Confirmar remoção'}
                        </button>
                        <button type="button" className="btn btn-fant" disabled={removendo === a.id} onClick={() => setConfirma(null)}>Cancelar</button>
                      </div>
                    </div>
                  ) : (
                    <button type="button" className="btn" aria-label={`Remover ${a.nomeAparelho}`} onClick={() => { setConfirma(a.id); setAviso(''); }}>Remover</button>
                  ))}
                </li>
              ))}
              {lista.length === 1 && lista[0].atual && <li className="text-[14px] text-texto-fraco">Só este aparelho entra na sua conta.</li>}
            </ul>
          )}
        </>
      )}
    </>
  );
}

/**
 * "Conectar um aparelho" (docs/specs/conta.md): the PC app shows a short code; here a signed-in browser
 * types it, sees which device asked (against someone dictating their own code) and only then authorizes.
 */
function ConectarAparelho({ servidor, onConectou }: { servidor: Servidor; onConectou(): void }) {
  const [codigo, setCodigo] = useState('');
  const [previa, setPrevia] = useState<PreviaAparelho | null>(null);
  const [erro, setErro] = useState<string>();
  const [feito, setFeito] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const pronto = codigoCurtoValido(codigo);

  const falhou = (e: unknown) => {
    setErro(e instanceof ApiError && e.status === 404 ? 'Código errado ou vencido. Gere outro no aparelho.' : e instanceof Error ? e.message : String(e));
    setPrevia(null);
  };

  async function verificar(e: FormEvent) {
    e.preventDefault();
    setOcupado(true);
    setErro(undefined);
    setFeito('');
    await servidor.previaAparelho(codigo).then(setPrevia, falhou);
    setOcupado(false);
  }

  async function confirmar() {
    if (!previa) return;
    setOcupado(true);
    try {
      await servidor.autorizarAparelho(codigo);
      setFeito(`Pronto. ${previa.nomeAparelho} entrou na sua conta.`);
      setPrevia(null);
      setCodigo('');
      onConectou();
    } catch (e) {
      falhou(e);
    } finally {
      setOcupado(false);
    }
  }

  return (
    <section data-ajuste="aparelhos-conectar" className="janela flex flex-col" aria-labelledby="conectar-titulo">
      <h2 id="conectar-titulo" className="barra m-0">Conectar um aparelho</h2>
      <div className="flex flex-col gap-3 p-4">
        {previa ? (
          <div className="flex flex-col gap-3" role="group" aria-label="Confirmar o aparelho">
            <p className="m-0"><b>Conectar {previa.nomeAparelho}?</b> O pedido foi feito {usadoEm(previa.criadoEm)}. Ele entra na sua conta como você.</p>
            <p className="m-0 text-[14px] text-texto-fraco">Confirme só se este aparelho está na sua frente agora.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn btn-prim" disabled={ocupado} onClick={() => void confirmar()}>{ocupado ? 'Conectando…' : 'Conectar'}</button>
              <button type="button" className="btn btn-fant" disabled={ocupado} onClick={() => setPrevia(null)}>Cancelar</button>
            </div>
          </div>
        ) : (
          <form onSubmit={verificar} className="flex flex-col gap-2">
            <label htmlFor="codigo-curto" className="font-bold">Código que aparece no aparelho</label>
            <div className="flex flex-wrap gap-2">
              <input id="codigo-curto" className="campo font-mono min-w-0 flex-1 basis-[180px] text-[18px] tracking-widest uppercase" value={codigo}
                onChange={(e) => setCodigo(normalizarCodigoCurto(e.target.value))} placeholder="ABCD-1234" autoComplete="one-time-code"
                autoCapitalize="characters" spellCheck={false} maxLength={9} aria-invalid={!!erro} aria-describedby="codigo-ajuda" />
              <button type="submit" className="btn" disabled={!pronto || ocupado}>{ocupado ? 'Verificando…' : 'Continuar'}</button>
            </div>
            <span id="codigo-ajuda" className={`text-[13px] ${erro ? 'text-perigo' : 'text-texto-fraco'}`} role={erro ? 'alert' : undefined}>
              {erro ?? 'No app do PC, escolha "Entrar pelo navegador". Só digite um código que aparece agora num aparelho seu: ninguém do Stackcall pede este código.'}
            </span>
          </form>
        )}
        {feito && <p role="status" className="m-0 text-[14px]">{feito}</p>}
      </div>
    </section>
  );
}

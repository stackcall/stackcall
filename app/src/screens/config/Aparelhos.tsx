import { useEffect, useState } from 'react';
import { Cabecalho } from '../../components/Controles';
import { Faixa } from '../../components/Faixa';
import { dataCurta, usadoEm } from '../../lib/aparelhos';
import type { Aparelho, Servidor } from '../../lib/servidor';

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
                      <p className="m-0 text-[14px]"><b>Remover {a.nomeAparelho}?</b> Ele sai da sua conta e não entra mais sem um convite ou QR novo. Uma chamada aberta nele pode continuar até sair da sala.</p>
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

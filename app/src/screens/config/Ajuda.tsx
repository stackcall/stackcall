import { CopiarLinkApp } from '../../components/CopiarLinkApp';
import { Cabecalho } from '../../components/Controles';
import { LINK_BAIXAR, TAREFAS, linhasPara, plataformaAtual, teclaPaleta } from '../../lib/ajuda';
import type { PaginaId } from '../../lib/buscaConfig';

/**
 * Configurações › Como usar: one window per task, with the text for this platform and a button to the
 * place that does it (only when that page exists for this person). Texts live in lib/ajuda.ts.
 */
export function PaginaAjuda({ visiveis, destaque, onAbrir }: { visiveis: readonly PaginaId[]; destaque?: string; onAbrir(p: PaginaId): void }) {
  const plataforma = plataformaAtual();
  const onde = plataforma === 'app' ? 'no app do Windows' : plataforma === 'celular' ? 'no celular' : 'no navegador do computador';
  return (
    <>
      <Cabecalho rotulo={`App · ${onde}`} titulo="Como usar">
        O que dá para fazer e onde fica, {onde}. {plataforma === 'celular' ? 'Procure também pela busca de Configurações.' : `Procure também pela busca de Configurações ou com ${teclaPaleta()}.`}
      </Cabecalho>
      <div className="grid grid-cols-2 gap-3 max-[900px]:grid-cols-1">
        {TAREFAS.map((t) => {
          const id = `ajuda-${t.id}`;
          const destino = t.destino && visiveis.includes(t.destino.pagina) && (!t.destino.so || t.destino.so === plataforma) ? t.destino : null;
          const baixar = t.baixar && plataforma === 'navegador';
          return (
            <section key={t.id} data-ajuste={id} aria-labelledby={`${id}-titulo`}
              className={`janela flex flex-col ${destaque === id ? 'outline-2 outline-offset-2 outline-destaque' : ''}`}>
              <h2 id={`${id}-titulo`} className="barra m-0">{t.titulo}</h2>
              <div className="flex flex-1 flex-col gap-3 p-4">
                {linhasPara(t, plataforma).map((l) => <p key={l.texto} className="m-0 text-[15px]">{l.texto}</p>)}
                {t.id === 'baixar' && <CopiarLinkApp />}
                {(destino || baixar) && (
                  <div className="mt-auto flex flex-wrap gap-2 pt-1">
                    {destino && <button type="button" className="btn" onClick={() => onAbrir(destino.pagina)}>{destino.rotulo}</button>}
                    {baixar && <a className="btn" href={LINK_BAIXAR} target="_blank" rel="noopener noreferrer">Baixar o app para Windows</a>}
                  </div>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}

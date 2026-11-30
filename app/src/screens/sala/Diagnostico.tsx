import { useEffect, useRef, useState } from 'react';
import { COLUNAS, textoDiagnostico, type AmostraDiagnostico } from '../../lib/diagnostico';
import { Popover, type Ancora } from './Popover';

/** "Diagnóstico da transmissão": five samples per stage of my stream, readable and copyable as plain text. */
export function PainelDiagnostico({ ancora, diagnosticar, onFechar }: {
  ancora: Ancora; diagnosticar(): Promise<AmostraDiagnostico[]>; onFechar(): void;
}) {
  const [estado, setEstado] = useState<'medindo' | { erro: string } | AmostraDiagnostico[]>('medindo');
  const [copia, setCopia] = useState<'' | 'copiado' | 'manual'>('');
  const texto = useRef<HTMLTextAreaElement>(null);
  const medir = () => {
    setEstado('medindo');
    setCopia('');
    diagnosticar().then(setEstado, (e: unknown) => setEstado({ erro: e instanceof Error ? e.message : String(e) }));
  };
  useEffect(medir, []);
  const amostras = Array.isArray(estado) ? estado : null;

  async function copiar() {
    if (!amostras) return;
    try {
      await navigator.clipboard.writeText(textoDiagnostico(amostras));
      setCopia('copiado');
    } catch {
      setCopia('manual'); // the text below is selected: Ctrl+C
      requestAnimationFrame(() => texto.current?.select());
    }
  }

  return (
    <Popover ancora={ancora} onFechar={onFechar} rotulo="Diagnóstico da transmissão" className="flex w-[580px] max-w-[calc(100vw-16px)] flex-col">
      <div className="barra">Diagnóstico da transmissão<span className="ml-auto font-medium normal-case">{amostras ? `${amostras.length} amostras` : ''}</span></div>
      <div className="flex max-h-[calc(100dvh-80px)] flex-col gap-3 overflow-y-auto p-4">
        {estado === 'medindo' ? (
          <div role="status" aria-busy="true" className="flex flex-col gap-2">
            <p className="m-0 text-[14px]">Medindo 5 amostras da sua transmissão…</p>
            <span className="skeleton block h-[180px]" />
          </div>
        ) : !amostras ? (
          <div role="alert" className="flex flex-col items-start gap-2">
            <p className="m-0 text-[14px] text-perigo">{(estado as { erro: string }).erro}</p>
            <button type="button" className="btn btn-sm" onClick={medir}>Tentar de novo</button>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse font-mono text-[13px] tabular-nums">
                <caption className="sr-only">Uma coluna por amostra; “—” quando o núcleo não mediu.</caption>
                <thead>
                  <tr className="border-b border-texto">
                    <th scope="col" className="py-1.5 pr-3 text-left font-bold">Etapa</th>
                    {amostras.map((_, i) => <th key={i} scope="col" className="px-2 py-1.5 text-right font-bold">#{i + 1}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {COLUNAS.map((c) => (
                    <tr key={c.titulo} className="border-b border-borda last:border-b-0">
                      <th scope="row" className="py-1.5 pr-3 text-left font-sans font-medium whitespace-nowrap">{c.titulo}</th>
                      {amostras.map((a, i) => <td key={i} className="px-2 py-1.5 text-right whitespace-nowrap">{c.valor(a)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn btn-sm" onClick={() => void copiar()}>Copiar</button>
              <button type="button" className="btn btn-fant btn-sm" onClick={medir}>Medir de novo</button>
              {copia === 'copiado' && <span role="status" className="text-[13px]">Copiado em texto puro.</span>}
            </div>
            {copia === 'manual' && (
              <>
                <p role="alert" className="m-0 text-[13px] text-perigo">Não deu para copiar sozinho. O texto abaixo está selecionado: copie com Ctrl+C.</p>
                <textarea ref={texto} readOnly className="campo min-h-[120px] font-mono text-[12px]" value={textoDiagnostico(amostras)} aria-label="Diagnóstico em texto puro" />
              </>
            )}
          </>
        )}
      </div>
    </Popover>
  );
}

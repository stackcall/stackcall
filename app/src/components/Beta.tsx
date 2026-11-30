import { BETA } from '../lib/beta';

/** What works and what does not yet, next to the invite (lib/beta.ts). */
export function BlocoBeta() {
  return (
    <section aria-labelledby="beta-titulo" className="@container flex flex-col gap-2 border-t border-borda pt-4 text-[14px]">
      <b id="beta-titulo" className="rotulo text-texto">Beta · o que esperar</b>
      <div className="grid gap-3 @md:grid-cols-2">
        <div>
          <b>Já funciona</b>
          <ul className="m-0 mt-1 flex list-disc flex-col gap-0.5 pl-5">{BETA.funciona.map((t) => <li key={t}>{t}</li>)}</ul>
        </div>
        <div>
          <b>Ainda não</b>
          <ul className="m-0 mt-1 flex list-disc flex-col gap-0.5 pl-5 text-texto-fraco">{BETA.ainda.map((t) => <li key={t}>{t}</li>)}</ul>
        </div>
      </div>
      <p className="m-0 text-texto-fraco">{BETA.problema}</p>
    </section>
  );
}

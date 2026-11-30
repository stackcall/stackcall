import { useEffect, useState } from 'react';
import { acessoAte, faltaAcesso } from '../lib/convidado';

/** Re-reads the clock every minute, for texts that count down. */
function useMinuto() {
  const [agora, setAgora] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setAgora(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return agora;
}

/** "convidado · 5 h" next to a guest's name, in Pessoas. */
export function SeloConvidado({ ate }: { ate: number }) {
  const agora = useMinuto();
  const falta = faltaAcesso(ate, agora);
  return (
    <span className="rotulo shrink-0 border border-current px-1 py-px" title={`Convidado. O acesso ${falta === 'acabou' ? 'acabou' : `acaba em ${falta}`}.`}>
      convidado · {falta}
    </span>
  );
}

/** Quiet strip for the guest: when their access ends. */
export function FaixaConvidado({ ate, className = '' }: { ate: number; className?: string }) {
  const agora = useMinuto();
  return (
    <p className={`m-0 flex min-h-8 items-center gap-2 border border-texto bg-superficie-alta px-3 text-[13px] ${className}`}>
      <b>Convidado</b><span aria-hidden="true">·</span><span>acesso até {acessoAte(ate, new Date(agora))}</span>
    </p>
  );
}

import { useMemo, useState } from 'react';
import { FaixaCutucada } from '../components/FaixaCutucada';
import { Topo } from '../components/Topo';
import type { Cutucada } from '../lib/cutucar';
import { esperaCutucar, marcarCutucada, somSilenciado } from '../lib/cutucadas';
import { abrir } from '../lib/paleta';
import { temNucleo, useCompacto } from '../lib/ambiente';
import { ehConvidado, type Pessoa, type Sala, type Servidor, type Usuario } from '../lib/servidor';
import type { CriarConvite } from '../components/Convidar';
import { useDemoRoom } from '../room/demo';
import { useLiveRoom } from '../room/useLiveRoom';
import { useReconexao } from '../room/reconexao';
import { RoomView } from './sala/Sala';

export type RoomProps = {
  servidor: Servidor;
  nomeServidor: string;
  eu: Usuario;
  salas: Sala[];
  pessoas: Pessoa[];
  sala: string | null;
  demo: boolean;
  onSala(id: string | null): void;
  onPresenceChange?(): void;
  onConfig(): void;
  onServidores?(): void;
  onPerfil(): void;
  onCartao(id: string): void;
  /** Absent when I cannot invite (guest, or a member while membros_convidam is off): no Convidar button. */
  convidar?: CriarConvite;
  /** Owner and admins: may also invite a guest for 24 h. */
  podeConvidado?: boolean;
  onAmigo(id: string, sim: boolean): void;
  /** Poke received (lib/cutucar.ts); the strip stays until closed or until entering that room. */
  cutucada?: Cutucada | null;
  onFecharCutucada?(): void;
  onBora?(): void;
};

export type ComSala = Omit<RoomProps, 'sala'> & { sala: Sala };

/** Top bar (shared with the lobby), the poke strip when there is one, then the live room. */
export function RoomScreen(props: RoomProps) {
  const ativa = props.salas.find((s) => s.id === props.sala);
  const { cutucada, onFecharCutucada } = props;
  const compacto = useCompacto();
  const deVolta = async (para: string) => {
    if (esperaCutucar(para) > 0) return onFecharCutucada?.();
    await props.servidor.cutucar(para, '').then(() => {
      marcarCutucada(para);
      onFecharCutucada?.();
    }, () => undefined);
  };
  return (
    <div className={`grid h-full grid-cols-[minmax(0,1fr)] gap-4 overflow-hidden ${compacto ? 'px-5 pt-4 pb-5 max-md:gap-2 max-md:px-2.5 max-md:pt-2 max-md:pb-2' : 'pr-5'}`}
      style={{ gridTemplateRows: `${compacto ? 'auto ' : ''}${cutucada ? 'auto ' : ''}minmax(0,1fr)` }}>
      {/* Desktop: the server bar and rooms column (App) replace the top bar. */}
      {compacto && <Topo nomeServidor={props.nomeServidor} salas={props.salas} sala={props.sala} pessoas={props.pessoas} eu={props.eu}
        onSala={props.onSala} onConfig={props.onConfig} onPerfil={props.onPerfil} onBusca={() => abrir('paleta')} onClipes={temNucleo() ? () => abrir('clipes') : undefined} onBora={props.onBora} onServidores={props.onServidores} />}
      {cutucada && onFecharCutucada && (
        <FaixaCutucada cutucada={cutucada} silenciado={somSilenciado()} onFechar={onFecharCutucada}
          onEntrar={cutucada.salaId && cutucada.salaId !== props.sala ? () => { props.onSala(cutucada.salaId); onFecharCutucada(); } : undefined}
          onCutucarDeVolta={cutucada.deId && !ehConvidado(props.eu) ? () => void deVolta(cutucada.deId!) : undefined} />
      )}
      {ativa && (props.demo ? <DemoRoom key={ativa.id} {...props} sala={ativa} /> : <LiveRoom key={ativa.id} {...props} sala={ativa} />)}
    </div>
  );
}

function LiveRoom(props: ComSala) {
  const [tentativa, setTentativa] = useState(0);
  const session = useMemo(() => ({ servidor: props.servidor }), [props.servidor, tentativa]);
  const model = useLiveRoom(session, props.sala.id, props.onPresenceChange);
  const rec = useReconexao(model.state, model.autoRetry !== false, () => setTentativa((n) => n + 1));
  return <RoomView {...props} model={model} reconexao={rec} onRetry={rec.reconectar} />;
}


function DemoRoom(props: ComSala) {
  const model = useDemoRoom(props.sala.id, { id: props.eu.id, name: props.eu.nome });
  return <RoomView {...props} model={model} reconexao={{ falhas: 0, esgotou: true }} onRetry={() => undefined} />;
}

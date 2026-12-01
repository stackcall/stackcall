import { useState, type FormEvent } from 'react';
import { NAME_PATTERN } from '../lib/config';
import { ApiError, type Comunidade, type Usuario } from '../lib/servidor';

type Criacao = NonNullable<Usuario['criacao']>;

/** Why this account cannot create a community now (policy or quota), or null when it can. */
export function motivoSemCriar(c: Criacao) {
  if (!c.permitido) return 'Neste servidor, só o dono e os admins da instância criam comunidades.';
  if (c.usados >= c.limite) return `Você já é dono de ${c.usados} de ${c.limite} comunidades, o limite deste servidor. O dono da instância pode aumentar o limite.`;
  return null;
}

/**
 * "+" › Criar comunidade (phase 2): same instance and account, a new group with its own rooms, people and
 * invites, with me as owner. The porteiro decides (403 policy, 409 quota) even when `criacao` is stale.
 */
export function CriarComunidade({ criacao, criar, onCriada }: { criacao: Criacao; criar(nome: string): Promise<Comunidade>; onCriada(c: Comunidade): void }) {
  const [nome, setNome] = useState('');
  const [erro, setErro] = useState<string>();
  const [ocupado, setOcupado] = useState(false);
  const motivo = motivoSemCriar(criacao);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (!NAME_PATTERN.test(nome.trim())) return setErro('Use de 1 a 32 caracteres, sem dois-pontos.');
    setOcupado(true);
    setErro(undefined);
    try {
      onCriada(await criar(nome.trim()));
    } catch (e) {
      setErro(e instanceof ApiError && e.status === 403 ? motivoSemCriar({ ...criacao, permitido: false })!
        : e instanceof ApiError && e.status === 409 ? motivoSemCriar({ ...criacao, usados: Math.max(criacao.usados, criacao.limite) })!
          : e instanceof Error ? e.message : String(e));
      setOcupado(false);
    }
  }

  return (
    <form onSubmit={enviar} className="janela flex flex-col" aria-label="Criar comunidade">
      <div className="barra">Criar comunidade<span className="ml-auto font-mono font-medium tabular-nums">{criacao.usados}/{criacao.limite}</span></div>
      <div className="flex flex-col gap-3 p-5">
        <p className="m-0 text-[14px] text-texto-fraco">Você vira o dono. Ela começa com a sala Geral e tem convites próprios, neste mesmo servidor e com a mesma conta.</p>
        <label htmlFor="comunidade-nome" className="font-bold">Nome da comunidade</label>
        <input id="comunidade-nome" className="campo" value={nome} onChange={(e) => setNome(e.target.value)} maxLength={32} autoComplete="off"
          placeholder="CS da firma" disabled={!!motivo} aria-invalid={!!erro} aria-describedby="comunidade-ajuda" />
        <span id="comunidade-ajuda" role={erro ? 'alert' : undefined} className={`text-[13px] ${erro ? 'text-perigo' : 'text-texto-fraco'}`}>
          {erro ?? motivo ?? 'Dá para trocar o nome depois, em Configurações › Geral.'}
        </span>
        <button type="submit" className="btn btn-prim btn-lg" disabled={!!motivo || ocupado || !nome.trim()}>{ocupado ? 'Criando…' : 'Criar comunidade'}</button>
      </div>
    </form>
  );
}

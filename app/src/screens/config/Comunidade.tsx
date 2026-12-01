import { useEffect, useState, type FormEvent } from 'react';
import { Chave, Linha, Segmento } from '../../components/Controles';
import { Faixa } from '../../components/Faixa';
import { NAME_PATTERN } from '../../lib/config';
import type { Comunidade, ConfigInstancia, Servidor } from '../../lib/servidor';

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Servidor › Geral, phase 2, owner of this community: its name and whether members invite.
 * `onSalvo`: the app updates the bar and the rooms column with the new name at once.
 */
export function ConfigComunidade({ servidor, onSalvo }: { servidor: Servidor; onSalvo?(c: Comunidade): void }) {
  const [c, setC] = useState<Comunidade | null>(null);
  const [nome, setNome] = useState('');
  const [erro, setErro] = useState<string>();
  const [ocupado, setOcupado] = useState(false);
  useEffect(() => void servidor.configComunidade().then((x) => { setC(x); setNome(x.nome); }, (e) => setErro(msg(e))), [servidor]);

  async function salvar(d: { nome?: string; membrosConvidam?: boolean }) {
    setOcupado(true);
    setErro(undefined);
    try {
      const x = await servidor.salvarComunidade(d);
      setC(x);
      setNome(x.nome);
      onSalvo?.(x);
    } catch (e) {
      setErro(msg(e));
    }
    setOcupado(false);
  }
  function enviar(e: FormEvent) {
    e.preventDefault();
    if (!NAME_PATTERN.test(nome.trim())) return setErro('Use de 1 a 32 caracteres, sem dois-pontos.');
    void salvar({ nome: nome.trim() });
  }

  if (!c) return erro ? <Faixa>{erro}</Faixa> : <div className="skeleton h-[120px]" aria-label="Carregando a comunidade" />;
  return (
    <div className="flex flex-col">
      <Linha ajuste="comunidade-nome" titulo="Nome da comunidade" descricao="Aparece na barra de servidores e no convite.">
        <form onSubmit={enviar} className="flex min-w-0 flex-1 basis-[320px] flex-wrap gap-2">
          <input className="campo min-w-0 flex-1 basis-[220px]" aria-label="Nome da comunidade" value={nome} maxLength={32}
            onChange={(e) => setNome(e.target.value)} autoComplete="off" />
          <button type="submit" className="btn btn-prim" disabled={ocupado || nome.trim() === c.nome || !nome.trim()}>Salvar nome</button>
        </form>
      </Linha>
      <Linha ajuste="comunidade-convites" titulo="Membros convidam" descricao="Membros também criam convites de um uso. Links de grupo e de visita continuam com o dono e os admins.">
        <Chave ligado={!!c.membrosConvidam} rotulo="Membros convidam" disabled={ocupado} onMudar={(v) => void salvar({ membrosConvidam: v })} />
      </Linha>
      {erro && <Faixa>{erro}</Faixa>}
    </div>
  );
}

/** Servidor › Geral, phase 2, instance owner only: who may create communities and how many each account owns. */
export function ConfigInstancia({ servidor }: { servidor: Servidor }) {
  const [cfg, setCfg] = useState<ConfigInstancia | null>(null);
  const [limite, setLimite] = useState('');
  const [erro, setErro] = useState<string>();
  const [ocupado, setOcupado] = useState(false);
  useEffect(() => void servidor.configInstancia().then((x) => { setCfg(x); setLimite(String(x.maxServidoresPorPessoa)); }, (e) => setErro(msg(e))), [servidor]);

  async function salvar(d: Partial<ConfigInstancia>) {
    setOcupado(true);
    setErro(undefined);
    try {
      const x = await servidor.salvarInstancia(d);
      setCfg(x);
      setLimite(String(x.maxServidoresPorPessoa));
    } catch (e) {
      setErro(msg(e));
    }
    setOcupado(false);
  }
  const n = Number(limite);
  const valido = Number.isInteger(n) && n >= 1;

  if (!cfg) return erro ? <Faixa>{erro}</Faixa> : <div className="skeleton h-[120px]" aria-label="Carregando a instância" />;
  return (
    <div className="flex flex-col">
      <Linha ajuste="instancia-criacao" titulo="Quem cria comunidades" descricao="Vale para as próximas criações; as comunidades que já existem continuam.">
        <Segmento rotulo="Quem cria comunidades" valor={cfg.criacaoServidores} disabled={ocupado}
          opcoes={[['todos', 'Toda conta'], ['admins', 'Só admins da instância']]} onMudar={(v) => void salvar({ criacaoServidores: v })} />
      </Linha>
      <Linha ajuste="instancia-limite" titulo="Comunidades por pessoa" descricao="Quantas comunidades cada conta pode ter como dona. Baixar o limite não apaga nenhuma.">
        <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (valido) void salvar({ maxServidoresPorPessoa: n }); }}>
          <input type="number" min={1} className="campo w-20 font-mono tabular-nums" aria-label="Comunidades por pessoa" value={limite}
            aria-invalid={!valido} onChange={(e) => setLimite(e.target.value)} />
          <button type="submit" className="btn" disabled={ocupado || !valido || n === cfg.maxServidoresPorPessoa}>Salvar</button>
        </form>
      </Linha>
      {erro && <Faixa>{erro}</Faixa>}
    </div>
  );
}

import { useState, type ReactNode } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { LINK_BAIXAR } from '../lib/ajuda';

/** Link to the outside: the app opens the system browser, the web a new tab. */
export function LinkExterno({ href, children, className = 'font-bold underline underline-offset-[3px]' }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className}
      onClick={(e) => { if (isTauri()) { e.preventDefault(); void openUrl(href).catch(() => undefined); } }}>{children}</a>
  );
}

/**
 * "Copiar link para baixar o app" (item 7): the releases page, to send to a friend. When the
 * clipboard refuses, the link shows selected so the person copies it by hand.
 */
export function CopiarLinkApp({ principal = false }: { principal?: boolean }) {
  const [estado, setEstado] = useState<'pronto' | 'copiado' | 'manual'>('pronto');
  async function copiar() {
    try {
      await navigator.clipboard.writeText(LINK_BAIXAR);
      setEstado('copiado');
    } catch {
      setEstado('manual');
    }
  }
  return (
    <span className="flex flex-col gap-1.5">
      <button type="button" className={`btn self-start ${principal ? 'btn-prim' : ''}`} onClick={() => void copiar()}>
        {estado === 'copiado' ? 'Link copiado' : 'Copiar link para baixar o app'}
      </button>
      {estado === 'manual' && (
        <input readOnly value={LINK_BAIXAR} aria-label="Link para baixar o app" className="campo font-mono text-[13px]" ref={(el) => el?.select()} />
      )}
    </span>
  );
}

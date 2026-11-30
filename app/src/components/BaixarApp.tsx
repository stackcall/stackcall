import { useState } from 'react';
import { LINK_BAIXAR, adiarBaixarApp, mostrarBaixarApp, plataformaAtual } from '../lib/ajuda';

/** Lobby card for a Windows browser: the app streams with game audio and works with the game in front. */
export function BaixarApp() {
  const [visivel, setVisivel] = useState(() => mostrarBaixarApp(plataformaAtual()));
  if (!visivel) return null;
  return (
    <section className="janela flex flex-col" aria-labelledby="baixar-titulo">
      <h2 id="baixar-titulo" className="barra m-0">App para Windows</h2>
      <div className="flex flex-col gap-3 p-4">
        <p className="m-0 text-[15px]">Pelo app, a transmissão vai com o som do jogo e os atalhos funcionam com o jogo na frente. O replay e os clipes também são só do app.</p>
        <p className="m-0 text-[13px] text-texto-fraco">Na página, baixe o arquivo que termina em _x64-setup.exe. Se o Windows avisar, clique em Mais informações e depois em Executar assim mesmo.</p>
        <div className="flex flex-wrap gap-2">
          <a className="btn btn-prim" href={LINK_BAIXAR} target="_blank" rel="noopener noreferrer">Baixar o app para Windows</a>
          <button type="button" className="btn btn-fant" onClick={() => { adiarBaixarApp(); setVisivel(false); }}>Agora não</button>
        </div>
      </div>
    </section>
  );
}

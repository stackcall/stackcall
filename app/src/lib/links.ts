/** A chat message split into plain text and https links. Messages come from other people: only https opens. */
export type Parte = { texto: string; link?: string };

// Not glued to a word ("xhttps://…" stays text).
const URL_HTTPS = /(?<![\w/])https:\/\/[^\s<>"']+/gi;
// Punctuation that ends a sentence is not part of the link: "veja https://x.com." opens https://x.com.
const PONTA = /[.,;:!?)\]}]+$/;

export function partesComLinks(texto: string): Parte[] {
  const partes: Parte[] = [];
  let ultimo = 0;
  for (const m of texto.matchAll(URL_HTTPS)) {
    const bruto = m[0].replace(PONTA, '');
    let link: string | null = null;
    try {
      link = new URL(bruto).protocol === 'https:' ? bruto : null;
    } catch {
      link = null;
    }
    if (!link) continue;
    if (m.index > ultimo) partes.push({ texto: texto.slice(ultimo, m.index) });
    partes.push({ texto: link, link });
    ultimo = m.index + bruto.length;
  }
  if (ultimo < texto.length) partes.push({ texto: texto.slice(ultimo) });
  return partes;
}

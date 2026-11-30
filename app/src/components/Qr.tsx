import { encode } from 'uqr';

/** QR code drawn as one SVG path (black on white, readable in both themes). */
export function Qr({ texto, rotulo, className = 'size-[220px]' }: { texto: string; rotulo: string; className?: string }) {
  const { data, size } = encode(texto, { ecc: 'M', border: 2 });
  const caminho = data.flatMap((linha, y) => linha.map((preto, x) => (preto ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={rotulo} className={`${className} shrink-0 bg-white p-1`} shapeRendering="crispEdges">
      <path d={caminho} fill="#111" />
    </svg>
  );
}

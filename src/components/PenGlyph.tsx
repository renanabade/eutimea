// PenGlyph — a caneta do Caderno, na mesma família de traço do SourceIcon (1.6, ponta redonda).
// Mora aqui porque o vínculo de Caderno aparece em dois lugares: no card da grade da área
// (vínculo antigo, por área) e no botão dentro da FONTE (0020). Um desenho só, dois usos.

export function PenGlyph({ size = 23 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 20l3.6-.9L19.2 7.5a2 2 0 0 0-2.7-2.7L4.9 16.4 4 20z" />
      <path d="M13.5 6.5l3 3" />
    </svg>
  );
}

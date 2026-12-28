// src/components/PeopleGlyph.tsx — glifo de LINHA (duas pessoas) que marca uma fonte
// COMPARTILHADA. Discreto, monocromático (herda currentColor), como os SourceIcon.
// Marcador calmo, nunca badge barulhento — a cor nunca é o único portador (vem com
// aria-label/title de "compartilhada").

import type { SVGProps } from "react";

export function PeopleGlyph({ size = 14, ...rest }: { size?: number } & SVGProps<SVGSVGElement>) {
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
      {...rest}
    >
      <circle cx="9" cy="8" r="3" />
      <path d="M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5" />
      <path d="M16 6.2a3 3 0 0 1 0 5.6" />
      <path d="M17.5 14.2c2.3.5 4 2.5 4 4.8" />
    </svg>
  );
}

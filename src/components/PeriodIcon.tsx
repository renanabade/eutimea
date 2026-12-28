// src/components/PeriodIcon.tsx — ícones de LINHA (1 traço, herdam currentColor) para os três
// períodos do dia no Ritmo. Substituem os glifos Unicode (☼ ☀ ☾), que renderizavam diferente por
// SO/fonte e nunca chegavam no nível dos mockups aprovados. Mesma família visual do SourceIcon.

import type { SVGProps } from "react";

export function PeriodIcon({ moment, size = 15 }: { moment: "manha" | "tarde" | "noite"; size?: number }) {
  const p: SVGProps<SVGSVGElement> = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
  };
  switch (moment) {
    case "manha": // nascer do sol — meio-disco + horizonte + raios
      return (
        <svg {...p}>
          <path d="M12 3v4" />
          <path d="M5.6 8.6l1.9 1.9" />
          <path d="M18.4 8.6l-1.9 1.9" />
          <path d="M7 14a5 5 0 0 1 10 0" />
          <path d="M3 14h18" />
          <path d="M5 18h14" />
        </svg>
      );
    case "tarde": // sol pleno — disco + raios ao redor
      return (
        <svg {...p}>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2.5v2.4" />
          <path d="M12 19.1v2.4" />
          <path d="M4.4 4.4l1.7 1.7" />
          <path d="M17.9 17.9l1.7 1.7" />
          <path d="M2.5 12h2.4" />
          <path d="M19.1 12h2.4" />
          <path d="M4.4 19.6l1.7-1.7" />
          <path d="M17.9 6.1l1.7-1.7" />
        </svg>
      );
    case "noite": // lua crescente
      return (
        <svg {...p}>
          <path d="M19.5 14.3A8 8 0 1 1 10.2 4.6a6.3 6.3 0 0 0 9.3 9.7Z" />
        </svg>
      );
  }
}

// src/components/SourceIcon.tsx — ícones de LINHA (1 traço, herdam currentColor) por tipo de fonte.
// Substituem os emojis coloridos na UI: o app é gravado/monocromático (CRITERIOS §2, DESIGN_HOOKS).
// A cor vem do contexto (CSS `color`); o tamanho do prop `size`.

import type { SVGProps } from "react";
import type { SourceType } from "@shared/types";

export function SourceIcon({ type, size = 20 }: { type: SourceType; size?: number }) {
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
  switch (type) {
    case "list": // lista do dia — linhas com check
      return (
        <svg {...p}>
          <path d="M9 6.5h11" />
          <path d="M9 12h11" />
          <path d="M9 17.5h11" />
          <path d="M4 6l1 1 1.8-2.2" />
          <path d="M4 11.5l1 1 1.8-2.2" />
          <path d="M4 17l1 1 1.8-2.2" />
        </svg>
      );
    case "tasks": // tarefas — caixa marcada
      return (
        <svg {...p}>
          <rect x="4" y="4" width="16" height="16" rx="3" />
          <path d="M8.5 12.2l2.3 2.3L16 9" />
        </svg>
      );
    case "rhythm": // ritmo — onda
      return (
        <svg {...p}>
          <path d="M3 13c1.7 0 1.7-4 3.4-4s1.7 4 3.4 4 1.7-4 3.4-4 1.7 4 3.4 4" />
        </svg>
      );
    case "reading_list": // leituras — livro aberto
      return (
        <svg {...p}>
          <path d="M12 7C10.3 5.8 7.7 5.5 5 6v12c2.7-.5 5.3-.2 7 1 1.7-1.2 4.3-1.5 7-1V6c-2.7-.5-5.3-.2-7 1z" />
          <path d="M12 7v12" />
        </svg>
      );
    case "calendar": // calendário — grade com pernas
      return (
        <svg {...p}>
          <rect x="4" y="5.5" width="16" height="14.5" rx="2" />
          <path d="M4 10h16" />
          <path d="M8 3.5v4" />
          <path d="M16 3.5v4" />
        </svg>
      );
    case "timetable": // grade semanal — malha simples, sem moldura de calendário
      return (
        <svg {...p}>
          <path d="M4 6h16M4 12h16M4 18h16M9 3v18M15 3v18" />
        </svg>
      );
    case "picker": // sortear — dado (3 pontos)
      return (
        <svg {...p}>
          <rect x="4" y="4" width="16" height="16" rx="3.5" />
          <circle cx="9" cy="9" r="1.15" fill="currentColor" stroke="none" />
          <circle cx="12" cy="12" r="1.15" fill="currentColor" stroke="none" />
          <circle cx="15" cy="15" r="1.15" fill="currentColor" stroke="none" />
        </svg>
      );
    case "note": // nota — página dobrada
      return (
        <svg {...p}>
          <path d="M6 3.5h7.5L19 9v11.5H6z" />
          <path d="M13 3.5V9h5.5" />
          <path d="M9 13h6" />
          <path d="M9 16.5h4" />
        </svg>
      );
    case "cycle": // ciclo de semanas — grade 2×2 (4 semanas)
      return (
        <svg {...p}>
          <rect x="4" y="4" width="16" height="16" rx="3" />
          <path d="M12 4v16" />
          <path d="M4 12h16" />
        </svg>
      );
    case "planner": // plano — prancheta com check
      return (
        <svg {...p}>
          <rect x="5" y="4.5" width="14" height="16" rx="2" />
          <rect x="9" y="3" width="6" height="3" rx="1" />
          <path d="M8.5 11.5l1.2 1.2 2-2.2" />
          <path d="M14 11.3h2.5" />
          <path d="M8.5 16h8" />
        </svg>
      );
    case "workout": // academia — halter
      return (
        <svg {...p}>
          <path d="M9.5 8v8" />
          <path d="M14.5 8v8" />
          <path d="M9.5 12h5" />
          <path d="M6.5 9.5v5" />
          <path d="M17.5 9.5v5" />
          <path d="M4.5 10.5v3" />
          <path d="M19.5 10.5v3" />
        </svg>
      );
    case "shopping": // compras — carrinho (1 traço, herda currentColor)
      return (
        <svg {...p}>
          <path d="M3 4h2l2 11h10" />
          <path d="M7 7h13l-1.4 6H7" />
          <circle cx="9.5" cy="19" r="1.15" fill="currentColor" stroke="none" />
          <circle cx="16.5" cy="19" r="1.15" fill="currentColor" stroke="none" />
        </svg>
      );
    default:
      return (
        <svg {...p}>
          <circle cx="12" cy="12" r="3.2" />
        </svg>
      );
  }
}

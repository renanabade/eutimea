// src/components/Sheet.tsx — superfície própria pra criação ESTRUTURADA (veredito da mesa
// 2026-07-26: um campo escreve no lugar; três ou mais ganham superfície). No toque ela vem da
// borda de BAIXO (onde o polegar está, acima do teclado); no desktop ancora na borda direita
// como painel. Scrim leve — a lista de referência continua visível atrás.

import { useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useModalA11y } from "@/lib/useModalA11y";
import "./sheet.css";

/** `className` existe para quem escopa seus estilos por CSS Module: a folha fica presa a uma raiz,
 *  e a Sheet vai para `document.body` — fora dela. Sem repassar a classe do módulo aqui, o conteúdo
 *  da folha abre sem estilo, em silêncio. Opcional de propósito: quem não escopa não precisa saber. */
export function Sheet({
  label,
  onClose,
  children,
  className,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  const ref = useModalA11y<HTMLDivElement>(onClose);
  // A alça fecha: tocar nela ou puxá-la para baixo, como nas folhas do sistema.
  const drag = useRef<number | null>(null);
  const move = (dy: number) => {
    if (ref.current) ref.current.style.transform = dy > 0 ? `translateY(${dy}px)` : "";
  };
  // portal: ancestrais com transform/animação criariam contexto de empilhamento e prenderiam
  // o backdrop atrás da navegação — no body, o z-index vale de verdade
  return createPortal(
    <div className="eut-sheet-backdrop" onClick={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={className ? `${className} eut-sheet` : "eut-sheet"}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="eut-sheet-grip"
          aria-hidden="true"
          onPointerDown={(e) => {
            drag.current = e.clientY;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (drag.current !== null) move(e.clientY - drag.current);
          }}
          onPointerUp={(e) => {
            const dy = drag.current === null ? 0 : e.clientY - drag.current;
            drag.current = null;
            move(0);
            if (dy > 60 || Math.abs(dy) < 8) onClose();
          }}
          onPointerCancel={() => {
            drag.current = null;
            move(0);
          }}
        />
        {children}
      </div>
    </div>,
    document.body,
  );
}

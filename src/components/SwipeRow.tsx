// src/components/SwipeRow.tsx — gestos de toque numa linha: arrastar para a direita ou para a
// esquerda dispara uma ação; segurar o dedo abre outra (em geral, editar). Só toque: no mouse e
// no teclado a linha segue igual, e toda ação daqui tem um botão visível equivalente na própria
// tela (regra do AGENTS: a ação principal não depende de gesto escondido).
//
// A rolagem vertical continua nativa (touch-action: pan-y). O arraste só começa quando o dedo anda
// mais para o lado do que para baixo; o toque longo é cancelado por qualquer movimento.

import { useRef, useState, type ReactNode } from "react";
import "./SwipeRow.css";

export type SwipeAction = { label: string; onTrigger: () => void; tone?: "done" | "later" | "trash" };

const TRIGGER = 80;
const MAX = 120;
const HOLD_MS = 500;

export function SwipeRow({
  right,
  left,
  onLongPress,
  children,
  className,
}: {
  /** arrastar para a direita (revela à esquerda) */
  right?: SwipeAction;
  /** arrastar para a esquerda (revela à direita) */
  left?: SwipeAction;
  onLongPress?: () => void;
  children: ReactNode;
  className?: string;
}) {
  const [dx, setDx] = useState(0);
  const [settling, setSettling] = useState(false);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const mode = useRef<"idle" | "swipe" | "scroll">("idle");
  const hold = useRef<number | null>(null);
  const swallowClick = useRef(false);

  const clearHold = () => {
    if (hold.current !== null) {
      window.clearTimeout(hold.current);
      hold.current = null;
    }
  };
  const reset = () => {
    clearHold();
    start.current = null;
    mode.current = "idle";
    setSettling(true);
    setDx(0);
  };

  return (
    <div
      className={`eut-swipe${className ? ` ${className}` : ""}`}
      data-dir={dx > 0 ? "right" : dx < 0 ? "left" : undefined}
      data-armed={Math.abs(dx) >= TRIGGER ? "1" : undefined}
      onPointerDown={(e) => {
        if (e.pointerType !== "touch") return;
        start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
        mode.current = "idle";
        setSettling(false);
        if (onLongPress)
          hold.current = window.setTimeout(() => {
            hold.current = null;
            swallowClick.current = true;
            navigator.vibrate?.(10);
            onLongPress();
            reset();
          }, HOLD_MS);
      }}
      onPointerMove={(e) => {
        const from = start.current;
        if (!from || from.id !== e.pointerId) return;
        const moveX = e.clientX - from.x,
          moveY = e.clientY - from.y;
        if (mode.current === "idle") {
          if (Math.abs(moveX) < 10 && Math.abs(moveY) < 10) return;
          clearHold();
          const sideways = Math.abs(moveX) > Math.abs(moveY) && ((moveX > 0 && right) || (moveX < 0 && left));
          mode.current = sideways ? "swipe" : "scroll";
          if (sideways) (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        }
        if (mode.current === "swipe") {
          const allowed = moveX > 0 ? (right ? moveX : 0) : left ? moveX : 0;
          setDx(Math.max(-MAX, Math.min(MAX, allowed)));
        }
      }}
      onPointerUp={() => {
        if (mode.current === "swipe") {
          swallowClick.current = true;
          if (dx >= TRIGGER) right?.onTrigger();
          else if (dx <= -TRIGGER) left?.onTrigger();
        }
        reset();
      }}
      onPointerCancel={reset}
      // Depois de um arraste ou de um toque longo, o clique que o navegador ainda manda não vale.
      onClickCapture={(e) => {
        if (swallowClick.current) {
          swallowClick.current = false;
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onContextMenu={(e) => {
        if (onLongPress && start.current) e.preventDefault();
      }}
    >
      {/* O fundo ocupa só a faixa que o arraste expôs: a linha pode ficar sobre qualquer superfície. */}
      {right && dx > 0 && (
        <span
          className="eut-swipe-reveal eut-swipe-reveal--right"
          data-tone={right.tone ?? "done"}
          style={{ width: dx }}
          aria-hidden="true"
        >
          {right.label}
        </span>
      )}
      {left && dx < 0 && (
        <span
          className="eut-swipe-reveal eut-swipe-reveal--left"
          data-tone={left.tone ?? "later"}
          style={{ width: -dx }}
          aria-hidden="true"
        >
          {left.label}
        </span>
      )}
      <div
        className="eut-swipe-content"
        data-settling={settling ? "1" : undefined}
        style={dx ? { transform: `translateX(${dx}px)` } : undefined}
        onTransitionEnd={() => setSettling(false)}
      >
        {children}
      </div>
    </div>
  );
}

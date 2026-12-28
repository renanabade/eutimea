// src/lib/useModalA11y.ts — semântica de diálogo modal acessível (E18/T8):
// Esc fecha · foco preso dentro (Tab/Shift+Tab dão a volta) · foco entra no diálogo ao abrir
// · foco VOLTA ao gatilho ao fechar. Aplicar o ref retornado no elemento do diálogo
// (que deve ter role="dialog" aria-modal="true" e tabindex={-1} como âncora de foco).
//
// `phase` re-executa o foco inicial quando o CONTEÚDO do diálogo troca sem desmontar
// (ex.: EventDialog vira a barra "apagado — desfazer"): passar um valor que muda por fase.

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { pushBackLayer } from "./backLayers";

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

// Diálogos empilhados (ex.: feedback aberto de dentro do Assistente): só o de cima responde a
// Tab/Esc. Sem isso o de baixo puxava o foco de volta para si e o Esc fechava os dois.
const stack: { current: HTMLElement | null }[] = [];
const top = () => [...stack].reverse().find((layer) => layer.current?.isConnected);

export function useModalA11y<T extends HTMLElement>(onClose: () => void, phase?: unknown, open = true) {
  const ref = useRef<T>(null);
  // onClose costuma ser inline: guardado em ref para a camada não sair e voltar ao topo da pilha
  // a cada render de quem está embaixo.
  const close = useRef(onClose);
  close.current = onClose;

  // gatilho capturado NO RENDER (antes do commit) — senão o autoFocus de um campo do diálogo
  // rouba o foco antes do efeito rodar e o "voltar ao gatilho" mira o campo já desmontado.
  const captured = useRef(false);
  const trigger = useRef<HTMLElement | null>(null);
  if (open && !captured.current) {
    captured.current = true;
    trigger.current = document.activeElement as HTMLElement | null;
  }

  const focusables = useCallback((): HTMLElement[] => {
    const node = ref.current;
    if (!node) return [];
    return Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (el) => el.offsetWidth > 0 || el.offsetHeight > 0 || el === document.activeElement,
    );
  }, []);

  // devolve o foco ao gatilho ao fechar (desmontar ou alternar uma camada que permanece montada)
  useEffect(() => {
    if (!open) {
      captured.current = false;
      return;
    }
    return () => {
      const el = trigger.current;
      if (el && document.contains(el) && typeof el.focus === "function") el.focus();
      // StrictMode também executa cleanup ao montar: só `open=false` libera a captura.
      // Zerá-la aqui troca o gatilho por um controle interno no próximo render do diálogo.
    };
  }, [open]);

  // foco entra no diálogo — re-roda quando a fase muda (autofocus interno já contido é respeitado)
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (!node.contains(document.activeElement)) {
      const list = focusables();
      (list[0] ?? node).focus();
    }
  }, [open, phase, focusables]);

  // Esc fecha + foco preso; lê ref.current AO VIVO para sobreviver à troca de fase
  useEffect(() => {
    if (!open) return;
    const layer = ref;
    stack.push(layer);
    const onKey = (e: KeyboardEvent) => {
      const node = ref.current;
      if (!node || top() !== layer) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        close.current();
        return;
      }
      if (e.key !== "Tab") return;
      const list = focusables();
      if (list.length === 0) {
        e.preventDefault();
        node.focus();
        return;
      }
      const first = list[0]!;
      const last = list[list.length - 1]!;
      const active = document.activeElement as HTMLElement;
      if (e.shiftKey && (active === first || !node.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !node.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    const releaseBack = pushBackLayer(() => close.current());
    return () => {
      releaseBack();
      document.removeEventListener("keydown", onKey, true);
      stack.splice(stack.indexOf(layer), 1);
    };
  }, [open, focusables]);

  return ref;
}

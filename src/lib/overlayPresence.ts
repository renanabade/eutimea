// src/lib/overlayPresence.ts — quais janelas por cima da tela estão abertas agora (comemoração da
// sequência, aviso da reforma, tour). Um aviso que pode esperar (as novidades) consulta isto para
// não abrir por cima de outro e fica para o próximo carregamento limpo.
import { useEffect, useSyncExternalStore } from "react";

const open = new Set<symbol>();
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

/** Marca uma janela como aberta; devolve a função que a desmarca. */
export function markOverlayOpen(): () => void {
  const token = Symbol("overlay");
  open.add(token);
  emit();
  return () => {
    if (open.delete(token)) emit();
  };
}

export function anyOverlayOpen(): boolean {
  return open.size > 0;
}

export function useAnyOverlayOpen(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    anyOverlayOpen,
    () => false,
  );
}

/** Mantém a janela marcada como aberta enquanto `active` for verdadeiro. */
export function useOverlayPresence(active: boolean) {
  useEffect(() => (active ? markOverlayOpen() : undefined), [active]);
}

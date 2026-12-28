// src/lib/saveOnExit.ts: "text is never lost" also when the page goes away without warning.
//
// The app's autosave waits 700ms after the last keystroke before saving. Leaving via normal navigation is safe (the
// component cleanup saves whatever is pending), but RELOADING or CLOSING THE TAB within that window went through
// nothing: React does not unmount, the `fetch` dies with the document, and the last typed bit vanished. Measured on
// 2026-08-19.
//
// `beforeunload` only protects an explicit exit with an edit not yet confirmed; on iOS it simply does not fire in
// most cases (closing the tab, switching apps, the system reclaiming memory), which is exactly where text gets lost
// most on a phone. `pagehide` covers these cases AND the bfcache. `visibilitychange` covers the most common case of
// all, switching tabs or sending the app to the background, and has a decisive advantage: it fires BEFORE closing,
// with the page still alive, so a NORMAL request still has time to complete. That is why the two modes are distinct
// here: the caller saves the proper way on `background` and only uses the farewell resource (limited to ~64KB) on
// `unload`.

import { useEffect, useRef } from "react";

export type ModoDeSaida =
  /**
   * The page left view but is still alive (switched tabs, app went to the background). It can still save the normal
   * way, with a response and error handling.
   */
  | "background"
  /**
   * The page is going away now (F5, tab closing, navigating out). Only a request with `keepalive` survives: see
   * `patchOnExit` in api.ts.
   */
  | "unload";

/**
 * Registers the exit listeners and returns how to remove them. Outside React on purpose: choosing WHICH events to
 * listen to is the part that matters and the one that many apps got wrong; separated like this, it tests itself,
 * without a renderer.
 */
export function registrarSaidaDaPagina(
  salvar: (modo: ModoDeSaida) => void,
  temEdicaoNaoSalva?: () => boolean,
): () => void {
  const aoEsconder = () => {
    // The same event fires on the RETURN (the tab reappearing). Saving there would be a pointless write.
    if (document.visibilityState === "hidden") salvar("background");
  };
  const aoSair = () => salvar("unload");
  const antesDeSair = (event: BeforeUnloadEvent) => {
    if (!temEdicaoNaoSalva?.()) return;
    salvar("unload");
    // Encryption/IDB cannot be awaited while the document is being destroyed.
    // Give the person a chance to stay until the last checkpoint commits.
    event.preventDefault();
    event.returnValue = true;
  };

  document.addEventListener("visibilitychange", aoEsconder);
  window.addEventListener("pagehide", aoSair);
  if (temEdicaoNaoSalva) window.addEventListener("beforeunload", antesDeSair);
  return () => {
    document.removeEventListener("visibilitychange", aoEsconder);
    window.removeEventListener("pagehide", aoSair);
    if (temEdicaoNaoSalva) window.removeEventListener("beforeunload", antesDeSair);
  };
}

/**
 * Calls `salvar` when the page leaves view or dies. The callback is read through a ref: without it the listener
 * would be stuck with the MOUNT callback and would save the text from when the screen opened, and losing what came
 * after is exactly the defect this hook exists to prevent.
 */
export function useSaveOnExit(salvar: (modo: ModoDeSaida) => void, temEdicaoNaoSalva?: () => boolean): void {
  const ref = useRef({ salvar, temEdicaoNaoSalva });
  ref.current = { salvar, temEdicaoNaoSalva };
  const protegerSaida = !!temEdicaoNaoSalva;
  useEffect(
    () =>
      registrarSaidaDaPagina(
        (modo) => ref.current.salvar(modo),
        protegerSaida ? () => ref.current.temEdicaoNaoSalva?.() ?? false : undefined,
      ),
    [protegerSaida],
  );
}

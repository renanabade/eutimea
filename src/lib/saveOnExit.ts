// src/lib/saveOnExit.ts — "nunca se perde texto" também quando a página some sem avisar.
//
// O autosave do app espera 700ms depois da última tecla antes de gravar. Sair pela navegação
// normal é seguro (o cleanup do componente grava o que estiver pendente), mas RECARREGAR ou
// FECHAR A ABA dentro dessa janela não passava por lugar nenhum: o React não desmonta, o `fetch`
// morre com o documento, e o último trecho digitado sumia. Medido em 2026-08-19.
//
// `beforeunload` só protege uma saída explícita com edição ainda não confirmada; no iOS ele
// simplesmente não dispara na maioria dos casos (fechar a aba, trocar de app, o sistema recolher
// memória), que é justamente onde mais se perde texto num
// celular. `pagehide` cobre esses casos E o bfcache. `visibilitychange` cobre o caso mais comum de
// todos — trocar de aba ou mandar o app pro fundo — e tem uma vantagem decisiva: dispara ANTES do
// fechamento, com a página ainda viva, então um envio COMUM ainda tem tempo de completar. Por isso
// os dois modos são distintos aqui: quem chama grava do jeito bom no `background` e só usa o
// recurso de despedida (limitado a ~64KB) no `unload`.

import { useEffect, useRef } from "react";

export type ModoDeSaida =
  /** A página saiu de vista mas continua viva (trocou de aba, app foi pro fundo). Ainda dá pra
   *  gravar do jeito normal, com resposta e tratamento de erro. */
  | "background"
  /** A página está indo embora agora (F5, aba fechando, navegação pra fora). Só sobrevive um
   *  envio com `keepalive` — ver `patchOnExit` em api.ts. */
  | "unload";

/** Registra os ouvintes de saída e devolve como soltá-los. Fora do React de propósito: a escolha de
 *  QUAIS eventos ouvir é a parte que importa e a que já foi errada em muito app — separada assim,
 *  ela se testa sozinha, sem renderizador. */
export function registrarSaidaDaPagina(
  salvar: (modo: ModoDeSaida) => void,
  temEdicaoNaoSalva?: () => boolean,
): () => void {
  const aoEsconder = () => {
    // O mesmo evento dispara na VOLTA (a aba reaparecendo). Gravar ali seria escrita à toa.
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

/** Chama `salvar` quando a página sai de vista ou morre. O callback é lido por ref: sem isso o
 *  ouvinte ficaria preso no callback da MONTAGEM e gravaria o texto de quando a tela abriu —
 *  perder o que veio depois é exatamente o defeito que este gancho existe pra impedir. */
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

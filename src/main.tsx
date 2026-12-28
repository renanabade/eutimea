import { initializeNativeApp, NATIVE_AUTH_EVENT, isNativeApp, failNativeAuth, isInvitePath } from "@/lib/native";
import { acceptNativeSession, ME_KEY, hasSessionHint, prepareRememberedUser } from "@/lib/auth";
// src/main.tsx — bootstrap do SPA: tokens → i18n → Query → Router.

import { StrictMode, useLayoutEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import "@/theme/fonts.css";
import "@/theme/tokens.css";
import "@/theme/layout.css";
import "@/theme/materials.css";
import "@/theme/typography.css";
// régua de botões: controle comum de Ajustes, Assistente e diálogo do Google (ver buttons.css)
import "@/theme/buttons.css";
import i18n, { i18nReady } from "@/i18n";
import { AuthGate } from "@/app/AuthGate";
import { ErrorBoundary } from "@/app/ErrorBoundary";
import { installPreloadErrorRecovery } from "@/lib/lazyWithRetry";
import { watchSystemColorScheme } from "@/theme/applyTheme";
import { useUIStore } from "@/lib/store";
import { ASSISTANT_MUTATION_CONFIRMED_EVENT } from "@/lib/assistant";
import { registerOfflineAssets } from "@/lib/offlineAssets";
import { persistQueryCache, restoreQueryCache } from "@/lib/queryPersistence";
import { measureBoot, measureHydrate } from "@/lib/bootTiming";
import type { User } from "@shared/types";

// Shared V2 contracts only. Feature composition is loaded by the feature that owns it.
import "@/theme/app-surfaces-v2.css";
import "@/theme/community-themes.css";
// Depois do v2 de propósito: a camada de CARÁTER de tema só redeclara superfície e voz
// por [data-theme] (0,2,0), então já venceria a cascata em qualquer ordem — mas ficar
// depois deixa o arquivo legível como "o último a falar sobre o tema".
import "@/theme/themeCharacter.css";
// Exceção deliberada à regra acima (Fase 6): assistant-v2.css é uma camada de OVERRIDE fina que só
// redeclara o que muda (cor/espaçamento/material) — depende de assistant.css já ter definido a
// base (posição, layout, keyframes). AssistantOverlay/AssistantPanel também importam assistant.css
// por conta própria, mas aquele import vive no chunk assíncrono do router (atrás do
// OnboardingGate) — em produção o <link> dele injeta DEPOIS deste bundle eager, invertendo a
// ordem pretendida e fazendo o CSS antigo vencer a cascata pra toda classe repetida (.ast-window,
// .assistant-chat, etc.). Importar aqui, eager, ANTES do v2, garante a ordem certa sempre — os
// imports nos componentes viram no-op inofensivo (mesmo módulo, o ES dedupa).
import "@/features/assistant/assistant.css";
import "@/features/assistant/assistant-v2.css";

watchSystemColorScheme(
  () => useUIStore.getState().theme,
  () => useUIStore.getState().colorMode,
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // Queries that read a local replica must run offline. The default ("online") pauses them
      // before the queryFn, so the Caderno and the Agenda showed nothing without network.
      networkMode: "offlineFirst",
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    },
  },
});

window.addEventListener(ASSISTANT_MUTATION_CONFIRMED_EVENT, () => {
  void queryClient.invalidateQueries();
});

const rootEl = document.getElementById("root");
if (!isNativeApp()) {
  // Cache the complete app after the first page has loaded, so background feature
  // downloads do not compete with the landing image and selected language.
  const prepareOffline = () =>
    window.setTimeout(() => {
      void registerOfflineAssets();
    }, 1000);
  if (document.readyState === "complete") prepareOffline();
  else window.addEventListener("load", prepareOffline, { once: true });
}
if (!rootEl) throw new Error("#root não encontrado");

function RevealWhenStyled({ children }: { children: ReactNode }) {
  useLayoutEffect(() => {
    document.documentElement.setAttribute("data-app-ready", "1");
  }, []);
  return children;
}

// Keep the static shell until the selected locale (or English fallback) is ready;
// React's first render must never expose translation keys.
window.addEventListener(NATIVE_AUTH_EVENT, () => {
  void acceptNativeSession()
    .then((user) => {
      queryClient.clear();
      queryClient.setQueryData(ME_KEY, user);
      const path = window.location.pathname;
      window.location.replace(isInvitePath(path) ? path : "/");
    })
    .catch(failNativeAuth);
});
// Pedaço de código que não baixou (deploy novo, rede): recarrega uma vez, nunca em ciclo.
installPreloadErrorRecovery();
// Quem já entrou neste aparelho abre o app pela réplica local, sem esperar o /me nem o chunk.
// Só um aquecimento: se falhar, o lazyWithRetry do AuthGate cuida de tentar de novo.
if (hasSessionHint()) void import("@/app/OnboardingGate").catch(() => undefined);
// A conta lembrada também traz as últimas respostas do servidor, cifradas no aparelho.
const hadSession = hasSessionHint();
const restoreCache = prepareRememberedUser().then((user) =>
  Promise.race([
    measureHydrate(restoreQueryCache(queryClient, user)),
    new Promise((resolve) => window.setTimeout(resolve, 400)),
  ]),
);
persistQueryCache(queryClient, () => queryClient.getQueryData<User | null>(ME_KEY));
void Promise.all([i18nReady, initializeNativeApp(), restoreCache])
  .then(() => measureBoot(hadSession))
  .then(() =>
    createRoot(rootEl).render(
      <StrictMode>
        <RevealWhenStyled>
          <ErrorBoundary>
            <QueryClientProvider client={queryClient}>
              <AuthGate />
            </QueryClientProvider>
          </ErrorBoundary>
        </RevealWhenStyled>
      </StrictMode>,
    ),
  )
  .catch(() => {
    rootEl.textContent = i18n.t("native.error");
    const retry = document.createElement("button");
    retry.textContent = i18n.t("common.retry");
    retry.onclick = () => window.location.reload();
    rootEl.appendChild(retry);
    document.documentElement.setAttribute("data-app-ready", "1");
  });

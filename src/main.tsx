import { initializeNativeApp, NATIVE_AUTH_EVENT, isNativeApp, failNativeAuth, isInvitePath } from "@/lib/native";
import { acceptNativeSession, ME_KEY, hasSessionHint, prepareRememberedUser } from "@/lib/auth";
// src/main.tsx: SPA bootstrap: tokens → i18n → Query → Router.

import { StrictMode, useLayoutEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import "@/theme/fonts.css";
import "@/theme/tokens.css";
import "@/theme/layout.css";
import "@/theme/materials.css";
import "@/theme/typography.css";
// button rule: common control of Settings, Assistant and the Google dialog (see buttons.css)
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
// After v2 on purpose: the theme CHARACTER layer only redeclares surface and voice by [data-theme] (0,2,0), so it
// would already win the cascade in any order, but staying after leaves the file readable as "the last to speak
// about the theme".
import "@/theme/themeCharacter.css";
// Deliberate exception to the rule above (Phase 6): assistant-v2.css is a thin OVERRIDE layer that only redeclares
// what changes (color/spacing/material); it depends on assistant.css having defined the base (position, layout,
// keyframes). AssistantOverlay/AssistantPanel also import assistant.css on their own, but that import lives in the
// router's async chunk (behind OnboardingGate): in production its <link> is injected AFTER this eager bundle,
// inverting the intended order and making the old CSS win the cascade for every repeated class (.ast-window,
// .assistant-chat, etc.). Importing here, eagerly, BEFORE v2, guarantees the right order always; the imports in the
// components become a harmless no-op (same module, ES dedupes).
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
// A code chunk that failed to download (new deploy, network): reload once, never in a loop.
installPreloadErrorRecovery();
// Whoever already signed in on this device opens the app from the local replica, without waiting for /me or the
// chunk. Just a warm-up: if it fails, AuthGate's lazyWithRetry takes care of retrying.
if (hasSessionHint()) void import("@/app/OnboardingGate").catch(() => undefined);
// The remembered account also brings the last server responses, encrypted on the device.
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

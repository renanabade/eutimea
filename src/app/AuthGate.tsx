import { isNativeApp, NATIVE_AUTH_CANCEL_URL } from "@/lib/native";
import { NativeLoginPage, NativeConnectPage } from "@/features/auth/NativeAuth";
// src/app/AuthGate.tsx — decide entre tela de login e o app. As telas PÚBLICAS (landing,
// legais, reset, verificar, convite) são pintadas SEM esperar o /me: elas não podem ficar atrás de
// um escudo em branco enquanto a chamada autenticada resolve (auditoria #T14 — a landing é pública,
// tem que aparecer no 1º paint pro visitante e pro crawler). Um "indício de sessão" (localStorage,
// não-sensível) evita a única regressão: o usuário LOGADO que volta em "/" não deve piscar a landing.

import { Suspense, useEffect } from "react";
import { lazyWithRetry } from "@/lib/lazyWithRetry";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth, hasSessionHint, ME_KEY, setSessionHint, restoreLocalAuth } from "@/lib/auth";
import { isLocalSession, useLocalSession, setLocalSession } from "@/lib/sessionMode";
import { sessionEpoch, advanceSessionEpoch } from "@/lib/sessionEpoch";
import { UNAUTHORIZED_EVENT } from "@/lib/api";
import { useSyncDeviceContext, useSyncPreferences } from "@/lib/syncPrefs";
const LoginPage = lazyWithRetry(() => import("@/features/auth/LoginPage").then((m) => ({ default: m.LoginPage })));
const ResetPasswordPage = lazyWithRetry(() =>
  import("@/features/auth/ResetPasswordPage").then((m) => ({ default: m.ResetPasswordPage })),
);
const VerifyEmailPage = lazyWithRetry(() =>
  import("@/features/auth/VerifyEmailPage").then((m) => ({ default: m.VerifyEmailPage })),
);
const InvitePage = lazyWithRetry(() => import("@/features/invite/InvitePage").then((m) => ({ default: m.InvitePage })));
const FriendInvitePage = lazyWithRetry(() =>
  import("@/features/invite/FriendInvitePage").then((m) => ({ default: m.FriendInvitePage })),
);
import { LandingPage } from "@/features/landing/LandingPage";
import { LANDING_LOCALE_PATHS } from "@/i18n";
import { PrivacyPage, TermsPage } from "@/features/legal/LegalPage";
import { SupportPage } from "@/features/legal/SupportPage";
import { DeleteAccountPage } from "@/features/legal/DeleteAccountPage";
const ChangelogPage = lazyWithRetry(() =>
  import("@/features/changelog/ChangelogPage").then((m) => ({ default: m.ChangelogPage })),
);
const AppPage = lazyWithRetry(() => import("@/features/waitlist/AppPage").then((m) => ({ default: m.AppPage })));
import { NotFoundPage } from "./GlobalStatePage";
import { BootMark } from "@/components/BootMark";
import { isKnownPrivatePath } from "./appPaths";
// OnboardingGate carrega TODO o app autenticado (router + páginas de feature) — o maior peso do
// bundle. Lazy: o visitante ANÔNIMO (landing/login/legais) não baixa isso; carrega só ao logar.
const OnboardingGate = lazyWithRetry(() => import("./OnboardingGate").then((m) => ({ default: m.OnboardingGate })));

const shield = <BootMark />;

export function AuthGate() {
  return (
    <Suspense fallback={shield}>
      <AuthGateContent />
    </Suspense>
  );
}

function AuthGateContent() {
  const qc = useQueryClient();
  const { data: user, isLoading } = useAuth();
  const localSession = useLocalSession();
  // servidor é a verdade das escolhas pessoais quando a sessão hidrata (multi-dispositivo)
  useSyncPreferences(user);
  useSyncDeviceContext(localSession ? null : user);

  // Qualquer endpoint autenticado pode ser o primeiro a descobrir que a sessao expirou.
  // Desmontar a shell aqui impede novas requisicoes quebradas ate a pessoa recarregar.
  useEffect(() => {
    const leaveExpiredSession = async () => {
      if (isLocalSession()) return;
      const epoch = sessionEpoch();
      const previous = qc.getQueryData(ME_KEY);
      const local = await restoreLocalAuth();
      if (epoch !== sessionEpoch() || qc.getQueryData(ME_KEY) !== previous) return;
      if (local) {
        setLocalSession(true);
        qc.setQueryData(ME_KEY, local);
        return;
      }
      setSessionHint(false);
      window.history.replaceState({}, "", "/");
      void qc.cancelQueries();
      qc.setQueryData(ME_KEY, null);
      qc.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
    };
    const lockOtherTab = (event: StorageEvent) => {
      if (event.key !== "eut:local-signed-out" && event.key !== "eut.finance.owner") return;
      advanceSessionEpoch();
      setLocalSession(false);
      void qc.cancelQueries();
      qc.setQueryData(ME_KEY, null);
      qc.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
      window.location.reload();
    };
    window.addEventListener(UNAUTHORIZED_EVENT, leaveExpiredSession);
    window.addEventListener("storage", lockOtherTab);
    return () => {
      window.removeEventListener(UNAUTHORIZED_EVENT, leaveExpiredSession);
      window.removeEventListener("storage", lockOtherTab);
    };
  }, [qc]);

  const path = window.location.pathname;
  if (path === "/login" && (localSession || new URLSearchParams(window.location.search).get("reauth") === "1")) {
    // Dentro do app a reautenticação é a tela nativa: a LoginPage web traria GSI, Turnstile com
    // chave de teste (o app roda em localhost) e "Esqueci" por link.
    if (isNativeApp()) return <NativeLoginPage />;
    return <LoginPage initialMode="login" onBack={() => window.location.assign("/")} />;
  }

  // --- Telas públicas que INDEPENDEM de sessão (idênticas logado ou não) ---------------
  // Renderizam ANTES do escudo de carregamento: não faz sentido esperar o /me pra pintá-las.
  // - /reset-password e /verify-email: o confirm é público e derruba as sessões de qualquer forma.
  // - /privacy e /terms: o rodapé/consentimento levam a elas de qualquer estado.
  // - /invite/:token: a própria InvitePage trata os dois estados (deslogado valida o token via
  //   endpoint público; logado mostra a prévia + aceite) e exibe o próprio carregamento.
  // Rotas em inglês (padrão do app — as internas /settings /calendar /areas /now já eram).
  // window.location de propósito (o router só monta logado; CONTRACTS §11).
  if (path === "/reset-password") return <ResetPasswordPage />;
  if (path === "/verify-email") return <VerifyEmailPage />;
  if (path === "/privacy") return <PrivacyPage />;
  if (path === "/terms") return <TermsPage />;
  // /support abre sem sessão: é a URL de suporte da App Store.
  if (path === "/support") return <SupportPage />;
  // /delete-account: URL pública de exclusão de conta (Data safety do Google Play).
  if (path === "/delete-account") return <DeleteAccountPage />;
  // Novidades: pública como as legais (prova de vida de um app fechado feito por uma pessoa só).
  // /novidades é o alias pt, no mesmo padrão de /agenda e /historico.
  if (path === "/changelog") return <ChangelogPage />; // /novidades é 301 no Worker
  // /app: "cadê o app pra Android e iPhone?" — pública como as legais. Pintar igual logado e
  // deslogado é de propósito: quem já tem conta também quer saber quando o app sai.
  if (path === "/app") return <AppPage />;
  if (path.startsWith("/invite/")) return <InvitePage />;
  // /friend/:token: convite de amizade, mesmo padrão (valida antes de oferecer cadastro).
  if (path.startsWith("/friend/")) return <FriendInvitePage />;

  if (isNativeApp() && !user) return isLoading ? shield : <NativeLoginPage />;
  if (path === "/native-auth") {
    if (isLoading) return shield;
    return user ? (
      <NativeConnectPage />
    ) : (
      <LoginPage initialMode="login" hideApple onBack={() => window.location.assign(NATIVE_AUTH_CANCEL_URL)} />
    );
  }

  // --- Landing: PÚBLICA, mas com redirect logado→app (curto-circuito do #T14) ---
  // Sem sessão (ou já resolvido como deslogado) → pinta a landing NA HORA, sem esperar o /me.
  // Se ainda carrega E há indício de sessão, mostra o escudo (evita piscar a landing pro
  // usuário logado que volta — ele será mandado pro app abaixo quando o /me resolver).
  if (path === "/" || Object.hasOwn(LANDING_LOCALE_PATHS, path)) {
    if (!user) {
      if (isLoading && hasSessionHint()) return shield;
      return <LandingPage />;
    }
    // logado em "/" → o app (Hoje), via onboarding gate
    return (
      <Suspense fallback={shield}>
        <OnboardingGate key={user.id} user={user} />
      </Suspense>
    );
  }

  // --- /welcome: removido (N21a) — era o briefing do beta-tester da 1ª semana, papel encerrado.
  // Link antigo (e-mail/bookmark) cai direto na raiz, deslogado ou não — nunca um 404 morto.
  if (path === "/welcome") {
    window.location.replace("/");
    return shield;
  }

  // --- Demais caminhos: precisam saber quem é o usuário ---------------------------------
  if (isLoading) return shield;

  if (!user) {
    if (!isKnownPrivatePath(path)) return <NotFoundPage />;
    // Deslogado → gate de login/registro. As CTAs da landing levam a /login e /signup.
    return (
      <LoginPage initialMode={path === "/signup" ? "register" : "login"} onBack={() => window.location.assign("/")} />
    );
  }
  // Logado nos caminhos de auth do gate: o router não os conhece — volta pra raiz.
  if (path === "/login" || path === "/signup") {
    const next = "/";
    if (window.location.pathname !== next) window.history.replaceState({}, "", next);
    return (
      <Suspense fallback={shield}>
        <OnboardingGate key={user.id} user={user} />
      </Suspense>
    );
  }
  return <OnboardingGate key={user.id} user={user} />;
}

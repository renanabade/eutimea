import { isNativeApp, NATIVE_AUTH_CANCEL_URL } from "@/lib/native";
import { NativeLoginPage, NativeConnectPage } from "@/features/auth/NativeAuth";
// src/app/AuthGate.tsx: decides between the login screen and the app. PUBLIC screens (landing, legal, reset,
// verify, invite) are painted WITHOUT waiting for /me: they cannot sit behind a blank shield while the
// authenticated call resolves (the landing is public and must appear on first paint for visitors and crawlers). A
// "session hint" (localStorage, not sensitive) avoids the only regression: a SIGNED-IN user returning to "/" must
// not flash the landing.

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
// OnboardingGate loads the WHOLE authenticated app (router + feature pages), the heaviest part of the bundle. Lazy:
// the ANONYMOUS visitor (landing/login/legal) does not download it; it loads only on sign-in.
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
  // the server is the source of truth for personal choices when the session hydrates (multi-device)
  useSyncPreferences(user);
  useSyncDeviceContext(localSession ? null : user);

  // Any authenticated endpoint may be the first to find out that the session expired. Unmounting the shell here
  // prevents further broken requests until the person reloads.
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
    // Inside the app, re-authentication is the native screen: the web LoginPage would bring GSI, Turnstile with a
    // test key (the app runs on localhost) and "Forgot" by link.
    if (isNativeApp()) return <NativeLoginPage />;
    return <LoginPage initialMode="login" onBack={() => window.location.assign("/")} />;
  }

  // --- Public screens that do NOT DEPEND on a session (identical signed in or not) ---
  // They render BEFORE the loading shield: there is no point waiting for /me to paint them.
  // - /reset-password and /verify-email: the confirm call is public and drops the sessions anyway.
  // - /privacy and /terms: the footer and consent lead to them from any state.
  // - /invite/:token: InvitePage itself handles both states (signed out, it validates the token via a public
  //   endpoint; signed in, it shows the preview + accept) and displays its own loading state.
  // Routes in English (the app standard; the internal /settings /calendar /areas /now already were).
  // window.location on purpose (the router only mounts when signed in; CONTRACTS §11).
  if (path === "/reset-password") return <ResetPasswordPage />;
  if (path === "/verify-email") return <VerifyEmailPage />;
  if (path === "/privacy") return <PrivacyPage />;
  if (path === "/terms") return <TermsPage />;
  // /support opens without a session: it is the App Store support URL.
  if (path === "/support") return <SupportPage />;
  // /delete-account: public account deletion URL (Google Play Data safety).
  if (path === "/delete-account") return <DeleteAccountPage />;
  // What's new: public like the legal pages (proof of life for a closed app made by a single person). /novidades is
  // the pt alias, following the same pattern as /agenda and /historico.
  if (path === "/changelog") return <ChangelogPage />; // /novidades is a 301 in the Worker
  // /app: "where is the Android and iPhone app?", public like the legal pages. Painting it the same signed in or
  // out is on purpose: people who already have an account also want to know when the app ships.
  if (path === "/app") return <AppPage />;
  if (path.startsWith("/invite/")) return <InvitePage />;
  // /friend/:token: friendship invite, same pattern (validates before offering sign-up).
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

  // --- Landing: PUBLIC, but with a signed-in→app redirect ---
  // Without a session (or already resolved as signed out), paint the landing IMMEDIATELY, without waiting for /me.
  // If still loading AND there is a session hint, show the shield (avoids flashing the landing to a returning
  // signed-in user, who will be sent to the app below when /me resolves).
  if (path === "/" || Object.hasOwn(LANDING_LOCALE_PATHS, path)) {
    if (!user) {
      if (isLoading && hasSessionHint()) return shield;
      return <LandingPage />;
    }
    // signed in at "/" → the app (Today), via the onboarding gate
    return (
      <Suspense fallback={shield}>
        <OnboardingGate key={user.id} user={user} />
      </Suspense>
    );
  }

  // --- /welcome: removed. It was the first-week beta tester briefing, a role that has ended. An old link
  // (email/bookmark) falls straight to the root, signed out or not: never a dead 404.
  if (path === "/welcome") {
    window.location.replace("/");
    return shield;
  }

  // --- Other paths: need to know who the user is ---
  if (isLoading) return shield;

  if (!user) {
    if (!isKnownPrivatePath(path)) return <NotFoundPage />;
    // Signed out → login/sign-up gate. The landing CTAs lead to /login and /signup.
    return (
      <LoginPage initialMode={path === "/signup" ? "register" : "login"} onBack={() => window.location.assign("/")} />
    );
  }
  // Signed in on the gate's auth paths: the router does not know them, so go back to the root.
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

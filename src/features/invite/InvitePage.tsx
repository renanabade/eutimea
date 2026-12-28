// src/features/invite/InvitePage.tsx: public route /invite/:token (the growth loop). Rendered by the AuthGate
// OUTSIDE the router (same pattern as /reset-password and /welcome): the router only exists when logged in. So
// navigation here is window.location, never TanStack Router.
//
// LOGGED OUT → calm invitation + create account / sign in (the URL /invite/:token does NOT change in the path, the
// token is never lost). On authenticating, useAuth flips and falls into the logged-in branch.
// LOGGED IN → preview (source name + who invited) and "Entrar na lista" (idempotent accept) → source.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { User } from "@shared/types";
import { useAuth } from "@/lib/auth";
import { useInvitePreview, usePublicInvitePreview, useAcceptInvite } from "@/lib/share";
import { LoginPage } from "@/features/auth/LoginPage";
import { NativeLoginPage } from "@/features/auth/NativeAuth";
import { isNativeApp } from "@/lib/native";
import { markOnboarded } from "@/app/onboarding-flag";
import { BrandMark } from "@/components/BrandMark";
import "@/features/auth/login.css";
import "./invite.css";

/** Token from the URL /invite/<token> (read from window.location: we are outside the router). */
function tokenFromPath(): string {
  const m = window.location.pathname.match(/^\/invite\/([^/]+)/);
  return m ? decodeURIComponent(m[1]!) : "";
}

const shield = <div style={{ minHeight: "100%", background: "var(--bg)" }} />;

export function InvitePage() {
  const { data: user, isLoading } = useAuth();
  const token = tokenFromPath();

  if (isLoading) return shield;
  if (!token) return <InviteBroken />;
  return user ? <InviteAccept token={token} user={user} /> : <InviteSignedOut token={token} />;
}

// -------- LOGGED OUT: validates the token BEFORE offering sign-up (#24) --------
// Without validating, /invite/<anything> became a signup funnel for a forged/dead link. Now the public preview
// (usePublicInvitePreview, no session) validates first: invalid → broken invitation screen (no sign-up); valid →
// shows the NAME of the list and who invites, and ONLY then offers create account / sign in (token held in the URL,
// gone in the logged-in branch on authenticating).
function InviteSignedOut({ token }: { token: string }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<null | "login" | "register">(null);
  const preview = usePublicInvitePreview(token);

  // on choosing create account/login, we show the gate (LoginPage) WITHOUT changing the URL: the token stays at
  // /invite/:token; on authenticating, the AuthGate re-renders here in the logged-in branch. In the app, sign-in is
  // the native one (#87); the URL stays at /invite/:token and the invitation comes back afterwards.
  if (mode)
    return isNativeApp() ? (
      <NativeLoginPage initialView={mode} />
    ) : (
      <LoginPage initialMode={mode} onBack={() => setMode(null)} />
    );

  if (preview.isLoading) {
    return (
      <main className="eut-login-gate">
        <div className="eut-atmo" aria-hidden="true" style={{ backgroundImage: "var(--atmosphere)" }} />
        <div className="eut-login-card eut-invite-card">
          <div className="eut-login-wordmark">eutimea</div>
          <p className="eut-login-note">{t("common.loading")}</p>
        </div>
      </main>
    );
  }

  // forged / expired / revoked token → does NOT offer sign-up
  if (preview.isError || !preview.data) return <InviteBroken />;

  const inviter = preview.data.owner_name || t("share.someone");
  const isCopy = preview.data.mode === "copy";

  return (
    <main className="eut-login-gate">
      <div className="eut-atmo" aria-hidden="true" style={{ backgroundImage: "var(--atmosphere)" }} />
      <div className="eut-login-card eut-invite-card">
        <div className="eut-login-wordmark">eutimea</div>
        <div className="eut-login-ornament">
          <BrandMark />
        </div>
        <h1 className="eut-invite-title">{t(isCopy ? "invite.copyTitle" : "invite.joinTitle")}</h1>
        {/* list name = user DATA → verbatim (CONTRACTS §8) */}
        <div className="eut-invite-source">{preview.data.title}</div>
        <p className="eut-login-note">
          {t("invite.fromLabel")} <span>{inviter}</span>
        </p>
        <p className="eut-login-note">{t(isCopy ? "invite.copySignedOutLede" : "invite.signedOutLede")}</p>
        <button type="button" className="eut-login-submit" onClick={() => setMode("register")}>
          {t(isCopy ? "invite.createAndCopy" : "invite.createAndJoin")}
        </button>
        <div className="eut-login-links">
          <button type="button" className="eut-login-toggle" onClick={() => setMode("login")}>
            {t("invite.haveAccount")}
          </button>
        </div>
      </div>
    </main>
  );
}

// -------- LOGGED IN: preview + accept --------
function InviteAccept({ token, user }: { token: string; user: User }) {
  const { t } = useTranslation();
  const preview = useInvitePreview(token);
  const accept = useAcceptInvite();

  // source → /source/:id; Notebook node → /writing (the backend sends `target`).
  const goToTarget = (r: { source_id?: string; target?: string }) =>
    window.location.assign(r.target ?? `/source/${r.source_id}`);

  // Accepting an invitation (source OR Notebook page) is a deliberate choice equivalent to finishing onboarding:
  // someone with only shared access would never have "sources" of their own (the Notebook does not even write a row
  // in `sources`) and would fall back to the onboarding screen later, e.g. if removed from the source/page.
  // markOnboarded writes the SAME flag as the gate (FC2).
  const finish = (r: { source_id?: string; target?: string }) => {
    markOnboarded(user.id);
    goToTarget(r);
  };

  const join = () => accept.mutate(token, { onSuccess: (r) => finish(r) });

  if (preview.isLoading) {
    return (
      <main className="eut-login-gate">
        <div className="eut-atmo" aria-hidden="true" style={{ backgroundImage: "var(--atmosphere)" }} />
        <div className="eut-login-card eut-invite-card">
          <div className="eut-login-wordmark">eutimea</div>
          <p className="eut-login-note">{t("common.loading")}</p>
        </div>
      </main>
    );
  }

  // invalid / expired / revoked invitation (backend: 404 invite_invalid)
  if (preview.isError || !preview.data) return <InviteBroken />;

  const inv = preview.data;
  const inviter = inv.owner_name || t("share.someone");
  const isCopy = inv.mode === "copy";

  return (
    <main className="eut-login-gate">
      <div className="eut-atmo" aria-hidden="true" style={{ backgroundImage: "var(--atmosphere)" }} />
      <div className="eut-login-card eut-invite-card">
        <div className="eut-login-wordmark">eutimea</div>
        <div className="eut-login-ornament">
          <BrandMark />
        </div>

        {inv.already ? (
          <>
            <h1 className="eut-invite-title">{t(isCopy ? "invite.copyAlreadyTitle" : "invite.alreadyTitle")}</h1>
            {/* source/node name = user DATA → verbatim (CONTRACTS §8) */}
            <div className="eut-invite-source">{inv.title}</div>
            <button type="button" className="eut-login-submit" onClick={() => finish(inv)}>
              {t(isCopy ? "invite.openCopy" : "invite.openList")}
            </button>
          </>
        ) : (
          <>
            <h1 className="eut-invite-title">{t(isCopy ? "invite.copyTitle" : "invite.joinTitle")}</h1>
            {/* source name = user DATA → verbatim (CONTRACTS §8) */}
            <div className="eut-invite-source">{inv.title}</div>
            <p className="eut-login-note">
              {t("invite.fromLabel")} <span>{inviter}</span>
            </p>
            {accept.isError && (
              <p className="eut-login-error">{t(isCopy ? "invite.copyAcceptError" : "invite.acceptError")}</p>
            )}
            <button type="button" className="eut-login-submit" disabled={accept.isPending} onClick={join}>
              {accept.isPending ? t("common.loading") : t(isCopy ? "invite.copyAccept" : "invite.join")}
            </button>
          </>
        )}
      </div>
    </main>
  );
}

// -------- invitation that is no longer valid --------
function InviteBroken() {
  const { t } = useTranslation();
  return (
    <main className="eut-login-gate">
      <div className="eut-atmo" aria-hidden="true" style={{ backgroundImage: "var(--atmosphere)" }} />
      <div className="eut-login-card eut-invite-card">
        <div className="eut-login-wordmark">eutimea</div>
        <div className="eut-login-ornament">
          <BrandMark />
        </div>
        <h1 className="eut-invite-title">{t("invite.invalid")}</h1>
        <a className="eut-login-submit" href="/">
          {t("invite.goApp")}
        </a>
      </div>
    </main>
  );
}

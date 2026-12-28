// src/features/invite/FriendInvitePage.tsx: public route /friend/:token (friends, ARCHITECTURE §13). Same pattern
// as InvitePage: stays outside the router (navigation via window.location). Logged out, validates the token before
// offering sign-up; logged in, shows who invited and accepts.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth";
import { useAcceptFriend, useFriendPreview } from "@/lib/friends";
import { LoginPage } from "@/features/auth/LoginPage";
import { NativeLoginPage } from "@/features/auth/NativeAuth";
import { isNativeApp } from "@/lib/native";
import { ApiError } from "@/lib/api";
import { BrandMark } from "@/components/BrandMark";
import { UserAvatar } from "@/components/UserAvatar";
import "@/features/auth/login.css";
import "./invite.css";

function tokenFromPath(): string {
  const m = window.location.pathname.match(/^\/friend\/([^/]+)/);
  return m ? decodeURIComponent(m[1]!) : "";
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <main className="eut-login-gate">
      <div className="eut-atmo" aria-hidden="true" style={{ backgroundImage: "var(--atmosphere)" }} />
      <div className="eut-login-card eut-invite-card">
        <div className="eut-login-wordmark">eutimea</div>
        <div className="eut-login-ornament">
          <BrandMark />
        </div>
        {children}
      </div>
    </main>
  );
}

export function FriendInvitePage() {
  const { t } = useTranslation();
  const { data: user, isLoading } = useAuth();
  const token = tokenFromPath();
  const preview = useFriendPreview(token);
  const accept = useAcceptFriend();
  const [mode, setMode] = useState<null | "login" | "register">(null);

  if (isLoading || preview.isLoading)
    return (
      <Card>
        <p className="eut-login-note">{t("common.loading")}</p>
      </Card>
    );
  if (!token || preview.isError || !preview.data) {
    return (
      <Card>
        <h1 className="eut-invite-title">{t("friends.invalidTitle")}</h1>
        <p className="eut-login-note">{t("friends.invalidLede")}</p>
        <button type="button" className="eut-login-submit" onClick={() => window.location.assign("/")}>
          {t("friends.goToday")}
        </button>
      </Card>
    );
  }
  // display name = person's data → verbatim
  const inviter = preview.data.name || t("friends.unnamed");
  const inviterAvatar = preview.data.avatar;

  if (!user) {
    if (mode)
      return isNativeApp() ? (
        <NativeLoginPage initialView={mode} />
      ) : (
        <LoginPage initialMode={mode} onBack={() => setMode(null)} />
      );
    return (
      <Card>
        <UserAvatar avatar={inviterAvatar} name={inviter} size="lg" className="eut-invite-avatar" />
        <h1 className="eut-invite-title">{t("friends.inviteTitle", { name: inviter })}</h1>
        <p className="eut-login-note">{t("friends.inviteLede")}</p>
        <p className="eut-login-note">{t("friends.privacy")}</p>
        <button type="button" className="eut-login-submit" onClick={() => setMode("register")}>
          {t("friends.createAndAccept")}
        </button>
        <div className="eut-login-links">
          <button type="button" className="eut-login-toggle" onClick={() => setMode("login")}>
            {t("invite.haveAccount")}
          </button>
        </div>
      </Card>
    );
  }

  const own = accept.error instanceof ApiError && accept.error.message === "own_invite";
  const limit = accept.error instanceof ApiError && accept.error.message === "friends_limit";
  return (
    <Card>
      <UserAvatar avatar={inviterAvatar} name={inviter} size="lg" className="eut-invite-avatar" />
      <h1 className="eut-invite-title">{t("friends.inviteTitle", { name: inviter })}</h1>
      <p className="eut-login-note">{t("friends.inviteLede")}</p>
      {accept.isError && (
        <p className="eut-login-error">
          {t(own ? "friends.ownInvite" : limit ? "friends.limitError" : "friends.acceptError")}
        </p>
      )}
      <button
        type="button"
        className="eut-login-submit"
        disabled={accept.isPending}
        onClick={() => accept.mutate(token, { onSuccess: () => window.location.assign("/") })}
      >
        {accept.isPending ? t("common.loading") : t("friends.accept")}
      </button>
    </Card>
  );
}

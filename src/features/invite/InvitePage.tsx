// src/features/invite/InvitePage.tsx — rota pública /invite/:token (o growth loop).
// Renderizada pelo AuthGate FORA do router (mesmo padrão de /reset-password e /welcome): o router só
// existe logado. Por isso navegação aqui é window.location, nunca TanStack Router.
//
// DESLOGADO → convite calmo + criar conta / entrar (a URL /invite/:token NÃO muda no caminho, o
//   token nunca se perde). Ao autenticar, useAuth vira e cai no ramo logado.
// LOGADO → prévia (nome da fonte + quem convidou) e "Entrar na lista" (aceite idempotente) → fonte.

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

/** Token da URL /invite/<token> (lido de window.location — estamos fora do router). */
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

// -------- DESLOGADO: valida o token ANTES de oferecer cadastro (achado #24) --------
// Sem validar, /invite/<qualquer-coisa> virava funil de signup pra link forjado/morto. Agora
// a prévia pública (usePublicInvitePreview, sem sessão) valida primeiro: inválido → tela de
// convite quebrado (sem cadastro); válido → mostra o NOME da lista e de quem convida, e SÓ aí
// oferece criar conta / entrar (token preso na URL, some no ramo logado ao autenticar).
function InviteSignedOut({ token }: { token: string }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<null | "login" | "register">(null);
  const preview = usePublicInvitePreview(token);

  // ao escolher criar-conta/login, mostramos o gate (LoginPage) SEM trocar a URL — o token
  // segue em /invite/:token; ao autenticar, o AuthGate re-renderiza aqui no ramo logado.
  // No app, a entrada é a nativa (#87); a URL continua em /invite/:token e o convite volta depois.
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

  // token forjado / expirado / revogado → NÃO oferece cadastro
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
        {/* nome da lista = DADO do usuário → verbatim (CONTRACTS §8) */}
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

// -------- LOGADO: prévia + aceite --------
function InviteAccept({ token, user }: { token: string; user: User }) {
  const { t } = useTranslation();
  const preview = useInvitePreview(token);
  const accept = useAcceptInvite();

  // fonte → /source/:id; nó do Caderno → /writing (o backend manda `target`).
  const goToTarget = (r: { source_id?: string; target?: string }) =>
    window.location.assign(r.target ?? `/source/${r.source_id}`);

  // Aceitar um convite (fonte OU página do Caderno) é uma escolha deliberada equivalente a
  // terminar o onboarding: quem só tem acesso compartilhado nunca teria "fontes" próprias (o
  // Caderno nem grava linha em `sources`) e cairia de volta na tela de onboarding depois — ex.
  // se for removido da fonte/página. markOnboarded grava a MESMA flag do gate (FC2).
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

  // convite inválido / expirado / revogado (backend: 404 invite_invalid)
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
            {/* nome da fonte/nó = DADO do usuário → verbatim (CONTRACTS §8) */}
            <div className="eut-invite-source">{inv.title}</div>
            <button type="button" className="eut-login-submit" onClick={() => finish(inv)}>
              {t(isCopy ? "invite.openCopy" : "invite.openList")}
            </button>
          </>
        ) : (
          <>
            <h1 className="eut-invite-title">{t(isCopy ? "invite.copyTitle" : "invite.joinTitle")}</h1>
            {/* nome da fonte = DADO do usuário → verbatim (CONTRACTS §8) */}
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

// -------- convite que não vale mais --------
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

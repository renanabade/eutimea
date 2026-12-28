// src/features/auth/VerifyEmailPage.tsx — tela de /verify-email (link do e-mail de confirmação).
// Pública (o link pode ser aberto deslogado): o AuthGate a monta antes do gate de sessão, como
// o /reset-password. Confirma o token na montagem (um disparo) e mostra o resultado calmo.

import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useVerifyConfirm } from "@/lib/auth";
import { isAuthError } from "./authError";
import { BrandMark } from "@/components/BrandMark";
import "./login.css";
import { readLinkToken } from "@/lib/linkToken";

export function VerifyEmailPage() {
  const { t } = useTranslation();
  const confirm = useVerifyConfirm();
  const token = useMemo(() => readLinkToken(), []);
  const fired = useRef(false);

  useEffect(() => {
    if (fired.current) return;
    fired.current = true;
    if (token) confirm.mutate({ token });
  }, [token, confirm]);

  // sem token ou token recusado: o caminho é pedir outro em Ajustes (não dá pra retry aqui).
  const dead = token === "" || isAuthError(confirm.error, "invalid_token");

  return (
    <main className="eut-login-gate">
      <div className="eut-atmo" aria-hidden="true" />

      <div className="eut-login-card">
        <header className="eut-login-heading">
          <div className="eut-login-brand" aria-label="eutimea">
            <BrandMark />
            <span className="eut-login-wordmark">eutimea</span>
          </div>
        </header>

        {confirm.isSuccess ? (
          <>
            <h1 className="eut-login-title">{t("verify.done")}</h1>
            <p className="eut-login-note">{t("verify.doneHint")}</p>
            <a className="eut-login-submit" href="/">
              {t("verify.goApp")}
            </a>
          </>
        ) : dead ? (
          <>
            <h1 className="eut-login-title">{t("verify.invalid")}</h1>
            <a className="eut-login-toggle" href="/">
              {t("verify.goApp")}
            </a>
          </>
        ) : (
          <h1 className="eut-login-title">{t("verify.checking")}</h1>
        )}
      </div>
    </main>
  );
}

// src/features/auth/CodeStep.tsx — the six-digit code step, one component for every code the app
// asks for (signup, unverified login, account unlock). The code arrives by e-mail; the screen
// never sends the person to the browser.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AUTH_CODE_LENGTH, AUTH_CODE_RESEND_MS, AUTH_CODE_TTL_MINUTES, normalizeAuthCode } from "@shared/authCodes";
import { authErrorText } from "./authError";
import styles from "./CodeStep.module.css";

export interface CodeStepProps {
  /** Already translated: what was sent and where. */
  lead: string;
  busy: boolean;
  error: Error | null;
  onSubmit: (code: string) => void;
  /** Asks for another code. The wait before the next request starts again on every call. */
  onResend: () => void;
  /** Shown after a resend (already translated). */
  resendNotice: string;
  onBack: () => void;
  backLabel: string;
}

export function CodeStep({ lead, busy, error, onSubmit, onResend, resendNotice, onBack, backLabel }: CodeStepProps) {
  const { t } = useTranslation();
  const [code, setCode] = useState("");
  const [resendAt, setResendAt] = useState(() => Date.now() + AUTH_CODE_RESEND_MS);
  const [now, setNow] = useState(() => Date.now());
  const [resent, setResent] = useState(false);
  const wait = Math.max(0, Math.ceil((resendAt - now) / 1000));
  useEffect(() => {
    if (wait <= 0) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [wait > 0]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || code.length !== AUTH_CODE_LENGTH) return;
    onSubmit(code);
  };
  const resend = () => {
    if (busy || wait > 0) return;
    setCode("");
    setResent(true);
    const at = Date.now();
    setNow(at);
    setResendAt(at + AUTH_CODE_RESEND_MS);
    onResend();
  };

  return (
    <form className={styles.step} onSubmit={submit} noValidate>
      <p>{lead}</p>
      <label className={styles.field}>
        <span>{t("auth.verifySignupCode")}</span>
        <input
          className={styles.code}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          maxLength={AUTH_CODE_LENGTH}
          value={code}
          onChange={(event) => setCode(normalizeAuthCode(event.target.value))}
          onPaste={(event) => {
            const pasted = normalizeAuthCode(event.clipboardData.getData("text"));
            if (!pasted) return;
            event.preventDefault();
            setCode(pasted);
          }}
          autoFocus
        />
      </label>
      <p className={styles.hint}>{t("auth.codeValidity", { minutes: AUTH_CODE_TTL_MINUTES })}</p>
      {error ? <p role="alert">{authErrorText(t, error)}</p> : null}
      <button type="submit" disabled={busy || code.length !== AUTH_CODE_LENGTH}>
        {busy ? t("common.loading") : t("auth.verifySignupSubmit")}
      </button>
      {resent && wait > 0 ? (
        <p role="status" className={styles.hint}>
          {resendNotice}
        </p>
      ) : null}
      <div className={styles.links}>
        <button type="button" className={styles.link} disabled={busy || wait > 0} onClick={resend}>
          {wait > 0 ? t("auth.resendIn", { seconds: wait }) : t("auth.resendCode")}
        </button>
        <button type="button" className={styles.link} disabled={busy} onClick={onBack}>
          {backLabel}
        </button>
      </div>
    </form>
  );
}

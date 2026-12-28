// src/features/auth/NativeForgot.tsx — "Esqueci a senha" inside the app (#82): e-mail → six-digit
// code → new password → confirmation → signed in on this device. Nothing opens outside the app.
// Accounts that only used Google or Apple get a password the same way.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useResetCodeConfirm, useResetCodeKeys, useResetCodeRequest } from "@/lib/auth";
import { authErrorText } from "./authError";
import { CodeStep } from "./CodeStep";
import { PasswordStrength } from "./PasswordStrength";
import { FieldError, describedBy, useFieldErrors, validateEmailField, validatePasswordField } from "./fieldValidation";
import styles from "./NativeAuth.module.css";

type Step = "email" | "code" | "password" | "confirm";

export function NativeForgot({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation();
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  // Envelope da chave mestra (só contas com cifra de ponta a ponta): abre com o código de recuperação.
  const [wrappedRc, setWrappedRc] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [recovery, setRecovery] = useState("");
  const [recoveryFailed, setRecoveryFailed] = useState(false);
  const [rewrapping, setRewrapping] = useState(false);
  const fieldErrors = useFieldErrors<"email" | "password">();
  const request = useResetCodeRequest();
  const keys = useResetCodeKeys();
  const confirm = useResetCodeConfirm();
  const normalized = email.trim().toLowerCase();

  if (step === "email") {
    const submit = (event: React.FormEvent) => {
      event.preventDefault();
      if (request.isPending || fieldErrors.validate({ email: validateEmailField(email) })) return;
      request.mutate({ email: email.trim() }, { onSuccess: () => setStep("code") });
    };
    return (
      <form className={styles.link} onSubmit={submit} noValidate>
        <h1>{t("auth.resetTitle")}</h1>
        <p>{t("native.resetLead")}</p>
        <input
          type="email"
          autoComplete="username"
          inputMode="email"
          autoCapitalize="none"
          placeholder={t("auth.email")}
          aria-label={t("auth.email")}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            fieldErrors.clear("email");
          }}
          aria-invalid={!!fieldErrors.get("email")}
          aria-describedby={describedBy("email", fieldErrors.get("email"))}
          autoFocus
        />
        <FieldError field="email" error={fieldErrors.get("email")} />
        <button type="submit" disabled={request.isPending}>
          {request.isPending ? t("common.loading") : t("native.resetSend")}
        </button>
        {request.error ? <p role="alert">{authErrorText(t, request.error)}</p> : null}
        <button type="button" className={styles.secondary} onClick={onBack}>
          {t("auth.backToLogin")}
        </button>
      </form>
    );
  }

  if (step === "code") {
    return (
      <>
        <h1>{t("auth.resetTitle")}</h1>
        <CodeStep
          lead={t("native.resetCodeHint", { email: normalized })}
          busy={keys.isPending || request.isPending}
          error={keys.error ?? request.error}
          onSubmit={(value) =>
            keys.mutate(
              { email: normalized, code: value },
              {
                onSuccess: (result) => {
                  setCode(value);
                  setWrappedRc(result.mk_wrapped_rc);
                  setStep("password");
                },
              },
            )
          }
          onResend={() => {
            keys.reset();
            request.mutate({ email: normalized });
          }}
          resendNotice={t("auth.unlockCodeSent")}
          onBack={() => {
            keys.reset();
            setStep("email");
          }}
          backLabel={t("auth.back")}
        />
      </>
    );
  }

  if (step === "password") {
    const submit = (event: React.FormEvent) => {
      event.preventDefault();
      if (fieldErrors.validate({ password: validatePasswordField(password) })) return;
      if (wrappedRc && !recovery.trim()) return;
      setStep("confirm");
    };
    return (
      <form className={styles.link} onSubmit={submit} noValidate>
        <h1>{t("auth.resetTitle")}</h1>
        <input
          type="password"
          autoComplete="new-password"
          placeholder={t("auth.newPassword")}
          aria-label={t("auth.newPassword")}
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            fieldErrors.clear("password");
          }}
          aria-invalid={!!fieldErrors.get("password")}
          aria-describedby={describedBy("password", fieldErrors.get("password"))}
          autoFocus
        />
        <FieldError field="password" error={fieldErrors.get("password")} />
        <PasswordStrength password={password} />
        {wrappedRc ? (
          <>
            <p>{t("auth.recoveryNeeded")}</p>
            <input
              type="text"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder={t("auth.recoveryCodePlaceholder")}
              aria-label={t("auth.recoveryCode")}
              value={recovery}
              onChange={(e) => {
                setRecovery(e.target.value);
                setRecoveryFailed(false);
              }}
            />
          </>
        ) : null}
        {recoveryFailed ? <p role="alert">{t("auth.err.recovery_bad_code")}</p> : null}
        <button type="submit" disabled={!password || (!!wrappedRc && !recovery.trim())}>
          {t("native.resetNext")}
        </button>
        <button type="button" className={styles.secondary} onClick={onBack}>
          {t("auth.backToLogin")}
        </button>
      </form>
    );
  }

  const busy = confirm.isPending || rewrapping;
  const finish = async () => {
    if (busy) return;
    setRecoveryFailed(false);
    let mkWrappedPw: string | undefined;
    if (wrappedRc) {
      setRewrapping(true);
      try {
        const { recoveryCodeToBytes, unwrapMasterKey, wrapMasterKey } = await import("@/lib/crypto");
        const mk = await unwrapMasterKey(JSON.parse(wrappedRc), { recoveryBytes: recoveryCodeToBytes(recovery) });
        mkWrappedPw = JSON.stringify(await wrapMasterKey(mk, { password }));
      } catch {
        setRecoveryFailed(true);
        setStep("password");
        return;
      } finally {
        setRewrapping(false);
      }
    }
    confirm.mutate({ email: normalized, code, password, ...(mkWrappedPw ? { mk_wrapped_pw: mkWrappedPw } : {}) });
  };
  return (
    <div className={styles.link}>
      <h1>{t("native.resetConfirmTitle")}</h1>
      <p>{t("native.resetConfirmText")}</p>
      {wrappedRc ? <p>{t("native.resetConfirmKeys")}</p> : null}
      {confirm.error ? <p role="alert">{authErrorText(t, confirm.error)}</p> : null}
      <button type="button" disabled={busy} onClick={() => void finish()}>
        {busy ? t("common.loading") : t("native.resetConfirm")}
      </button>
      <button type="button" className={styles.secondary} disabled={busy} onClick={() => setStep("password")}>
        {t("auth.back")}
      </button>
    </div>
  );
}

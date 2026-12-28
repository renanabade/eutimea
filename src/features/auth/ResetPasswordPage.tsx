// src/features/auth/ResetPasswordPage.tsx: /reset-password screen (link from the reset email). Rendered SIGNED OUT
// by AuthGate (the router only exists with a session, CONTRACTS §11), so navigation here is window.location, never
// TanStack Router.
//
// States: new password form → success ("password reset" + way to login) | dead token (missing/expired/used) → calm
// message + request another link right there.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useResetConfirm, useResetKeys, useResetRequest } from "@/lib/auth";
import { ApiError } from "@/lib/api";
import { EutCryptoError, recoveryCodeToBytes, unwrapMasterKey, wrapMasterKey, type KeyEnvelope } from "@/lib/crypto";
import { authErrorText, isAuthError } from "./authError";
import {
  FieldError,
  describedBy,
  isEmailIncomplete,
  useFieldErrors,
  validateConfirmField,
  validateEmailField,
  validatePasswordField,
} from "./fieldValidation";
import { PasswordStrength } from "./PasswordStrength";
import { BrandMark } from "@/components/BrandMark";
import "./login.css";
import { readLinkToken } from "@/lib/linkToken";

export function ResetPasswordPage() {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [show, setShow] = useState(false);
  const confirm = useResetConfirm();
  const fieldErrors = useFieldErrors<"password" | "confirm">();

  // the token comes from the email link (/reset-password#token=...); read once, outside the render loop.
  const token = useMemo(() => readLinkToken(), []);

  // no token in the URL or token refused by the server: retrying does not help, the way is another link.
  const tokenDead = token === "" || isAuthError(confirm.error, "invalid_token");

  // Encryption at rest (CHECKLIST_CIFRA, Slice A): the account has a key, so the new password alone is not enough
  // (re-wrapping the MK is mandatory, guard in the worker). The token was NOT burned (the guard runs before
  // consumption, worker/routes/authReset.ts), so the person solves it right here, without requesting another link:
  // they type the recovery code, the client reopens the MK and resends /confirm with the new envelope.
  const needsRecovery = isAuthError(confirm.error, "keys_rewrap_required");

  // inline validation (CHECKLIST S1/OB4): fires here, never in the browser's native bubble.
  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (
      fieldErrors.validate({
        password: validatePasswordField(password),
        confirm: validateConfirmField(confirmPw, password),
      })
    )
      return;
    confirm.mutate({ token, password });
  };

  return (
    <main className="eut-login-gate">
      <div className="eut-atmo" aria-hidden="true" />

      {confirm.isSuccess ? (
        <div className="eut-login-card">
          <header className="eut-login-heading">
            <div className="eut-login-brand" aria-label="eutimea">
              <BrandMark />
              <span className="eut-login-wordmark">eutimea</span>
            </div>
          </header>
          <p className="eut-login-note eut-login-note--bright">{t("auth.resetDone")}</p>
          <p className="eut-login-note">{t("auth.resetDoneHint")}</p>
          <a className="eut-login-submit" href="/login">
            {t("auth.goLogin")}
          </a>
        </div>
      ) : tokenDead ? (
        <div className="eut-login-card">
          <header className="eut-login-heading">
            <div className="eut-login-brand" aria-label="eutimea">
              <BrandMark />
              <span className="eut-login-wordmark">eutimea</span>
            </div>
          </header>
          <p className="eut-login-note">{t("auth.err.invalid_token")}</p>
          <RequestAnotherLink />
        </div>
      ) : (
        <form className="eut-login-card" onSubmit={onSubmit} noValidate>
          <header className="eut-login-heading">
            <div className="eut-login-brand" aria-label="eutimea">
              <BrandMark />
              <span className="eut-login-wordmark">eutimea</span>
            </div>
            <h1 className="eut-login-title">{t("auth.resetTitle")}</h1>
          </header>

          <div className="eut-login-fields">
            <label className="eut-login-field">
              <span className="eut-login-label">{t("auth.newPassword")}</span>
              <div className="eut-login-pwwrap">
                <input
                  className="eut-login-input eut-login-input--pw"
                  type={show ? "text" : "password"}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    fieldErrors.clear("password");
                    fieldErrors.clear("confirm"); // the password changed: the earlier "does not match" may no longer apply
                  }}
                  aria-invalid={!!fieldErrors.get("password")}
                  aria-describedby={describedBy("password", fieldErrors.get("password"))}
                />
                <button type="button" className="eut-login-showpw" aria-pressed={show} onClick={() => setShow(!show)}>
                  {show ? t("auth.hide") : t("auth.show")}
                </button>
              </div>
            </label>
            <FieldError field="password" error={fieldErrors.get("password")} />
            <PasswordStrength password={password} />

            {/* confirmation of the new password: on reset you set a password blind (there is no network "current
               password"), so repeating it protects against typos. Follows the `show` above. */}
            <label className="eut-login-field">
              <span className="eut-login-label">{t("auth.passwordConfirm")}</span>
              <input
                className="eut-login-input"
                type={show ? "text" : "password"}
                required
                minLength={8}
                autoComplete="new-password"
                value={confirmPw}
                onChange={(e) => {
                  setConfirmPw(e.target.value);
                  fieldErrors.clear("confirm");
                }}
                aria-invalid={!!fieldErrors.get("confirm")}
                aria-describedby={describedBy("confirm", fieldErrors.get("confirm"))}
              />
            </label>
            <FieldError field="confirm" error={fieldErrors.get("confirm")} />
          </div>

          {needsRecovery ? null : confirm.error ? (
            <p className="eut-login-error">{authErrorText(t, confirm.error)}</p>
          ) : null}

          <button className="eut-login-submit" type="submit" disabled={confirm.isPending}>
            {confirm.isPending ? t("common.loading") : t("auth.resetSubmit")}
          </button>

          {/* revealed only when the account has encryption and the new password alone was not enough (422
             keys_rewrap_required): explains WHY in a calm voice before asking for the code. */}
          {needsRecovery && (
            <RecoveryCodeStep
              token={token}
              password={password}
              busy={confirm.isPending}
              onRecovered={(mkWrappedPw) => confirm.mutate({ token, password, mk_wrapped_pw: mkWrappedPw })}
            />
          )}
        </form>
      )}
    </main>
  );
}

/**
 * Recovery code step (CHECKLIST_CIFRA, Slice A): only appears when /confirm refused with 422 keys_rewrap_required:
 * the account has encrypted content and the new password alone does not open the MK. Fetches the mk_wrapped_rc
 * envelope (authenticated by the link TOKEN, no session), opens the MK with the typed recovery code, re-wraps it
 * with the new password and returns the ready envelope to /confirm.
 *
 * It lives INSIDE the <form> above (same card), so it is a <div>, not another nested <form>; the button is
 * type="button" and Enter in the field fires the same submission.
 */
function RecoveryCodeStep({
  token,
  password,
  busy: confirmBusy,
  onRecovered,
}: {
  token: string;
  password: string;
  /** true while the /confirm above is in flight (after we have already sent the envelope). */
  busy: boolean;
  onRecovered: (mkWrappedPw: string) => void;
}) {
  const { t } = useTranslation();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"bad_code" | "dead" | "generic" | null>(null);
  const resetKeys = useResetKeys();

  const submit = async () => {
    if (busy || confirmBusy || !code.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { mk_wrapped_rc } = await resetKeys.mutateAsync({ token });
      const envelope = JSON.parse(mk_wrapped_rc) as KeyEnvelope;
      const mk = await unwrapMasterKey(envelope, { recoveryBytes: recoveryCodeToBytes(code) });
      const newEnvelope = await wrapMasterKey(mk, { password });
      onRecovered(JSON.stringify(newEnvelope));
    } catch (err) {
      // EutCryptoError covers BOTH an invalid alphabet AND a well-formed but wrong code (the GCM authentication
      // failure on unwrap does not tell the two apart, and should not: not a bug, the person typed it wrong).
      // invalid_token: the link expired or was used while they were typing.
      if (err instanceof EutCryptoError) setError("bad_code");
      else if (err instanceof ApiError && err.message === "invalid_token") setError("dead");
      else setError("generic");
    } finally {
      setBusy(false);
    }
  };

  const pending = busy || confirmBusy;

  return (
    <div className="eut-login-recovery">
      <p className="eut-login-note">{t("auth.recoveryNeeded")}</p>
      <label className="eut-login-field">
        <span className="eut-login-label">{t("auth.recoveryCode")}</span>
        <input
          className="eut-login-input"
          type="text"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder={t("auth.recoveryCodePlaceholder")}
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void submit();
            }
          }}
        />
      </label>
      {error && (
        <p className="eut-login-error">
          {t(
            error === "bad_code"
              ? "auth.err.recovery_bad_code"
              : error === "dead"
                ? "auth.err.invalid_token"
                : "auth.err.generic",
          )}
        </p>
      )}
      <button
        type="button"
        className="eut-login-submit"
        disabled={pending || !code.trim()}
        onClick={() => void submit()}
      >
        {pending ? t("common.loading") : t("auth.recoverySubmit")}
      </button>
    </div>
  );
}

/**
 * "Request another link" subform: lives inside the dead token screen, to solve it right there without sending the
 * person hunting for the way back.
 */
function RequestAnotherLink() {
  const { t } = useTranslation();
  const [email, setEmail] = useState("");
  const fieldErrors = useFieldErrors<"email">();
  const request = useResetRequest();

  if (request.isSuccess) {
    return (
      <>
        <p className="eut-login-note">{t("auth.linkSent")}</p>
        <a className="eut-login-toggle" href="/login">
          {t("auth.backToLogin")}
        </a>
      </>
    );
  }

  return (
    <form
      className="eut-login-subform"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (fieldErrors.validate({ email: validateEmailField(email) })) return;
        request.mutate({ email });
      }}
    >
      <label className="eut-login-field">
        <span className="eut-login-label">{t("auth.email")}</span>
        <input
          className="eut-login-input"
          type="email"
          required
          autoComplete="email"
          placeholder={t("auth.emailPlaceholder")}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            fieldErrors.clear("email");
          }}
          onBlur={(e) => {
            // quiet hint on blur, no trigger for empty (that warning is only on submit)
            if (isEmailIncomplete(e.target.value)) fieldErrors.validate({ email: "email" });
          }}
          aria-invalid={!!fieldErrors.get("email")}
          aria-describedby={describedBy("email", fieldErrors.get("email"))}
        />
      </label>
      <FieldError field="email" error={fieldErrors.get("email")} />
      {request.error ? <p className="eut-login-error">{authErrorText(t, request.error)}</p> : null}
      <button className="eut-login-submit" type="submit" disabled={request.isPending}>
        {request.isPending ? t("common.loading") : t("auth.requestAnother")}
      </button>
      <a className="eut-login-toggle" href="/login">
        {t("auth.backToLogin")}
      </a>
    </form>
  );
}

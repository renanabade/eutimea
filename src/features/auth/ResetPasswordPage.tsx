// src/features/auth/ResetPasswordPage.tsx — tela de /reset-password (link do e-mail de reset).
// Renderizada DESLOGADO pelo AuthGate (o router só existe com sessão — CONTRACTS §11),
// por isso navegação aqui é window.location, nunca TanStack Router.
//
// Estados: formulário de senha nova → sucesso ("senha redefinida" + caminho pro login) |
// token morto (ausente/expirado/usado) → mensagem calma + pedir outro link ali mesmo.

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

  // token vem do link do e-mail (/reset-password#token=...); lido uma vez, fora do render loop.
  const token = useMemo(() => readLinkToken(), []);

  // sem token na URL ou token recusado pelo server: o retry não ajuda — o caminho é outro link.
  const tokenDead = token === "" || isAuthError(confirm.error, "invalid_token");

  // Cifra em repouso (CHECKLIST_CIFRA, Fatia A): a conta tem chave — a senha nova sozinha não
  // basta (re-embrulhar a MK é obrigatório, guarda no worker). O token NÃO foi queimado (a guarda
  // roda antes do consumo — worker/routes/authReset.ts), então a pessoa resolve aqui mesmo, sem
  // pedir outro link: digita o recovery code, o cliente reabre a MK e reenvia o /confirm com o
  // envelope novo.
  const needsRecovery = isAuthError(confirm.error, "keys_rewrap_required");

  // validação inline (CHECKLIST S1/OB4): dispara aqui, nunca no balão nativo do browser.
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
                    fieldErrors.clear("confirm"); // a senha mudou: o "não confere" de antes pode não valer mais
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

            {/* confirmação da senha nova: no reset você define uma senha às cegas (não há "senha
                atual" de rede), então repetir protege de erro de digitação. Segue o `show` de cima. */}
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

          {/* revelado só quando a conta tem cifra e a senha nova sozinha não bastou (422
              keys_rewrap_required) — explica o PORQUÊ em voz calma antes de pedir o código. */}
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

/** Passo do recovery code (CHECKLIST_CIFRA, Fatia A) — só aparece quando o /confirm barrou em
 *  422 keys_rewrap_required: a conta tem conteúdo cifrado e a senha nova sozinha não abre a MK.
 *  Busca o envelope mk_wrapped_rc (autenticado pelo TOKEN do link, sem sessão), abre a MK com o
 *  recovery code digitado, re-embrulha com a senha nova e devolve o envelope pronto pro /confirm.
 *
 *  Vive DENTRO do <form> de cima (mesmo card) — por isso é um <div>, não outro <form> aninhado;
 *  o botão é type="button" e o Enter no campo dispara a mesma submissão. */
function RecoveryCodeStep({
  token,
  password,
  busy: confirmBusy,
  onRecovered,
}: {
  token: string;
  password: string;
  /** true enquanto o /confirm de cima está em voo (depois que já mandamos o envelope). */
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
      // EutCryptoError cobre TANTO alfabeto inválido QUANTO código certo-porém-errado (a falha de
      // autenticação do GCM no unwrap não distingue os dois, e não deveria — não é bug, é a pessoa
      // ter digitado errado). invalid_token: o link expirou/foi usado enquanto ela digitava.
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

/** Sub-formulário de "pedir outro link" — vive dentro da tela do token morto, pra
 *  resolver ali mesmo sem mandar a pessoa caçar o caminho de volta. */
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
            // dica quieta no blur — sem gatilho pra vazio (esse aviso é só no submit)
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

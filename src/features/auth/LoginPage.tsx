// src/features/auth/LoginPage.tsx — gate de auth (login/registro/esqueci a senha).

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useAppleLink,
  useGoogleLogin,
  useLogin,
  useRegister,
  useResetRequest,
  useSignupVerifyConfirm,
  useSignupResend,
  useUnlockConfirm,
  useUnlockResend,
} from "@/lib/auth";
import { authErrorText, isAuthError } from "./authError";
import {
  FieldError,
  describedBy,
  isEmailIncomplete,
  useFieldErrors,
  validateConfirmField,
  validateEmailField,
  validatePasswordField,
  validateRequired,
} from "./fieldValidation";
import { PasswordStrength } from "./PasswordStrength";
import { Turnstile, type TurnstileHandle } from "./Turnstile";
import { GoogleSignIn } from "./GoogleSignIn";
import { AppleButton } from "./AppleButton";
import { startWebApple, webAppleAvailable } from "@/lib/appleSignIn";
import { BrandMark } from "@/components/BrandMark";
import { APP_LOCALES } from "@/i18n";
import { detectBrowserRegion, detectBrowserTimeZone } from "@/lib/region";

// site key pública do Turnstile: presente no build → widget no registro; ausente → nada muda.
// Em localhost a chave REAL não valida: o Turnstile trava a site key no domínio (eutimea.com), e
// o desafio falha ("erro de verificação") em qualquer outro host. Pro widget FUNCIONAR no dev,
// usamos a chave de TESTE oficial e pública da Cloudflare (sempre passa, documentada) só em
// localhost/127.0.0.1; em produção (eutimea.com) vale a chave real do build.
const TURNSTILE_TEST_KEY = "1x00000000000000000000AA"; // Cloudflare "always passes" — só dev
const IS_LOCALHOST =
  typeof window !== "undefined" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
const TURNSTILE_SITE_KEY = IS_LOCALHOST ? TURNSTILE_TEST_KEY : import.meta.env.VITE_TURNSTILE_SITE_KEY;
const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID;
import "./login.css";

const SIGNUP_NAME_FORM = "eut-signup-name";

/** The Apple round trip comes back to /login?apple=… (worker/routes/auth.ts); read once, then dropped from the address. */
function readAppleReturn(): { state: string | null; next: string } {
  if (typeof window === "undefined") return { state: null, next: "/" };
  const params = new URLSearchParams(window.location.search);
  const next = params.get("next");
  return { state: params.get("apple"), next: next && /^\/(?![/\\])/.test(next) ? next : "/" };
}

type Mode = "login" | "register" | "forgot";

export function LoginPage({
  initialMode = "login",
  onBack,
  hideApple = false,
}: { initialMode?: Mode; onBack?: () => void; hideApple?: boolean } = {}) {
  const { t, i18n } = useTranslation();
  // /native-auth só é aberta pelo app Android (1.0.x), onde não há Sign in with Apple.
  const appleShown = webAppleAvailable() && !hideApple;
  const [mode, setMode] = useState<Mode>(initialMode);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [verificationCode, setVerificationCode] = useState("");
  // "unlock": a entrada por senha pausou depois de várias senhas erradas e o código veio por e-mail.
  const [pendingKind, setPendingKind] = useState<"signup" | "unlock">("signup");
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [loginCaptchaRequired, setLoginCaptchaRequired] = useState(false);
  const [googleCredential, setGoogleCredential] = useState<string | null>(null);
  const [googleLinkRequired, setGoogleLinkRequired] = useState(false);
  const [googleScriptFailed, setGoogleScriptFailed] = useState(false);
  const [appleReturn] = useState(readAppleReturn);
  const [appleLinking, setAppleLinking] = useState(appleReturn.state === "link");
  const [showPw, setShowPw] = useState(false);
  const [scriptFailed, setScriptFailed] = useState(false);
  const [challengeFailed, setChallengeFailed] = useState(false);
  const turnstileRef = useRef<TurnstileHandle>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const fieldErrors = useFieldErrors<"name" | "email" | "password" | "confirm">();

  const login = useLogin();
  const register = useRegister();
  const googleLogin = useGoogleLogin();
  const appleLink = useAppleLink();
  useEffect(() => {
    if (!appleReturn.state) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("apple");
    window.history.replaceState({}, "", url.pathname + url.search);
  }, [appleReturn.state]);
  const resetRequest = useResetRequest();
  const resend = useSignupResend();
  const signupConfirm = useSignupVerifyConfirm();
  const unlockConfirm = useUnlockConfirm();
  const unlockResend = useUnlockResend();
  useEffect(() => {
    if (!resend.isSuccess) return;
    const timer = window.setTimeout(() => resend.reset(), 60000);
    return () => window.clearTimeout(timer);
  }, [resend.isSuccess]);
  useEffect(() => {
    if (!unlockResend.isSuccess) return;
    const timer = window.setTimeout(() => unlockResend.reset(), 60000);
    return () => window.clearTimeout(timer);
  }, [unlockResend.isSuccess]);
  const busy =
    login.isPending ||
    register.isPending ||
    googleLogin.isPending ||
    appleLink.isPending ||
    resetRequest.isPending ||
    signupConfirm.isPending ||
    resend.isPending ||
    unlockConfirm.isPending ||
    unlockResend.isPending;
  const error =
    login.error ??
    register.error ??
    googleLogin.error ??
    appleLink.error ??
    resetRequest.error ??
    signupConfirm.error ??
    resend.error ??
    unlockConfirm.error ??
    unlockResend.error;
  const appleNotice =
    appleReturn.state === "conflict"
      ? "auth.err.apple_account_conflict"
      : appleReturn.state === "failed"
        ? "auth.err.invalid_apple_credential"
        : appleReturn.state === "unavailable"
          ? "auth.appleUnavailable"
          : null;

  // Token do Turnstile é single-use: registro que falhou (409, 422, rede) já queimou o
  // que tinha — sem reset, o retry reenviava um token morto e virava captcha_failed.
  const resetCaptcha = () => {
    turnstileRef.current?.reset();
    setCaptchaToken(null);
  };

  const switchMode = (next: Mode) => {
    setMode(next);
    setConfirm("");
    login.reset();
    register.reset();
    resetRequest.reset();
    googleLogin.reset();
    appleLink.reset();
    setAppleLinking(false);
    resetCaptcha(); // trocar de modo descarta o desafio resolvido (o widget remonta zerado)
    fieldErrors.clearAll(); // idem os avisos de campo — o form novo começa limpo
    setShowPw(false); // form novo começa com a senha oculta de novo
    setScriptFailed(false);
    setLoginCaptchaRequired(false);
    setGoogleCredential(null);
    setGoogleLinkRequired(false);
    setGoogleScriptFailed(false);
    setPendingEmail(null);
    setVerificationCode("");
    signupConfirm.reset();
    resend.reset();
    unlockConfirm.reset();
    unlockResend.reset();
    setPendingKind("signup");
  };

  const googleContext = () => {
    const locale = APP_LOCALES.find((candidate) => candidate === i18n.language);
    return {
      locale,
      region: detectBrowserRegion(),
      time_zone: detectBrowserTimeZone(),
    };
  };

  const submitGoogleCredential = (credential: string, linking = false) => {
    setGoogleCredential(credential);
    googleLogin.mutate(
      { credential, ...(linking ? { password } : {}), ...googleContext() },
      {
        onError: (failure) => {
          if (isAuthError(failure, "google_link_password_required")) setGoogleLinkRequired(true);
        },
      },
    );
  };

  const finishGoogleLink = () => {
    if (!googleCredential) return;
    if (fieldErrors.validate({ password: validatePasswordField(password) })) return;
    googleLogin.reset();
    submitGoogleCredential(googleCredential, true);
  };

  const finishAppleLink = () => {
    if (fieldErrors.validate({ password: validatePasswordField(password) })) return;
    appleLink.mutate(password, { onSuccess: () => window.location.assign(appleReturn.next) });
  };

  const startApple = () => {
    const url = new URL(window.location.href);
    startWebApple(appleReturn.state ? appleReturn.next : url.pathname + url.search, googleContext());
  };

  // validação inline (CHECKLIST S1/OB4): dispara aqui, nunca no balão nativo do browser.
  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    if (pendingEmail) {
      if (!/^\d{6}$/.test(verificationCode)) return;
      if (pendingKind === "unlock") unlockConfirm.mutate({ email: pendingEmail, code: verificationCode });
      else signupConfirm.mutate({ email: pendingEmail, code: verificationCode });
      return;
    }

    if (mode === "forgot") {
      if (fieldErrors.validate({ email: validateEmailField(email) })) return;
      resetRequest.mutate({ email });
      return;
    }

    if (mode === "login") {
      const invalid = fieldErrors.validate({
        email: validateEmailField(email),
        password: validatePasswordField(password),
      });
      if (invalid) return;
      login.mutate(
        { email, password, turnstile_token: captchaToken ?? undefined },
        {
          onError: (failure) => {
            if (isAuthError(failure, "captcha_required")) setLoginCaptchaRequired(true);
            if (isAuthError(failure, "email_verification_required") || isAuthError(failure, "account_locked")) {
              setPendingKind(isAuthError(failure, "account_locked") ? "unlock" : "signup");
              setPendingEmail(email.trim().toLowerCase());
              setVerificationCode("");
            }
            if (captchaToken || isAuthError(failure, "captcha_failed")) resetCaptcha();
          },
        },
      );
      return;
    }

    // registro
    const invalid = fieldErrors.validate({
      name: validateRequired(name),
      email: validateEmailField(email),
      password: validatePasswordField(password),
      confirm: validateConfirmField(confirm, password),
    });
    if (invalid) return;

    // persiste o idioma detectado (navegador/sistema) na conta nova
    const loc = i18n.language;
    const locale = APP_LOCALES.find((candidate) => candidate === loc);
    const region = detectBrowserRegion();
    const time_zone = detectBrowserTimeZone();
    // display_name coletado aqui — sem ele TODO participante de lista aparece como "Alguém"
    // (auditoria #6). O worker grava; o Compartilhamento passa a mostrar o nome real.
    register.mutate(
      {
        email,
        password,
        display_name: name.trim() || undefined,
        locale,
        region,
        time_zone,
        turnstile_token: captchaToken ?? undefined,
      },
      {
        onSuccess: (result) => {
          resetCaptcha();
          if ("verification_required" in result) {
            setPendingKind("signup");
            setPendingEmail(email.trim().toLowerCase());
            setVerificationCode("");
          }
        },
        onError: resetCaptcha,
      },
    );
  };

  // "esqueci a senha" com o link já enviado: só a mensagem uniforme + volta.
  const linkSent = mode === "forgot" && resetRequest.isSuccess;

  return (
    <main className="eut-login-gate">
      <div className="eut-atmo" aria-hidden="true" />

      {/* saída pra não deixar cadastro/login num beco: volta pra landing (gate) ou pra prévia do
          convite (quando o LoginPage é usado dentro do fluxo de convite). */}
      {onBack ? (
        <button type="button" className="eut-login-back" onClick={onBack}>
          {t("auth.back")}
        </button>
      ) : null}

      <form className="eut-login-card" onSubmit={onSubmit} noValidate>
        <header className="eut-login-heading">
          <div className="eut-login-brand" aria-label="eutimea">
            <BrandMark />
            <span className="eut-login-wordmark">eutimea</span>
          </div>
          {!pendingEmail && !linkSent ? (
            <h1 className="eut-login-title">{t(mode === "forgot" ? "auth.forgot" : `auth.${mode}`)}</h1>
          ) : null}
          {!pendingEmail && !linkSent ? <p className="eut-login-purpose">{t("auth.purpose")}</p> : null}
        </header>

        {pendingEmail ? (
          <>
            <p className="eut-login-note">
              {t(pendingKind === "unlock" ? "auth.unlockHint" : "auth.verifySignupHint", { email: pendingEmail })}
            </p>
            {pendingKind === "signup" ? <p className="eut-login-note">{t("auth.verifyExistingHint")}</p> : null}
            <div className="eut-login-fields">
              <label className="eut-login-field">
                <span className="eut-login-label">{t("auth.verifySignupCode")}</span>
                <input
                  className="eut-login-input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]*"
                  maxLength={6}
                  value={verificationCode}
                  onChange={(e) => setVerificationCode(e.target.value.replace(/\D/g, ""))}
                  autoFocus
                />
              </label>
            </div>
            {error ? (
              <p className="eut-login-error" role="alert">
                {authErrorText(t, error)}
              </p>
            ) : null}
            <button className="eut-login-submit" type="submit" disabled={busy || verificationCode.length !== 6}>
              {busy ? t("common.loading") : t("auth.verifySignupSubmit")}
            </button>
            {resend.isSuccess && (
              <p role="status" className="eut-login-note">
                {t("auth.codeSent")}
              </p>
            )}
            {unlockResend.isSuccess && (
              <p role="status" className="eut-login-note">
                {t("auth.unlockCodeSent")}
              </p>
            )}
            <div className="eut-login-links">
              {pendingKind === "unlock" ? (
                <button
                  type="button"
                  disabled={busy || unlockResend.isSuccess}
                  onClick={() => {
                    unlockConfirm.reset();
                    login.reset();
                    unlockResend.mutate({ email: pendingEmail });
                  }}
                >
                  {t("auth.resendCode")}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy || resend.isSuccess}
                  onClick={() => {
                    signupConfirm.reset();
                    login.reset();
                    resend.mutate({ email: pendingEmail, password });
                  }}
                >
                  {t("auth.resendCode")}
                </button>
              )}
              {pendingKind === "signup" ? (
                <button type="button" disabled={busy} onClick={() => switchMode("register")}>
                  {t("auth.changeEmail")}
                </button>
              ) : null}
              <button type="button" disabled={busy} onClick={() => switchMode("login")}>
                {t("auth.login")}
              </button>
            </div>
          </>
        ) : linkSent ? (
          <p className="eut-login-note">{t("auth.linkSent")}</p>
        ) : (
          <>
            {mode === "forgot" ? <p className="eut-login-note">{t("auth.forgotHint")}</p> : null}

            {mode !== "forgot" && (GOOGLE_CLIENT_ID || appleShown) && !googleLinkRequired && !appleLinking ? (
              <>
                {GOOGLE_CLIENT_ID ? (
                  <GoogleSignIn
                    clientId={GOOGLE_CLIENT_ID}
                    locale={i18n.language}
                    disabled={busy}
                    onCredential={(credential) => submitGoogleCredential(credential)}
                    onLoadError={() => setGoogleScriptFailed(true)}
                  />
                ) : null}
                {appleShown ? (
                  <AppleButton
                    className="eut-login-apple"
                    label={t("auth.apple")}
                    onClick={startApple}
                    disabled={busy}
                  />
                ) : null}
                <div className="eut-login-divider">
                  <span>{t("auth.orEmail")}</span>
                </div>
              </>
            ) : null}
            {appleNotice && !error ? (
              <p className="eut-login-note" role="status">
                {t(appleNotice)}
              </p>
            ) : null}
            {appleLinking ? (
              <p className="eut-login-note" role="status">
                {t("auth.appleLinkHint")}
              </p>
            ) : null}
            {googleScriptFailed ? <p className="eut-login-note">{t("auth.googleUnavailable")}</p> : null}
            {googleLinkRequired ? (
              <p className="eut-login-note" role="status">
                {t("auth.googleLinkHint")}
              </p>
            ) : null}

            {/* Refino 4b: rótulo VISÍVEL acima de cada campo (não só placeholder) — a <label> envolve
                o input, então dá o nome acessível (dispensa aria-label) e amplia o alvo de foco. */}
            <div className="eut-login-fields">
              {mode === "register" ? (
                <label className="eut-login-field">
                  <span className="eut-login-label">{t("auth.namePlaceholder")}</span>
                  {/* O nome pertence a outro formulário: o autofill do Android salva o primeiro campo
                      de texto do formulário da senha como login, mesmo com autocomplete. */}
                  <input
                    className="eut-login-input"
                    type="text"
                    name="name"
                    form={SIGNUP_NAME_FORM}
                    required
                    autoComplete="given-name"
                    maxLength={80}
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      fieldErrors.clear("name");
                    }}
                    aria-invalid={!!fieldErrors.get("name")}
                    aria-describedby={describedBy("name", fieldErrors.get("name"))}
                  />
                </label>
              ) : null}
              {mode === "register" ? <FieldError field="name" error={fieldErrors.get("name")} /> : null}
              <label className="eut-login-field">
                <span className="eut-login-label">{t("auth.email")}</span>
                <input
                  className="eut-login-input"
                  type="email"
                  ref={emailRef}
                  name="email"
                  required
                  autoComplete="username"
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
              {mode !== "forgot" ? (
                <label className="eut-login-field">
                  <span className="eut-login-label">{t("auth.password")}</span>
                  <div className="eut-login-pwwrap">
                    <input
                      className="eut-login-input eut-login-input--pw"
                      type={showPw ? "text" : "password"}
                      name="password"
                      required
                      minLength={8}
                      autoComplete={mode === "login" ? "current-password" : "new-password"}
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        fieldErrors.clear("password");
                        fieldErrors.clear("confirm"); // a senha mudou: o "não confere" de antes pode não valer mais
                      }}
                      aria-invalid={!!fieldErrors.get("password")}
                      aria-describedby={describedBy("password", fieldErrors.get("password"))}
                    />
                    <button
                      type="button"
                      className="eut-login-showpw"
                      aria-pressed={showPw}
                      onClick={() => setShowPw(!showPw)}
                    >
                      {showPw ? t("auth.hide") : t("auth.show")}
                    </button>
                  </div>
                </label>
              ) : null}
              {mode !== "forgot" ? <FieldError field="password" error={fieldErrors.get("password")} /> : null}
              {mode === "register" ? <PasswordStrength password={password} /> : null}
              {mode === "register" ? (
                <label className="eut-login-field">
                  <span className="eut-login-label">{t("auth.passwordConfirm")}</span>
                  <input
                    className="eut-login-input"
                    type={showPw ? "text" : "password"}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={confirm}
                    onChange={(e) => {
                      setConfirm(e.target.value);
                      fieldErrors.clear("confirm");
                    }}
                    aria-invalid={!!fieldErrors.get("confirm")}
                    aria-describedby={describedBy("confirm", fieldErrors.get("confirm"))}
                  />
                </label>
              ) : null}
              {mode === "register" ? <FieldError field="confirm" error={fieldErrors.get("confirm")} /> : null}
            </div>

            {(mode === "register" || (mode === "login" && loginCaptchaRequired)) && TURNSTILE_SITE_KEY ? (
              <Turnstile
                ref={turnstileRef}
                siteKey={TURNSTILE_SITE_KEY}
                action={mode === "register" ? "register" : "login"}
                language={i18n.language}
                onToken={(token) => {
                  setCaptchaToken(token);
                  if (token) setChallengeFailed(false);
                }}
                onLoadError={() => setScriptFailed(true)}
                onChallengeError={() => setChallengeFailed(true)}
              />
            ) : null}
            {/* o desafio falhou: tentar de novo reseta só o widget (os campos ficam), e o Google
                é a saída que não depende do Turnstile. */}
            {(mode === "register" || loginCaptchaRequired) && challengeFailed && !scriptFailed ? (
              <div className="eut-login-note" role="alert">
                <p>{t("auth.captchaChallengeFailed")}</p>
                <button
                  type="button"
                  className="eut-login-inline-link"
                  onClick={() => {
                    setChallengeFailed(false);
                    turnstileRef.current?.reset();
                  }}
                >
                  {t("auth.captchaRetry")}
                </button>
                {GOOGLE_CLIENT_ID ? <> {t("auth.captchaOrGoogle")}</> : null}
              </div>
            ) : null}
            {/* saída de verdade quando o widget nunca aparece (bloqueador de anúncio é a causa
                comum) — sem isso era só "captcha_failed" depois de tentar enviar, sem pista. */}
            {(mode === "register" || loginCaptchaRequired) && scriptFailed ? (
              <p className="eut-login-note">{t("auth.captchaBlocked")}</p>
            ) : null}

            {isAuthError(error, "captcha_failed") && TURNSTILE_SITE_KEY && !challengeFailed && !scriptFailed ? (
              <button
                type="button"
                className="eut-login-inline-link"
                onClick={() => {
                  login.reset();
                  register.reset();
                  resetCaptcha();
                }}
              >
                {t("auth.captchaRetry")}
              </button>
            ) : null}
            {error ? (
              <p className="eut-login-error" role="alert">
                {authErrorText(t, error)}{" "}
                {isAuthError(error, "email_taken") ? (
                  <button type="button" className="eut-login-inline-link" onClick={() => switchMode("login")}>
                    {t("auth.toLogin")}
                  </button>
                ) : null}
              </p>
            ) : null}

            {googleLinkRequired ? (
              <button className="eut-login-submit" type="button" disabled={busy} onClick={finishGoogleLink}>
                {busy ? t("common.loading") : t("auth.googleLinkSubmit")}
              </button>
            ) : appleLinking ? (
              <button className="eut-login-submit" type="button" disabled={busy} onClick={finishAppleLink}>
                {busy ? t("common.loading") : t("auth.appleLinkSubmit")}
              </button>
            ) : (
              <button className="eut-login-submit" type="submit" disabled={busy}>
                {busy ? t("common.loading") : t(mode === "forgot" ? "auth.sendLink" : `auth.${mode}`)}
              </button>
            )}

            {/* consentimento discreto: coletamos e-mail+senha, então o ponto de coleta linka
                os documentos legais (auditoria #8). <a href> nav de página inteira, deslogado. */}
            {mode === "register" ? (
              <p className="eut-login-consent">
                {t("auth.consentPre")} <a href="/terms">{t("auth.consentTerms")}</a> {t("auth.consentAnd")}{" "}
                <a href="/privacy">{t("auth.consentPrivacy")}</a>.
              </p>
            ) : null}
          </>
        )}

        {!pendingEmail && (
          <div className="eut-login-links">
            {mode === "forgot" ? (
              <button type="button" className="eut-login-toggle" onClick={() => switchMode("login")}>
                {t("auth.backToLogin")}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="eut-login-toggle"
                  onClick={() => switchMode(mode === "login" ? "register" : "login")}
                >
                  {mode === "login" ? t("auth.toRegister") : t("auth.toLogin")}
                </button>
                {mode === "login" ? (
                  <button type="button" className="eut-login-forgot" onClick={() => switchMode("forgot")}>
                    {t("auth.forgot")}
                  </button>
                ) : null}
              </>
            )}
          </div>
        )}
      </form>
      {mode === "register" && !pendingEmail ? (
        <form
          id={SIGNUP_NAME_FORM}
          hidden
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            emailRef.current?.focus();
          }}
        />
      ) : null}
    </main>
  );
}

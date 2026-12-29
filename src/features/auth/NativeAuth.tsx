import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useAppleLogin,
  useAuth,
  useGoogleLogin,
  useLogin,
  useRegister,
  useSignupResend,
  useSignupVerifyConfirm,
  useUnlockConfirm,
  useUnlockResend,
} from "@/lib/auth";
import { api } from "@/lib/api";
import { NATIVE_AUTH_CANCEL_URL, nativeAuthHasFailed } from "@/lib/native";
import { googleCanceled, googleErrorCode, nativeGoogleAvailable, nativeGoogleCredential } from "@/lib/googleSignIn";
import { appleCanceled, nativeAppleAvailable, nativeAppleCredential } from "@/lib/appleSignIn";
import { APP_LOCALES } from "@/i18n";
import { detectBrowserRegion, detectBrowserTimeZone } from "@/lib/region";
import { AppleButton } from "./AppleButton";
import { authErrorText, isAuthError } from "./authError";
import { CodeStep } from "./CodeStep";
import { NativeForgot } from "./NativeForgot";
import { PasswordStrength } from "./PasswordStrength";
import {
  FieldError,
  describedBy,
  useFieldErrors,
  validateEmailField,
  validatePasswordField,
  validateRequired,
} from "./fieldValidation";
import styles from "./NativeAuth.module.css";
import { LegalLink } from "@/components/LegalLink";

/** The code step the screen is waiting for. The password stays in memory only during the step
 *  (the signup resend asks for it) and goes away with it. */
type PendingCode = { kind: "signup"; email: string; password: string } | { kind: "unlock"; email: string };

export function NativeLoginPage({ initialView = "login" }: { initialView?: "login" | "register" }) {
  const { t } = useTranslation();
  const [error, setError] = useState(nativeAuthHasFailed);
  const busy = false;
  const [view, setView] = useState<"login" | "register" | "forgot">(initialView);
  const [pending, setPending] = useState<PendingCode | null>(null);
  useEffect(() => {
    const fail = () => setError(true);
    window.addEventListener("eut:native-auth-error", fail);
    return () => window.removeEventListener("eut:native-auth-error", fail);
  }, []);
  // Creating an account, signing in with email and password, confirming the email and unlocking the account happen
  // right here, through the API with the app's cookie, like Google and Apple (system sheet). No button opens the
  // browser; /native-auth stays in the Worker only for the 1.0.x apps.
  if (view === "forgot") {
    return (
      <main className={styles.page}>
        <section className={styles.card}>
          <span className={styles.brand}>eutimea</span>
          <NativeForgot onBack={() => setView("login")} />
        </section>
      </main>
    );
  }
  if (pending) {
    return (
      <main className={styles.page}>
        <section className={styles.card}>
          <span className={styles.brand}>eutimea</span>
          <NativeCodeStep pending={pending} onBack={() => setPending(null)} />
        </section>
      </main>
    );
  }
  return (
    <main className={styles.page}>
      <section className={styles.card}>
        <span className={styles.brand}>eutimea</span>
        <h1>{t(view === "register" ? "auth.register" : "native.title")}</h1>
        <p className={styles.purpose}>{t("auth.purpose")}</p>
        {nativeAppleAvailable() && <NativeApple disabled={busy} />}
        {nativeGoogleAvailable() && <NativeGoogle disabled={busy} />}
        {(nativeAppleAvailable() || nativeGoogleAvailable()) && <p className={styles.or}>{t("native.orEmail")}</p>}
        {view === "login" ? (
          <NativePasswordLogin disabled={busy} onCode={setPending} />
        ) : (
          <NativeRegister disabled={busy} onCode={setPending} />
        )}
        {view === "login" ? (
          <button type="button" className={styles.secondary} disabled={busy} onClick={() => setView("forgot")}>
            {t("auth.forgot")}
          </button>
        ) : null}
        <button
          type="button"
          className={styles.secondary}
          disabled={busy}
          onClick={() => setView(view === "login" ? "register" : "login")}
        >
          {t(view === "login" ? "auth.toRegister" : "auth.toLogin")}
        </button>
        {error && <p role="alert">{t("native.error")}</p>}
        <nav>
          <LegalLink page="privacy">{t("privacy.title")}</LegalLink>
          <LegalLink page="terms">{t("terms.title")}</LegalLink>
        </nav>
      </section>
    </main>
  );
}

function NativeCodeStep({ pending, onBack }: { pending: PendingCode; onBack: () => void }) {
  const { t } = useTranslation();
  const signupConfirm = useSignupVerifyConfirm();
  const unlockConfirm = useUnlockConfirm();
  const signupResend = useSignupResend();
  const unlockResend = useUnlockResend();
  const signup = pending.kind === "signup";
  const confirm = signup ? signupConfirm : unlockConfirm;
  const resend = signup ? signupResend : unlockResend;
  return (
    <CodeStep
      lead={t(signup ? "auth.verifySignupHint" : "auth.unlockHint", { email: pending.email })}
      busy={confirm.isPending || resend.isPending}
      error={confirm.error ?? resend.error}
      onSubmit={(code) => confirm.mutate({ email: pending.email, code })}
      onResend={() => {
        confirm.reset();
        if (pending.kind === "signup") signupResend.mutate({ email: pending.email, password: pending.password });
        else unlockResend.mutate({ email: pending.email });
      }}
      resendNotice={t(signup ? "auth.codeSent" : "auth.unlockCodeSent")}
      onBack={onBack}
      backLabel={t("auth.back")}
    />
  );
}

function NativePasswordLogin({ disabled, onCode }: { disabled: boolean; onCode: (pending: PendingCode) => void }) {
  const { t } = useTranslation();
  const loginMutation = useLogin();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const busy = disabled || loginMutation.isPending;
  // captcha_* only comes from an old server: never send to the browser, just ask to wait a while.
  const captcha =
    isAuthError(loginMutation.error, "captcha_required") || isAuthError(loginMutation.error, "captcha_failed");
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !email.trim() || password.length < 8) return;
    const normalized = email.trim().toLowerCase();
    loginMutation.mutate(
      { email: email.trim(), password },
      {
        onError: (failure) => {
          if (isAuthError(failure, "email_verification_required"))
            onCode({ kind: "signup", email: normalized, password });
          if (isAuthError(failure, "account_locked")) onCode({ kind: "unlock", email: normalized });
        },
      },
    );
  };
  return (
    <form className={styles.link} onSubmit={submit}>
      <input
        type="email"
        autoComplete="username"
        inputMode="email"
        autoCapitalize="none"
        placeholder={t("auth.email")}
        aria-label={t("auth.email")}
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <input
        type="password"
        autoComplete="current-password"
        placeholder={t("auth.password")}
        aria-label={t("auth.password")}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <button type="submit" disabled={busy || !email.trim() || password.length < 8}>
        {loginMutation.isPending ? t("common.loading") : t("auth.login")}
      </button>
      {loginMutation.error ? (
        <p role="alert">{captcha ? t("auth.err.rate_limited") : authErrorText(t, loginMutation.error)}</p>
      ) : null}
    </form>
  );
}

/**
 * Email and password sign-up inside the app, without Turnstile (the server limits by IP) and without a browser. The
 * confirmation code arrives by email and is typed here.
 */
function NativeRegister({ disabled, onCode }: { disabled: boolean; onCode: (pending: PendingCode) => void }) {
  const { t, i18n } = useTranslation();
  const register = useRegister();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const fieldErrors = useFieldErrors<"name" | "email" | "password">();
  const busy = disabled || register.isPending;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const invalid = fieldErrors.validate({
      name: validateRequired(name),
      email: validateEmailField(email),
      password: validatePasswordField(password),
    });
    if (invalid) return;
    const normalized = email.trim().toLowerCase();
    register.mutate(
      {
        email: email.trim(),
        password,
        display_name: name.trim() || undefined,
        locale: APP_LOCALES.find((candidate) => candidate === i18n.language),
        region: detectBrowserRegion(),
        time_zone: detectBrowserTimeZone(),
      },
      {
        onSuccess: (result) => {
          if ("verification_required" in result) onCode({ kind: "signup", email: normalized, password });
        },
      },
    );
  };
  return (
    <form className={styles.link} onSubmit={submit} noValidate>
      <input
        type="text"
        name="name"
        autoComplete="given-name"
        maxLength={80}
        placeholder={t("auth.namePlaceholder")}
        aria-label={t("auth.namePlaceholder")}
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          fieldErrors.clear("name");
        }}
        aria-invalid={!!fieldErrors.get("name")}
        aria-describedby={describedBy("name", fieldErrors.get("name"))}
      />
      <FieldError field="name" error={fieldErrors.get("name")} />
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
      />
      <FieldError field="email" error={fieldErrors.get("email")} />
      <input
        type="password"
        autoComplete="new-password"
        placeholder={t("auth.password")}
        aria-label={t("auth.password")}
        value={password}
        onChange={(e) => {
          setPassword(e.target.value);
          fieldErrors.clear("password");
        }}
        aria-invalid={!!fieldErrors.get("password")}
        aria-describedby={describedBy("password", fieldErrors.get("password"))}
      />
      <FieldError field="password" error={fieldErrors.get("password")} />
      <PasswordStrength password={password} />
      <button type="submit" disabled={busy}>
        {register.isPending ? t("common.loading") : t("auth.register")}
      </button>
      {register.error ? <p role="alert">{authErrorText(t, register.error)}</p> : null}
      <p className={styles.consent}>
        {t("auth.consentPre")} <LegalLink page="terms">{t("auth.consentTerms")}</LegalLink> {t("auth.consentAnd")}{" "}
        <LegalLink page="privacy">{t("auth.consentPrivacy")}</LegalLink>.
      </p>
    </form>
  );
}

/**
 * Google through the system account picker (Android and, with its client configured, iOS). An
 * address that already has a password account asks for that password once, like the web.
 */
function NativeGoogle({ disabled }: { disabled: boolean }) {
  const { t, i18n } = useTranslation();
  const google = useGoogleLogin();
  const [credential, setCredential] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [pickerFailed, setPickerFailed] = useState(false);
  const [pickerCode, setPickerCode] = useState<string | null>(null);
  const linking =
    credential !== null &&
    (isAuthError(google.error, "google_link_password_required") || (password !== "" && google.isPending));
  const context = () => ({
    locale: APP_LOCALES.find((candidate) => candidate === i18n.language),
    region: detectBrowserRegion(),
    time_zone: detectBrowserTimeZone(),
  });
  const start = async () => {
    setPickerFailed(false);
    google.reset();
    setPassword("");
    try {
      const next = await nativeGoogleCredential();
      setCredential(next);
      google.mutate({ credential: next, ...context() });
    } catch (failure) {
      if (googleCanceled(failure)) return;
      setPickerCode(googleErrorCode(failure));
      setPickerFailed(true);
    }
  };
  const link = (e: React.FormEvent) => {
    e.preventDefault();
    if (!credential || password.length < 8) return;
    google.mutate({ credential, password, ...context() });
  };
  const busy = disabled || google.isPending;
  return (
    <>
      <button type="button" className={styles.google} onClick={() => void start()} disabled={busy}>
        {t("native.google")}
      </button>
      {linking ? (
        <form className={styles.link} onSubmit={link}>
          <p>{t("auth.googleLinkHint")}</p>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-label={t("auth.password")}
          />
          <button type="submit" disabled={busy || password.length < 8}>
            {t("auth.googleLinkSubmit")}
          </button>
        </form>
      ) : null}
      {google.error && !isAuthError(google.error, "google_link_password_required") ? (
        <p role="alert">{authErrorText(t, google.error)}</p>
      ) : null}
      {pickerFailed ? (
        <p role="alert">
          {t("auth.err.invalid_google_credential")}
          {pickerCode ? ` (${pickerCode})` : null}
        </p>
      ) : null}
    </>
  );
}

/**
 * iOS: Sign in with Apple through the system sheet, first and as prominent as the other way in
 * (App Review 4.8). An address that already has a password account asks for that password once.
 */
function NativeApple({ disabled }: { disabled: boolean }) {
  const { t, i18n } = useTranslation();
  const apple = useAppleLogin();
  const [credential, setCredential] = useState<Awaited<ReturnType<typeof nativeAppleCredential>> | null>(null);
  const [password, setPassword] = useState("");
  const [sheetFailed, setSheetFailed] = useState(false);
  const linking =
    isAuthError(apple.error, "apple_link_password_required") ||
    (credential !== null && password !== "" && apple.isPending);
  const context = () => ({
    locale: APP_LOCALES.find((candidate) => candidate === i18n.language),
    region: detectBrowserRegion(),
    time_zone: detectBrowserTimeZone(),
  });
  const start = async () => {
    setSheetFailed(false);
    apple.reset();
    setPassword("");
    try {
      const next = await nativeAppleCredential();
      setCredential(next);
      apple.mutate({ ...next, ...context() });
    } catch (failure) {
      if (!appleCanceled(failure)) setSheetFailed(true);
    }
  };
  const link = (e: React.FormEvent) => {
    e.preventDefault();
    if (!credential || password.length < 8) return;
    apple.mutate({ ...credential, password, ...context() });
  };
  const busy = disabled || apple.isPending;
  return (
    <>
      <AppleButton className={styles.apple} label={t("auth.apple")} onClick={() => void start()} disabled={busy} />
      {linking ? (
        <form className={styles.link} onSubmit={link}>
          <p>{t("auth.appleLinkHint")}</p>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-label={t("auth.password")}
          />
          <button type="submit" disabled={busy || password.length < 8}>
            {t("auth.appleLinkSubmit")}
          </button>
        </form>
      ) : null}
      {apple.error && !isAuthError(apple.error, "apple_link_password_required") ? (
        <p role="alert">{authErrorText(t, apple.error)}</p>
      ) : null}
      {sheetFailed ? <p role="alert">{t("auth.err.invalid_apple_credential")}</p> : null}
    </>
  );
}

export function NativeConnectPage() {
  const { t } = useTranslation();
  const { data: user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const params = new URLSearchParams(window.location.search);
  const challenge = params.get("challenge"),
    state = params.get("state");
  const valid = /^[a-f0-9]{64}$/.test(challenge ?? "") && /^[a-f0-9-]{36}$/.test(state ?? "");
  const connect = async () => {
    setBusy(true);
    setError(false);
    try {
      const { url } = await api.post<{ url: string }>("/auth/native/authorize", { challenge, state });
      window.location.assign(url);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className={styles.page}>
      <section className={styles.card}>
        <span className={styles.brand}>eutimea</span>
        <h1>{t("native.connectTitle")}</h1>
        <p>{t("native.connectLead")}</p>
        <strong>{user?.email ?? user?.display_name}</strong>
        <button type="button" disabled={!valid || busy} onClick={() => void connect()}>
          {t("native.connect")}
        </button>
        {(!valid || error) && <p role="alert">{t("native.error")}</p>}
        <a href={NATIVE_AUTH_CANCEL_URL}>{t("common.cancel")}</a>
      </section>
    </main>
  );
}

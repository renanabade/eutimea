import { ReformNotice } from "@/features/today/ReformNotice";
import { WelcomeTour } from "@/features/today/WelcomeTour";
import { useEffect, useRef, useState } from "react";
import { useIsMutating } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { SUGGESTION_MAX_LENGTH } from "@shared/limits";
import { canUseTheme } from "@shared/themes";
import { useUIStore } from "@/lib/store";
import {
  useAuth,
  useLogout,
  useUpdateMe,
  useChangePassword,
  useLogoutOthers,
  useDeleteAccount,
  useVerifyRequest,
  useExportData,
} from "@/lib/auth";
import { useSendSuggestion } from "@/lib/suggestions";
import { useBillingStatus } from "@/lib/assistant";
import { isNativeApp } from "@/lib/native";
import { ApiError } from "@/lib/api";
import { rewrapForPasswordChange } from "@/lib/crypto/session";
import { sessionEpoch } from "@/lib/sessionEpoch";
import { PasswordStrength } from "@/features/auth/PasswordStrength";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { settingsReformText } from "@/i18n/settingsReform";
import { NativeNotificationSetup } from "./NativeNotificationSetup";
import { DailyReminderSetting } from "./DailyReminderSetting";
import { SupportSection } from "./SupportSection";
import { AvatarPicker } from "./AvatarPicker";
import { UserAvatar } from "@/components/UserAvatar";
import { SettingsPreferences } from "./SettingsPreferences";
import { SettingsFeedback } from "./SettingsFeedback";
import { SettingsCalendars } from "./SettingsCalendars";
import { PremiumCard } from "@/features/premium/PremiumCard";
import { SettingsPlan, SettingsPlanSummary, SettingsPremiumOffer } from "./SettingsPlan";
import { ThemePreview } from "./ThemePreview";
import { readThemeIntent, writeThemeIntent } from "./themeIntent";
import styles from "./settings.module.css";
import { LegalLink } from "@/components/LegalLink";

// Beta suggestion channel: the text is user DATA and goes verbatim to the server (never t()). Confirmation clears
// the field; an error keeps the content so the person can resend.
function SuggestionSection() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const send = useSendSuggestion();

  const canSend = text.trim().length > 0 && !send.isPending;

  const handleSend = () => {
    const body = text.trim();
    if (body.length === 0 || send.isPending) return;
    send.mutate({ text: body }, { onSuccess: () => setText("") });
  };

  // When typing resumes, the previous response no longer describes the field's current state.
  const handleChange = (v: string) => {
    setText(v);
    if (send.isSuccess || send.isError) send.reset();
  };

  const errorKey =
    send.error instanceof ApiError && send.error.message === "daily_limit" ? "suggest.limit" : "suggest.error";

  return (
    <div className="eut-settings-suggestion" id="settings-suggestions">
      {/* Collapsed by default: an always-open textarea became dead height on a settings screen. */}
      {!open ? (
        <div className="eut-settings-row">
          <div className="key">
            <span className="name">{t("suggest.title")}</span>
            <span className="hint">{t("suggest.lead")}</span>
          </div>
          <button type="button" className="eut-btn-outline" onClick={() => setOpen(true)}>
            {t("suggest.open")}
          </button>
        </div>
      ) : (
        <>
          <p className="eut-suggest-lead">{t("suggest.lead")}</p>
          <textarea
            className="eut-suggest-input"
            value={text}
            onChange={(e) => handleChange(e.target.value)}
            placeholder={t("suggest.placeholder")}
            maxLength={SUGGESTION_MAX_LENGTH}
            rows={4}
            autoFocus
            aria-label={t("suggest.title")}
          />
          <div className="eut-suggest-foot">
            <span
              className="eut-suggest-status"
              data-state={send.isSuccess ? "ok" : send.isError ? "err" : undefined}
              role="status"
              aria-live="polite"
            >
              {send.isSuccess && t("suggest.sent")}
              {send.isError && t(errorKey)}
            </span>
            <button type="button" className="eut-btn-solid" onClick={handleSend} disabled={!canSend}>
              {send.isPending ? t("suggest.sending") : t("suggest.send")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// Account: e-mail is the primary identity; the name is editable inline and can go back to null.
export function AccountSection() {
  const { t, i18n } = useTranslation();
  const copy = settingsReformText(i18n.language);
  const { data: user } = useAuth();
  const updateMe = useUpdateMe();
  const verify = useVerifyRequest();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const busy = useIsMutating({ mutationKey: ["account-preferences"] }) > 0;
  const trigger = useRef<HTMLButtonElement>(null);
  const finishEdit = () => {
    setEditing(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };

  const startEdit = () => {
    updateMe.reset();
    setName(user?.display_name ?? "");
    setEditing(true);
  };
  const save = () => {
    if (busy) return;
    const v = name.trim();
    // empty goes back to null; we never persist an empty string just to represent absence.
    updateMe.mutate({ display_name: v || null }, { onSuccess: finishEdit });
  };

  return (
    <div className="eut-settings-section" id="settings-account">
      <div className="eut-settings-head">
        <h2 className="label">{copy.account}</h2>
      </div>

      <AvatarPicker />

      <div className="eut-settings-row">
        {editing ? (
          <div className="eut-account-edit">
            <input
              className="eut-account-input"
              value={name}
              maxLength={80}
              autoFocus
              placeholder={t("settings.namePlaceholder")}
              aria-label={t("settings.name")}
              disabled={busy}
              onChange={(e) => {
                setName(e.target.value);
                updateMe.reset();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  save();
                }
                if (e.key === "Escape" && !busy) finishEdit();
              }}
            />
            <div className="eut-account-actions">
              <button type="button" className="eut-btn-solid" onClick={save} disabled={busy}>
                {t("common.save")}
              </button>
              <button type="button" className="eut-btn-outline" onClick={finishEdit} disabled={busy}>
                {t("common.cancel")}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="key">
              <span className="name">{t("settings.name")}</span>
              <span className="hint">{user?.display_name || t("settings.noName")}</span>
            </div>
            <button ref={trigger} type="button" className="eut-btn-outline" onClick={startEdit}>
              {t("settings.editName")}
            </button>
          </>
        )}
      </div>
      <SettingsFeedback state={updateMe} />
      {user?.email && (
        <div className="eut-settings-row">
          <div className="key">
            <span className="name">{t("auth.email")}</span>
            <span className="hint">{user.email}</span>
          </div>
        </div>
      )}

      {/* Calm, non-blocking invitation; in dev without the EMAIL binding, resending still exercises the route. */}
      {user && user.email && !user.email_verified ? (
        <div className="eut-settings-row">
          <div className="key">
            <span className="name">{t("settings.verify.pending")}</span>
            <span className="hint">
              {verify.isSuccess
                ? t("settings.verify.sent")
                : verify.isError
                  ? t("settings.verify.error")
                  : t("settings.verify.pendingHint")}
            </span>
          </div>
          <button
            type="button"
            className="eut-btn-outline"
            onClick={() => verify.mutate()}
            disabled={verify.isPending || verify.isSuccess}
          >
            {verify.isPending ? t("settings.verify.sending") : t("settings.verify.resend")}
          </button>
        </div>
      ) : null}

      {user?.has_password ? <SecuritySection /> : <p className="eut-settings-note">{copy.passwordless}</p>}
    </div>
  );
}

// Security: changing the password requires the current one and keeps the form collapsed until an explicit action.
function SecuritySection() {
  const { t } = useTranslation();
  const change = useChangePassword();
  const others = useLogoutOthers();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [preparing, setPreparing] = useState(false);
  const [prepareError, setPrepareError] = useState(false);
  const sending = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);

  const close = () => {
    if (sending.current) return;
    setOpen(false);
    setCurrent("");
    setNext("");
    setPrepareError(false);
    change.reset();
    requestAnimationFrame(() => trigger.current?.focus());
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending.current) return;
    sending.current = true;
    setPreparing(true);
    setPrepareError(false);
    const epoch = sessionEpoch();
    // Encryption (CHECKLIST_CIFRA PR1): if the key session is unlocked, re-wraps the master key with the NEW
    // password and sends `mk_wrapped_pw` in the SAME request. Without this, a new password + old envelope would
    // make the encrypted content unrecoverable. `null` means there is no open key: an account without a key follows
    // the common flow; an account with a locked key is refused by the worker with `422 keys_rewrap_required` until
    // the person unlocks it.
    try {
      const rewrapped = await rewrapForPasswordChange(next);
      if (epoch !== sessionEpoch()) return;
      await change.mutateAsync({ current_password: current, new_password: next, ...(rewrapped ?? {}) });
      setCurrent("");
      setNext("");
      setOpen(false);
      requestAnimationFrame(() => trigger.current?.focus());
    } catch {
      setPrepareError(true);
    } finally {
      sending.current = false;
      setPreparing(false);
    }
  };

  const errKey =
    change.error instanceof ApiError && change.error.message === "wrong_password"
      ? "settings.password.wrong"
      : change.error instanceof ApiError && change.error.message === "weak_password"
        ? "auth.err.weak_password"
        : "settings.password.error";

  return (
    <div id="settings-security">
      {open ? (
        <form className="eut-account-form" onSubmit={submit}>
          <input
            className="eut-account-input"
            type="password"
            autoComplete="current-password"
            autoFocus
            required
            placeholder={t("settings.password.current")}
            aria-label={t("settings.password.current")}
            value={current}
            disabled={preparing}
            onChange={(e) => setCurrent(e.target.value)}
          />
          <input
            className="eut-account-input"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            placeholder={t("settings.password.new")}
            aria-label={t("settings.password.new")}
            value={next}
            disabled={preparing}
            onChange={(e) => setNext(e.target.value)}
          />
          <PasswordStrength password={next} />
          {change.error || prepareError ? (
            <p role="alert" className="eut-account-err">
              {t(errKey)}
            </p>
          ) : null}
          <div className="eut-account-actions">
            <button type="submit" className="eut-btn-solid" disabled={preparing}>
              {preparing ? t("common.loading") : t("settings.password.submit")}
            </button>
            <button type="button" className="eut-btn-outline" onClick={close} disabled={preparing}>
              {t("common.cancel")}
            </button>
          </div>
        </form>
      ) : (
        <div className="eut-settings-row">
          <div className="key">
            <span className="name">{t("settings.password.title")}</span>
            {change.isSuccess ? (
              <span className="hint" role="status">
                {t("settings.password.saved")}
              </span>
            ) : null}
          </div>
          <button ref={trigger} type="button" className="eut-btn-outline" onClick={() => setOpen(true)}>
            {t("settings.password.change")}
          </button>
        </div>
      )}
      <div className="eut-settings-row">
        <div className="key">
          <span className="name">{t("settings.sessions.title")}</span>
          <span className="hint" role="status">
            {others.isSuccess
              ? t("settings.sessions.done")
              : others.isError
                ? t("settings.sessions.error")
                : t("settings.sessions.hint")}
          </span>
        </div>
        <button type="button" className="eut-btn-outline" disabled={others.isPending} onClick={() => others.mutate()}>
          {others.isPending ? t("common.loading") : t("settings.sessions.action")}
        </button>
      </div>
    </div>
  );
}

// Your data (LGPD): exports everything as JSON. Deletion is a separate flow, with reauthentication.
function DataSection() {
  const { t, i18n } = useTranslation();
  const copy = settingsReformText(i18n.language);
  const { data: user } = useAuth();
  const updateMe = useUpdateMe();
  const logout = useLogout();
  const exportData = useExportData();
  const busy = useIsMutating({ mutationKey: ["account-preferences"] }) > 0;

  return (
    <div className="eut-settings-section" id="settings-data">
      <ReformNotice inline />
      <div className="eut-settings-head">
        <h2 className="label">{copy.privacy}</h2>
      </div>

      {/* The contracts accepted at sign-up must remain accessible from inside the product. */}
      <div className="eut-settings-row">
        <div className="key">
          <span className="name">{t("welcome.exportData")}</span>
          <span className="hint">{t("welcome.exportHint")}</span>
        </div>
        <button
          type="button"
          className="eut-btn-outline"
          disabled={exportData.isPending}
          onClick={() => exportData.mutate()}
        >
          {t(exportData.isPending ? "common.loading" : "welcome.exportDownload")}
        </button>
      </div>
      {exportData.isError && (
        <p className="eut-account-err" role="alert">
          {t("welcome.exportError")}
        </p>
      )}
      {exportData.isSuccess && (
        <p className="eut-settings-note" role="status">
          {copy.exportDone}
        </p>
      )}
      <div className="eut-settings-row">
        <div className="key">
          <span className="name">{t("settings.legal")}</span>
          <span className="hint">{t("settings.legalHint")}</span>
        </div>
        <span className="eut-account-actions">
          <LegalLink className="eut-btn-outline" page="privacy">
            {t("footer.privacy")}
          </LegalLink>
          <LegalLink className="eut-btn-outline" page="terms">
            {t("footer.terms")}
          </LegalLink>
        </span>
      </div>

      <div className="eut-settings-row">
        <div className="key">
          <span className="name" id="settings-metrics-label">
            {copy.metrics}
          </span>
          <span className="hint" id="settings-metrics-hint">
            {copy.metricsHint}
          </span>
        </div>
        <button
          type="button"
          className="eut-btn-outline"
          role="switch"
          aria-labelledby="settings-metrics-label"
          aria-describedby="settings-metrics-hint"
          aria-checked={user?.product_metrics_enabled !== false}
          disabled={!user || busy}
          onClick={() => updateMe.mutate({ product_metrics_enabled: user?.product_metrics_enabled === false })}
        >
          {user?.product_metrics_enabled === false ? t("settings.disabled") : t("settings.enabled")}
        </button>
      </div>
      <SettingsFeedback state={updateMe} />

      <div className="eut-settings-row eut-settings-session">
        <div className="key">
          <span className="name">{t("settings.session")}</span>
        </div>
        <button type="button" className="eut-btn-outline" onClick={() => logout.mutate()} disabled={logout.isPending}>
          {t("settings.logout")}
        </button>
      </div>

      <DeleteAccountFlow />
    </div>
  );
}

// Irreversible: reauthenticates before the DELETE cascade. A stolen cookie must not be enough.
function DeleteAccountFlow() {
  const { t } = useTranslation();
  const { data: user } = useAuth();
  const billing = useBillingStatus();
  const del = useDeleteAccount();
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState("");

  const close = () => {
    setOpen(false);
    setPw("");
    del.reset();
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (del.isPending || !pw) return;
    del.mutate(pw);
  };
  const errKey =
    del.error instanceof ApiError && del.error.message === "wrong_password"
      ? "settings.password.wrong"
      : del.error instanceof ApiError && del.error.message === "billing_cancellation_failed"
        ? "settings.deleteBillingError"
        : "settings.deleteError";
  const store = billing.data?.provider === "app_store" || billing.data?.provider === "play_store";
  const billingNotice = t(
    store ? "settings.deleteBillingStore" : billing.data ? "settings.deleteBillingWeb" : "settings.deleteBilling",
  );
  const manageStore = async () => {
    const url =
      billing.data?.provider === "app_store"
        ? "https://apps.apple.com/account/subscriptions"
        : "https://play.google.com/store/account/subscriptions";
    if (isNativeApp()) {
      const { Browser } = await import("@capacitor/browser");
      await Browser.open({ url });
    } else window.open(url, "_blank", "noopener,noreferrer");
  };
  const storeLink = store && (
    <button className="eut-btn-outline" type="button" onClick={() => void manageStore()}>
      {t("settings.plan.storeManage")}
    </button>
  );

  if (user && !user.has_password) {
    return (
      <div className="eut-settings-row">
        <div className="key">
          <span className="name">{t("settings.delete")}</span>
          <span className="hint">
            {t("settings.deleteHint")} {billingNotice} {storeLink}
          </span>
        </div>
        <ConfirmDelete
          onConfirm={() => del.mutate(undefined)}
          label={t("settings.delete")}
          triggerLabel={t("settings.deleteAction")}
          question={`${t("settings.deleteConfirm")} ${billingNotice}`}
          confirmLabel={t("settings.deleteConfirmYes")}
        />
        {del.error && <p role="alert">{t(errKey)}</p>}
      </div>
    );
  }

  if (open) {
    return (
      <form className="eut-account-form" onSubmit={submit}>
        <p className="eut-account-note">{t("settings.deletePasswordPrompt")}</p>
        <p className="eut-account-note">{billingNotice}</p>
        {storeLink}
        <input
          className="eut-account-input"
          type="password"
          autoComplete="current-password"
          autoFocus
          required
          placeholder={t("settings.password.current")}
          aria-label={t("settings.password.current")}
          value={pw}
          onChange={(e) => setPw(e.target.value)}
        />
        {del.error ? <p className="eut-account-err">{t(errKey)}</p> : null}
        <div className="eut-account-actions">
          <button type="submit" className="eut-cd-yes danger" disabled={del.isPending || !pw}>
            {del.isPending ? t("common.loading") : t("settings.deleteConfirmYes")}
          </button>
          <button type="button" className="eut-btn-outline" onClick={close}>
            {t("common.cancel")}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="eut-settings-row">
      <div className="key">
        <span className="name">{t("settings.delete")}</span>
        <span className="hint">
          {t("settings.deleteHint")} {billingNotice} {storeLink}
        </span>
      </div>
      {/* Calm textual trigger; the danger confirmation only appears after explicit intent. */}
      <button type="button" className="eut-btn-outline" onClick={() => setOpen(true)}>
        {t("settings.deleteAction")}
      </button>
    </div>
  );
}

export function SettingsPage() {
  const { data: user } = useAuth();
  return <SettingsContent key={user?.id} />;
}

function SettingsContent() {
  const { t, i18n } = useTranslation();
  const copy = settingsReformText(i18n.language);
  const { data: user } = useAuth();
  const colorMode = useUIStore((s) => s.colorMode);
  const [previewing, setPreviewing] = useState<string | null>(null);
  // `?plan=annual|monthly` (landing showcase): opens the plan already on the chosen cycle.
  const [planParam] = useState(() => {
    const value = new URLSearchParams(window.location.search).get("plan");
    return value === "annual" || value === "monthly" ? (value as "annual" | "monthly") : null;
  });
  const [premiumOpen, setPremiumOpen] = useState(!!planParam);
  const [returnTheme, setReturnTheme] = useState<string | null>(() => (user ? readThemeIntent(user.id) : null));
  const [checkoutReturn] = useState(() => new URLSearchParams(window.location.search).get("checkout"));
  const billing = useBillingStatus();
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current || !returnTheme || !user) return;
    if (
      checkoutReturn === "cancel" ||
      (checkoutReturn === "success" && !billing.isFetching && !billing.isError && billing.data?.features.themes)
    ) {
      resumed.current = true;
      setPreviewing(returnTheme);
    }
  }, [checkoutReturn, returnTheme, user, billing.isFetching, billing.isError, billing.data]);
  useEffect(() => {
    if (!planParam) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("plan");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, [planParam]);
  const closePreview = () => {
    setPreviewing(null);
    setReturnTheme(null);
    if (user) writeThemeIntent(user.id, null);
  };
  const previewAvailable =
    previewing &&
    canUseTheme(previewing, {
      claims: user?.theme_claims ?? [],
      premiumThemes: billing.data?.features.themes ?? false,
    });
  const lostTheme = useUIStore((s) => s.themeLost);
  const dismissLost = () => useUIStore.getState().setThemeLost(null);

  return (
    <section className={`${styles.page} eut-settings`}>
      <header className="eut-settings-header">
        <div>
          <h1 className="eut-settings-title eut-type-section-title">{t("settings.title")}</h1>
        </div>
        <div className="eut-settings-identity">
          <a href="#settings-account">
            <UserAvatar avatar={user?.avatar} name={user?.display_name} size="xs" />
            <span>{user?.display_name || t("settings.account")}</span>
          </a>
          <SettingsPlanSummary />
        </div>
      </header>
      {lostTheme && (
        <p className="eut-settings-note is-topo" role="status">
          {t("settings.theme.lostNote", { theme: t(`settings.theme.${lostTheme}`) })}{" "}
          <button type="button" className="eut-settings-note-x" onClick={dismissLost}>
            {t("settings.theme.lostDismiss")}
          </button>
        </p>
      )}
      <div className="eut-settings-content">
        <PremiumCard />
        <SettingsPreferences key={user?.id} onPreview={setPreviewing} />
        <SettingsCalendars />
        <AccountSection />
        <SettingsPlan onOpenPremium={() => setPremiumOpen(true)} />
        <DataSection />
        <section className="eut-settings-section" id="settings-help" aria-labelledby="settings-help-title">
          <div className="eut-settings-head">
            <h2 className="label" id="settings-help-title">
              {copy.help}
            </h2>
          </div>
          <div className="eut-settings-row">
            <div className="key">
              <span className="name">{t("tour.title")}</span>
              <span className="hint">{t("tour.hint")}</span>
            </div>
            <WelcomeTour />
          </div>
          <SupportSection />
          <SuggestionSection />
        </section>
        <div id="settings-notifications">
          {isNativeApp() && <NativeNotificationSetup />}
          <DailyReminderSetting />
        </div>
      </div>
      {previewing && (
        <ThemePreview
          theme={previewing}
          mode={colorMode}
          claimed={user?.theme_claims.includes(previewing) ?? false}
          onClose={closePreview}
          onSubscribe={
            previewAvailable
              ? undefined
              : () => {
                  setReturnTheme(previewing);
                  if (user) writeThemeIntent(user.id, previewing);
                  flushSync(() => setPreviewing(null));
                  setPremiumOpen(true);
                }
          }
        />
      )}
      {premiumOpen && (
        <SettingsPremiumOffer
          initialCycle={planParam ?? "annual"}
          onClose={() => {
            flushSync(() => setPremiumOpen(false));
            if (returnTheme) {
              setPreviewing(returnTheme);
              setReturnTheme(null);
            }
          }}
        />
      )}
    </section>
  );
}

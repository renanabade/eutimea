import { useState } from "react";
import { useIsMutating } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { ColorMode, Locale } from "@shared/types";
import { CURRENCY_CODES, type Currency, type UpdateMe } from "@shared/schemas";
import { useAuth, useUpdateMe } from "@/lib/auth";
import { usePremium } from "@/lib/assistant";
import { clearLocalePending, markLocalePending } from "@/lib/syncPrefs";
import { LocaleStatus } from "@/components/LocaleStatus";
import { useUIStore } from "@/lib/store";
import { isPremiumTheme } from "@shared/themes";
import { THEMES, themeSwatch, resolveMode } from "@/theme/applyTheme";
import { Select } from "@/components/Select";
import { accountWeekStart } from "@shared/weekStart";
import { detectBrowserTimeZone } from "@/lib/region";
import { isValidTimeZone } from "@shared/region";
import { settingsReformText } from "@/i18n/settingsReform";
import { SettingsFeedback } from "./SettingsFeedback";
import { readThemeIntent } from "./themeIntent";
import gallery from "./theme-gallery.module.css";
import { ThemePicker } from "./ThemePicker";

const languages = [
  { value: "pt", label: "Português" },
  { value: "en", label: "English" },
  { value: "es", label: "Español" },
  { value: "fr", label: "Français" },
  { value: "it", label: "Italiano" },
  { value: "de", label: "Deutsch" },
];
function currencyLabel(code: string, locale: string) {
  try {
    return `${code} · ${new Intl.DisplayNames([locale], { type: "currency" }).of(code) ?? code}`;
  } catch {
    return code;
  }
}

/** Day name in the interface language (0=Sunday, 1=Monday), capitalized. */
function weekdayName(day: number, locale: string) {
  const name = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2026, 0, 4 + day)),
  );
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
}

/** The runtime's IANA time zones, with the account's and the device's guaranteed in the list. */
function timeZoneOptions(...extra: (string | undefined)[]) {
  let zones: string[] = [];
  try {
    zones =
      (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    zones = [];
  }
  const all = [...new Set([...extra.filter((zone): zone is string => !!zone), ...zones])].sort();
  return all.map((value) => ({ value, label: value.replace(/_/g, " ") }));
}

export function SettingsPreferences({ onPreview }: { onPreview: (theme: string) => void }) {
  const { t, i18n } = useTranslation();
  const copy = settingsReformText(i18n.language);
  const { data: user } = useAuth();
  const update = useUpdateMe();
  const busy = useIsMutating({ mutationKey: ["account-preferences"] }) > 0;
  const premium = usePremium();
  const theme = useUIStore((s) => s.theme);
  const mode = useUIStore((s) => s.colorMode);
  const locale = useUIStore((s) => s.locale);
  const [catalogue, setCatalogue] = useState(() => !!user && !!readThemeIntent(user.id));
  const [field, setField] = useState("");
  const claims = user?.theme_claims ?? [];
  const swatch = themeSwatch(THEMES.find((id) => id === theme) ?? "tinta", resolveMode(mode));
  const save = (key: string, body: UpdateMe) => {
    if (busy || !user) return;
    setField(key);
    update.mutate(body, {
      onSuccess: ({ user: confirmed }) => {
        const store = useUIStore.getState();
        // The language does not come back from here: it was already applied on this device before sending, and a
        // response from an earlier request must not override a newer choice.
        store.setTheme(confirmed.theme);
        store.setColorMode(confirmed.color_mode);
        if (body.locale) clearLocalePending(confirmed.locale);
        if (body.theme) store.setThemeLost(null);
      },
    });
    // Failure to save the language to the account: the language stays applied here and `eut:locale-pending`
    // remains, so the next boot resends it (useSyncPreferences).
  };
  /**
   * Applies the language on this device and only after the catalog loads marks it pending and saves to the account.
   * A catalog that fails does not go to the account: LocaleStatus offers a retry.
   */
  const chooseLanguage = (next: Locale) => {
    if (busy || !user) return;
    void useUIStore
      .getState()
      .setLocale(next)
      .then((applied) => {
        if (!applied) return;
        markLocalePending(next);
        save("locale", { locale: next });
      });
  };
  const feedback = (key: string) => (field === key ? <SettingsFeedback state={update} /> : null);
  const disabled = busy || !user;
  const deviceZone = detectBrowserTimeZone();
  const accountZone = user?.time_zone && isValidTimeZone(user.time_zone) ? user.time_zone : deviceZone;

  return (
    <section className="eut-settings-section" id="settings-preferences" aria-labelledby="preferences-title">
      <div className="eut-settings-head">
        <h2 className="label" id="preferences-title">
          {copy.preferences}
        </h2>
      </div>
      <div className="eut-settings-row" id="settings-appearance">
        <div className="key">
          <span className="name">{t("settings.appearance")}</span>
          <span className="eut-settings-current-theme">
            <span className={gallery.dots} aria-hidden="true">
              {[swatch.accent, swatch.a, swatch.b].map((color, i) => (
                <i key={i} style={{ backgroundColor: color }} />
              ))}
            </span>
            {t(`settings.theme.${theme}`)}
          </span>
        </div>
        <button
          className="eut-btn-outline"
          type="button"
          aria-expanded={catalogue}
          aria-controls="settings-theme-catalogue"
          onClick={() => setCatalogue(!catalogue)}
        >
          {catalogue ? copy.hideThemes : copy.viewThemes}
        </button>
      </div>
      {catalogue && (
        <div className="eut-settings-theme-catalogue" id="settings-theme-catalogue">
          {claims.some(isPremiumTheme) && <p className="eut-settings-note">{t("settings.theme.claimNote")}</p>}
          <ThemePicker
            value={theme}
            onChange={(v) => save("theme", { theme: v })}
            mode={resolveMode(mode)}
            claims={claims}
            premiumThemes={premium.themes}
            onLocked={onPreview}
            disabled={disabled || premium.loading}
          />
          {feedback("theme")}
        </div>
      )}
      <div className="eut-settings-row">
        <div className="key">
          <span className="name" id="mode-label">
            {t("settings.mode")}
          </span>
        </div>
        <div className="eut-settings-control eut-settings-mode-control">
          <div className="eut-seg" role="radiogroup" aria-labelledby="mode-label" aria-busy={busy}>
            {(["light", "dark", "auto"] as ColorMode[]).map((value, index, choices) => (
              <button
                key={value}
                type="button"
                role="radio"
                className="eut-seg-btn"
                data-active={mode === value ? "1" : undefined}
                aria-checked={mode === value}
                tabIndex={mode === value ? 0 : -1}
                aria-disabled={disabled}
                onClick={() => save("mode", { color_mode: value })}
                onKeyDown={(event) => {
                  if (disabled) return;
                  let target = index;
                  if (event.key === "ArrowRight" || event.key === "ArrowDown") target = (index + 1) % choices.length;
                  else if (event.key === "ArrowLeft" || event.key === "ArrowUp")
                    target = (index + choices.length - 1) % choices.length;
                  else if (event.key === "Home") target = 0;
                  else if (event.key === "End") target = choices.length - 1;
                  else return;
                  event.preventDefault();
                  (event.currentTarget.parentElement?.children[target] as HTMLButtonElement)?.focus();
                  save("mode", { color_mode: choices[target] });
                }}
              >
                {t(`settings.mode.${value}`)}
              </button>
            ))}
          </div>
          {feedback("mode")}
        </div>
      </div>
      <div className="eut-settings-row" id="settings-language">
        <div className="key">
          <span className="name">{t("settings.language")}</span>
        </div>
        <div className="eut-settings-control">
          <Select
            ariaLabel={t("settings.language")}
            value={locale}
            options={languages}
            disabled={disabled}
            onChange={(value) => chooseLanguage(value as Locale)}
          />
          {feedback("locale")}
          <LocaleStatus onRetry={chooseLanguage} />
        </div>
      </div>
      <div className="eut-settings-row">
        <div className="key">
          <span className="name">{t("settings.currency")}</span>
        </div>
        <div className="eut-settings-control">
          <Select
            ariaLabel={t("settings.currency")}
            value={user?.currency ?? "BRL"}
            options={CURRENCY_CODES.map((value) => ({ value, label: currencyLabel(value, i18n.language) }))}
            disabled={disabled}
            onChange={(value) => save("currency", { currency: value as Currency })}
          />
          {feedback("currency")}
        </div>
      </div>
      <div className="eut-settings-row">
        <div className="key">
          <span className="name">{t("settings.weekStart")}</span>
        </div>
        <div className="eut-settings-control">
          <Select
            ariaLabel={t("settings.weekStart")}
            value={user?.week_start === 0 || user?.week_start === 1 ? String(user.week_start) : "auto"}
            options={[
              {
                value: "auto",
                label: t("settings.weekStartAuto", {
                  day: weekdayName(
                    accountWeekStart(user ? { locale: user.locale, region: user.region } : null, i18n.language),
                    i18n.language,
                  ),
                }),
              },
              { value: "0", label: weekdayName(0, i18n.language) },
              { value: "1", label: weekdayName(1, i18n.language) },
            ]}
            disabled={disabled}
            onChange={(value) => save("week_start", { week_start: value === "auto" ? null : Number(value) })}
          />
          {feedback("week_start")}
        </div>
      </div>
      <div className="eut-settings-row" id="settings-time-zone">
        <div className="key">
          <span className="name">{t("settings.timeZone")}</span>
          <span className="hint">{t("settings.timeZoneHint")}</span>
          {deviceZone && accountZone && deviceZone !== accountZone && (
            <span className="hint">{t("settings.timeZoneDevice", { zone: deviceZone })}</span>
          )}
        </div>
        <div className="eut-settings-control">
          <Select
            ariaLabel={t("settings.timeZone")}
            value={accountZone ?? ""}
            placeholder={t("settings.timeZone")}
            options={timeZoneOptions(accountZone, deviceZone)}
            disabled={disabled}
            onChange={(value) => {
              if (value && value !== accountZone) save("time_zone", { time_zone: value });
            }}
          />
          {feedback("time_zone")}
        </div>
      </div>
      <details className="eut-settings-details">
        <summary>
          <span className="key">
            <span className="name">{copy.rhythm}</span>
          </span>
        </summary>
        <div className="eut-settings-details-content">
          {(
            [
              ["rhythm_progress_hidden", "settings.rhythmProgress"],
              ["rhythm_celebrations_hidden", "settings.rhythmCelebrations"],
              ["friends_hidden", "settings.friendsShare"],
            ] as const
          ).map(([key, label]) => {
            return (
              <div className="eut-settings-row" key={key}>
                <div className="key">
                  <span className="name" id={`${key}-label`}>
                    {t(label)}
                  </span>
                  <span className="hint" id={`${key}-hint`}>
                    {t(`${label}Hint`)}
                  </span>
                </div>
                <div className="eut-settings-control">
                  <button
                    className="eut-btn-outline"
                    type="button"
                    role="switch"
                    aria-labelledby={`${key}-label`}
                    aria-describedby={`${key}-hint`}
                    aria-checked={!user?.[key]}
                    disabled={disabled}
                    onClick={() => save(key, { [key]: !user?.[key] })}
                  >
                    {t(user?.[key] ? "settings.disabled" : "settings.enabled")}
                  </button>
                  {feedback(key)}
                </div>
              </div>
            );
          })}
        </div>
      </details>
    </section>
  );
}

import { useTranslation } from "react-i18next";
import { canUseTheme, isPremiumTheme } from "@shared/themes";
import { THEMES, themeSwatch } from "@/theme/applyTheme";
import gallery from "./theme-gallery.module.css";

export function ThemePicker({
  value,
  onChange,
  mode,
  claims,
  premiumThemes,
  onLocked,
  disabled,
}: {
  disabled: boolean;
  value: string;
  onChange: (v: string) => void;
  mode: "light" | "dark";
  claims: string[];
  premiumThemes: boolean;
  onLocked: (theme: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={gallery.gallery} role="group" aria-label={t("settings.theme")}>
      {THEMES.map((th) => {
        const swatch = themeSwatch(th, mode);
        const premium = isPremiumTheme(th);
        const legado = premium && claims.includes(th);
        const liberado = canUseTheme(th, { claims, premiumThemes });
        return (
          <button
            key={th}
            type="button"
            disabled={disabled}
            aria-pressed={value === th}
            aria-haspopup={liberado ? undefined : "dialog"}
            className={gallery.choice}
            data-active={value === th ? "1" : "0"}
            data-locked={liberado ? "0" : "1"}
            onClick={() => (liberado ? onChange(th) : onLocked(th))}
          >
            <span className={gallery.dots} aria-hidden="true">
              {[swatch.accent, swatch.a, swatch.b].map((color, index) => (
                <i key={index} style={{ backgroundColor: color }} />
              ))}
            </span>
            <span className={gallery.identity}>
              <span className={gallery.name}>{t(`settings.theme.${th}`)}</span>
              {value === th && (
                <span className={gallery.selected} aria-hidden="true">
                  ✓
                </span>
              )}
            </span>
            {/* The badge is information about an EXCEPTIONAL state, not a catalog tag. "Premium" only makes sense
               on what this account cannot use: paying users saw the same badge on everything and it read as a
               lock (seen on screen, 2026-09-03). "Yours forever" is the other exception, and it stays true even
               without a plan. */}
            {legado && <span className={gallery.badge}>{t("settings.theme.badge.yours")}</span>}
            {!liberado && <span className={gallery.badge}>{t("settings.theme.badge.premium")}</span>}
          </button>
        );
      })}
    </div>
  );
}

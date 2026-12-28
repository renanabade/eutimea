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
            {/* O selo é informação sobre um estado EXCEPCIONAL, não uma etiqueta de catálogo.
                "Premium" só faz sentido em cima do que esta conta não pode usar — quem paga via
                o mesmo selo em tudo e ele lia como cadeado (achado em tela, 2026-09-03). "Seu
                para sempre" é a outra exceção, e continua verdadeira mesmo sem plano. */}
            {legado && <span className={gallery.badge}>{t("settings.theme.badge.yours")}</span>}
            {!liberado && <span className={gallery.badge}>{t("settings.theme.badge.premium")}</span>}
          </button>
        );
      })}
    </div>
  );
}

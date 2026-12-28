// src/features/settings/ThemePreview.tsx — VER O TEMA ANTES DE ASSINAR.
//
// Um tema não se escolhe por três bolinhas de cor. Quem paga por Safira precisa ver Safira — e a
// alternativa antiga (aplicar e ver) é justamente o que não pode acontecer com tema bloqueado.
//
// COMO ISTO FUNCIONA, e por que não custou quase nada: os seletores de tokens.css são
// `[data-theme="x"][data-mode="y"]`, NÃO `:root[data-theme=...]`. Ou seja, qualquer elemento com
// esses dois atributos herda a paleta inteira do tema — accent, tons, cats, atmosfera, raio. A
// prévia é um pedaço real do app dentro de uma <div>, com os mesmos tokens que a tela verdadeira
// usaria. Nada de screenshot estático: captura envelhece em silêncio e passa a mentir sobre o
// produto, que é exatamente o defeito que a landing tem hoje.
//
// A prévia NÃO troca o tema da conta, NÃO grava claim e NÃO salva preferência. Ela só desenha.

import { BrandMark } from "@/components/BrandMark";
import { createPortal } from "react-dom";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ColorMode } from "@shared/types";
import { resolveMode, THEME_CREDITS, type ThemeId } from "@/theme/applyTheme";
import { useModalA11y } from "@/lib/useModalA11y";
import styles from "./theme-preview.module.css";

export function ThemePreview({
  theme,
  mode,
  claimed,
  onClose,
  onSubscribe,
  note,
  checkoutError = false,
}: {
  theme: string;
  mode: ColorMode;
  /** direito adquirido: a pessoa JÁ pode usar, então a prévia não pede nada — só mostra. */
  claimed: boolean;
  onClose: () => void;
  /** SEM esta função a prévia não vende nada: só mostra o tema e fecha. É assim que o onboarding
   *  a usa — lá o Premium tem um momento próprio, e mandar a pessoa pro checkout no meio da
   *  escolha de tema arrebentava a apresentação que vem depois (queixa do autor, 2026-09-04). */
  onSubscribe?: () => void;
  /** substitui a nota do rodapé quando quem chama tem algo mais certo a dizer ali. */
  note?: string;
  checkoutError?: boolean;
}) {
  const { t } = useTranslation();
  const ref = useModalA11y<HTMLDivElement>(onClose);
  const [resolvido, setPreviewMode] = useState(() => resolveMode(mode));
  const credit = THEME_CREDITS[theme as ThemeId];
  const nome = t(`settings.theme.${theme}`);

  return createPortal(
    <div
      className={`${styles.page} eut-tprev-back`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="eut-tprev" role="dialog" aria-modal="true" aria-label={nome} tabIndex={-1} ref={ref}>
        <header className="eut-tprev-head">
          <div>
            <span className="eut-tprev-kicker">
              {claimed ? t("settings.theme.preview.kickerYours") : t("settings.theme.preview.kicker")}
            </span>
            <h3 className="eut-tprev-title">{nome}</h3>
          </div>
          <button type="button" className="eut-tprev-close" onClick={onClose} aria-label={t("common.close")}>
            ×
          </button>
        </header>

        {/* O RECORTE REAL. Os dois data-* fazem a paleta inteira do tema descer por aqui. */}
        <div className={styles.modes} role="group" aria-label={t("settings.mode")}>
          {(["light", "dark"] as const).map((m) => (
            <button type="button" key={m} aria-pressed={resolvido === m} onClick={() => setPreviewMode(m)}>
              {t(`settings.mode.${m}`)}
            </button>
          ))}
        </div>
        <div className="eut-tprev-stage">
          <div className="eut-tprev-shot" data-theme={theme} data-mode={resolvido}>
            <div className="eut-tprev-atmo" aria-hidden="true" />
            <div className="eut-tprev-inner" aria-hidden="true">
              <div className="eut-tprev-nav">
                <span className="eut-tprev-brand">
                  <BrandMark />
                  <span>{t("app.wordmark")}</span>
                </span>
                <span className="eut-tprev-links">
                  <b>{t("nav.today")}</b>
                  <span>{t("nav.calendar")}</span>
                  <span>{t("nav.areas")}</span>
                </span>
              </div>
              <div className="eut-tprev-body">
                <span className="eut-tprev-date">{t("settings.theme.preview.day")}</span>
                <div className="eut-tprev-hero">{t("today.moment.tarde")}</div>
                <div className="eut-tprev-rhythm">
                  {(["manha", "tarde", "noite"] as const).map((m, i) => (
                    <div key={m} className="eut-tprev-col" data-current={i === 1 ? "1" : "0"}>
                      <span className="eut-tprev-label">{t(`today.period.${m}`)}</span>
                      <span className="eut-tprev-line" />
                      <span className="eut-tprev-line is-short" />
                    </div>
                  ))}
                </div>
                <div className="eut-tprev-cards">
                  {[1, 2, 3].map((n) => (
                    <div key={n} className="eut-tprev-card" style={{ ["--c" as string]: `var(--cat-${n})` }}>
                      <span className="eut-tprev-line is-tiny" />
                      <span className="eut-tprev-line" />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        {credit && (
          <p className={styles.credit}>
            {t("settings.theme.inspiredBy")}{" "}
            <a href={credit.url} target="_blank" rel="noreferrer">
              {credit.name}
            </a>{" "}
            ·{" "}
            <a href={credit.license} target="_blank" rel="noreferrer">
              MIT
            </a>
          </p>
        )}

        <footer className="eut-tprev-foot">
          <p className="eut-tprev-note">
            {claimed ? t("settings.theme.preview.yoursNote") : (note ?? t("settings.theme.preview.note"))}
          </p>
          <div className="eut-tprev-actions">
            <button type="button" className="eut-tprev-back-btn" onClick={onClose}>
              {t("settings.theme.preview.back")}
            </button>
            {!claimed && onSubscribe && (
              <button type="button" className="eut-tprev-cta" onClick={onSubscribe}>
                {t("settings.theme.preview.cta")}
              </button>
            )}
          </div>
          {checkoutError ? (
            <p className="assistant-checkout-error" role="alert">
              {t("assistant.checkout.error")}
            </p>
          ) : null}
        </footer>
      </div>
    </div>,
    document.body,
  );
}

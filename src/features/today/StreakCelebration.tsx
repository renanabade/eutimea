import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { AccountStreakResponse } from "@/lib/completion";
import { useOverlayPresence } from "@/lib/overlayPresence";
import { FIRST_WEEK, Flame, StreakWeek } from "./AccountStreak";
import styles from "./streakCelebration.module.css";

const SEEN_KEY = "eut:streak-cheer";

/** Já comemorou este dia neste aparelho? Sem armazenamento, comemora (e não repete na sessão). */
function seenToday(day: string): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === day;
  } catch {
    return false;
  }
}
function markSeen(day: string) {
  try {
    localStorage.setItem(SEEN_KEY, day);
  } catch {
    /* sem armazenamento: só esta sessão */
  }
}

/**
 * A tela da chama (Energia, 2026-11-28): na primeira marca que faz o dia contar, a chama cresce,
 * o número sobe de ontem para hoje e a semana aparece, uma vez por dia. Quem desligou as
 * comemorações em Ajustes não vê. Fecha no botão, no Esc ou tocando fora.
 */
export function StreakCelebration({ data, onClose }: { data: AccountStreakResponse; onClose: () => void }) {
  const { t } = useTranslation();
  const button = useRef<HTMLButtonElement>(null);
  // O número sobe de ontem para hoje, mas nunca a partir de zero: no primeiro dia já nasce em 1.
  const [shown, setShown] = useState(data.current > 1 ? data.current - 1 : data.current);
  // Enquanto a chama está na tela, avisos que podem esperar (novidades) não abrem por cima.
  useOverlayPresence(data.current >= 1 && data.today_credited);

  useEffect(() => {
    if (data.today) markSeen(data.today);
    button.current?.focus();
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => setShown(data.current), reduce ? 0 : 650);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, [data.current, data.today, onClose]);

  const firstWeek = data.best <= FIRST_WEEK && data.current <= FIRST_WEEK;
  const line = firstWeek
    ? t(data.current === 1 ? "today.account.weekGoalFirst" : "today.account.weekGoalDay", { day: data.current })
    : t("streakCheer.keep");

  // Guarda: sem dia contado não há o que comemorar ("sequência de 0 dia" nunca aparece).
  if (data.current < 1 || !data.today_credited) return null;

  // No body: dentro da página, o empilhamento do Hoje deixava a barra de baixo por cima.
  return createPortal(
    <div className={styles.backdrop} onClick={onClose}>
      <div
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-label={t("streakCheer.label")}
        onClick={(event) => event.stopPropagation()}
      >
        <span className={styles.flame} aria-hidden="true">
          <Flame className={styles.flameMark} />
        </span>
        <p className={styles.count} aria-live="polite">
          <b key={shown} className={styles.number}>
            {shown}
          </b>
        </p>
        <h2 className={styles.title}>{t("streakCheer.title", { count: data.current })}</h2>
        <StreakWeek data={data} className={styles.week} />
        <p className={styles.line}>{line}</p>
        <button ref={button} type="button" className="eut-btn-solid" onClick={onClose}>
          {t("streakCheer.continue")}
        </button>
      </div>
    </div>,
    document.body,
  );
}

/** Decide se a comemoração abre agora: o dia acabou de passar a contar e ainda não foi comemorado. */
export function shouldCelebrate(data: AccountStreakResponse): boolean {
  return !data.celebrations_hidden && !data.progress_hidden && !!data.today && !seenToday(data.today);
}

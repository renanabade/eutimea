// Lembrete diário oferecido depois do PRIMEIRO hábito (#73). Um cartão na própria tela, nunca no
// onboarding nem como bloqueio: "Agora não" encerra a pergunta, e a opção continua em Ajustes.
// Aceitar liga só o lembrete diário (o "Lembrar às" do hábito), nada de check-ins nem resumo.
import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Capacitor } from "@capacitor/core";
import { useAuth } from "@/lib/auth";
import { useSources, useUpdateItem } from "@/lib/sources";
import { enableDailyReminderOnly } from "@/lib/nativeNotifyPrefs";
import { requestNativeNotificationPermission } from "@/lib/nativeNotificationsBridge";
import { recordProductMetric } from "@/lib/productMetrics";
import { enableWebDailyReminder, webPushKey, webPushSupported } from "@/lib/webPush";
import styles from "./ReminderOffer.module.css";

const answeredKey = (account: string) => `eut:reminder-offer:${account}`;
function answered(account: string): boolean {
  try {
    return localStorage.getItem(answeredKey(account)) !== null;
  } catch {
    return true;
  }
}
const ANSWERED = "eut:reminder-offer-answered";
function answer(account: string, value: "on" | "later") {
  try {
    localStorage.setItem(answeredKey(account), value);
  } catch {
    /* storage blocked */
  }
  window.dispatchEvent(new Event(ANSWERED));
}

function useFirstHabit() {
  const sources = useSources().data ?? [];
  const habits = sources
    .filter((s) => s.type === "rhythm")
    .flatMap((s) =>
      s.items.filter((item) => item.kind !== "anchor" && !item.hidden).map((item) => ({ source: s, item })),
    );
  return habits.length === 1 ? habits[0]! : null;
}

/** A oferta de lembrete está na tela (ou vai estar): quem convida depois dela espera a resposta.
 *  No Hoje só um convite aparece por vez. */
export function useReminderOfferOpen(): boolean {
  const { data: user } = useAuth();
  const first = useFirstHabit();
  const done = useSyncExternalStore(
    (notify) => {
      window.addEventListener(ANSWERED, notify);
      return () => window.removeEventListener(ANSWERED, notify);
    },
    () => !user || answered(user.id),
  );
  return !!user && !!first && !done && typeof first.item.payload.remind !== "string";
}

/** Os dias do hábito no formato do servidor: lista vazia = todo dia. */
export function habitDays(raw: unknown): number[] {
  const days = Array.isArray(raw)
    ? raw.map(Number)
    : raw === null || raw === undefined || raw === ""
      ? []
      : [Number(raw)];
  const valid = [...new Set(days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
  return valid.length === 7 ? [] : valid;
}

/** Mostra a oferta só quando a conta tem exatamente um hábito e ele ainda não tem lembrete. */
export function ReminderOffer() {
  const { t } = useTranslation();
  const { data: user } = useAuth();
  const first = useFirstHabit();
  const [time, setTime] = useState("20:00");
  const [state, setState] = useState<"ask" | "busy" | "on" | "saved" | "blocked" | "failed" | "closed">(() =>
    user && answered(user.id) ? "closed" : "ask",
  );
  const updateItem = useUpdateItem(first?.source.id ?? "");
  const native = Capacitor.isNativePlatform();
  // A oferta aparece sempre que há um hábito só e sem horário. No navegador sem push (ou sem a
  // permissão), o horário fica salvo no hábito e a tela diz onde ligar o aviso: nunca some calada.
  if (!user || !first || state === "closed") return null;
  if (typeof first.item.payload.remind === "string" && state !== "on" && state !== "saved" && state !== "blocked")
    return null;

  const enable = async () => {
    setState("busy");
    try {
      await updateItem.mutateAsync({ itemId: first.item.id, payload: { ...first.item.payload, remind: time } });
      answer(user.id, "on");
      void recordProductMetric("reminder_opt_in");
      if (native) {
        enableDailyReminderOnly(user.id);
        // "Ativado" só depois da permissão: sem ela o sistema não entrega o aviso, e a tela não
        // pode afirmar o contrário. O horário fica salvo e a frase diz onde liberar.
        const permission = await requestNativeNotificationPermission().catch(() => null);
        setState(permission?.permission === "granted" ? "on" : "blocked");
      } else {
        const ready = webPushSupported() && !!(await webPushKey().catch(() => null));
        const result = ready
          ? await enableWebDailyReminder(time, habitDays(first.item.payload.dow)).catch(() => "blocked" as const)
          : "blocked";
        setState(result === "on" ? "on" : "saved");
      }
    } catch {
      setState("failed");
    }
  };

  return (
    <section className={styles.offer} aria-live="polite">
      {state === "on" ? (
        <p>{t("reminderOffer.done", { time })}</p>
      ) : state === "saved" ? (
        <p>{t("reminderOffer.saved", { time })}</p>
      ) : state === "blocked" ? (
        <p>{t("reminderOffer.savedDevice", { time })}</p>
      ) : (
        <>
          <p className={styles.title}>{t("reminderOffer.title", { habit: first.item.title })}</p>
          <div className={styles.row}>
            <label className={styles.time}>
              <span>{t("reminderOffer.time")}</span>
              <input
                type="time"
                step={900}
                value={time}
                onChange={(e) => {
                  if (/^\d{2}:\d{2}$/.test(e.target.value)) setTime(e.target.value);
                }}
              />
            </label>
            <button type="button" className="eut-btn-solid" disabled={state === "busy"} onClick={() => void enable()}>
              {state === "busy" ? t("common.loading") : t("reminderOffer.enable")}
            </button>
            <button
              type="button"
              className="eut-btn-outline"
              disabled={state === "busy"}
              onClick={() => {
                answer(user.id, "later");
                setState("closed");
              }}
            >
              {t("reminderOffer.notNow")}
            </button>
          </div>
          {/* Falha ao salvar não volta calada à pergunta: diz o que houve e o mesmo botão tenta de novo. */}
          {state === "failed" && (
            <p className={styles.error} role="alert">
              {t("reminderOffer.failed")}
            </p>
          )}
        </>
      )}
    </section>
  );
}

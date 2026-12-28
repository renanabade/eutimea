// src/lib/useToday.ts — "hoje" REATIVO. O bug: cada tela fazia `new Date()` na render, e o React
// não re-renderiza quando o relógio de parede avança — então, com a aba aberta, ao virar o dia o
// conteúdo continuava no dia anterior. Estes hooks re-renderizam na virada do dia (e ao voltar o foco).

import { useEffect, useMemo, useState } from "react";
import { isoDay, dateFromIso } from "./dates";
import { isValidTimeZone } from "@shared/region";
import { useAccountTimeZone } from "./accountTimeZone";

/** Re-renderiza quando a aba volta ao foco/visibilidade e a cada `intervalMs`. */
function useHeartbeat(intervalMs: number): number {
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    const bump = () => setBeat((b) => b + 1);
    const id = window.setInterval(bump, intervalMs);
    const onVisible = () => {
      if (document.visibilityState === "visible") bump();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [intervalMs]);
  return beat;
}

/** Data/hora atual, atualizada ~a cada minuto e ao voltar o foco. Para relógio/momento ao vivo. */
export function useNow(): Date {
  useHeartbeat(60_000);
  return new Date();
}

/** Data de HOJE (meia-noite local). Só muda de identidade quando o DIA vira — re-render mínimo. */
export function isoDayInTimeZone(date: Date, timeZone?: string | null): string {
  if (!timeZone || !isValidTimeZone(timeZone)) return isoDay(date);
  try {
    const parts = new Intl.DateTimeFormat("en", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const year = parts.find((part) => part.type === "year")?.value;
    const month = parts.find((part) => part.type === "month")?.value;
    const day = parts.find((part) => part.type === "day")?.value;
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    /* uma preferência inválida nunca impede o Hoje de abrir */
  }
  return isoDay(date);
}

/** Hora de parede da conta para saudações/momentos. A data e a hora precisam usar o mesmo
 * fuso: misturar `useToday()` com `Date#getHours()` recoloca o bug nas bordas do dia. */
export function hourInTimeZone(date: Date, timeZone?: string | null): number {
  if (!timeZone || !isValidTimeZone(timeZone)) return date.getHours();
  try {
    const hour = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .find((part) => part.type === "hour")?.value;
    const parsed = Number(hour);
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 23 ? parsed : date.getHours();
  } catch {
    return date.getHours();
  }
}

/** "Hoje" no fuso da conta (Ajustes), o mesmo do Worker e do Assistente. */
export function useToday(): Date {
  const timeZone = useAccountTimeZone();
  const [iso, setIso] = useState(() => isoDayInTimeZone(new Date(), timeZone));
  useEffect(() => {
    const check = () =>
      setIso((prev) => {
        const now = isoDayInTimeZone(new Date(), timeZone);
        return prev === now ? prev : now;
      });
    check();
    const id = window.setInterval(check, 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [timeZone]);
  return useMemo(() => dateFromIso(iso), [iso]);
}

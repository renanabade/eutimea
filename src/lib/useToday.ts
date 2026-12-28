// src/lib/useToday.ts: REACTIVE "today". The bug: each screen did `new Date()` during render, and React does not
// re-render when the wall clock advances, so with the tab open, when the day rolled over the content stayed on the
// previous day. These hooks re-render at day rollover (and on regaining focus).

import { useEffect, useMemo, useState } from "react";
import { isoDay, dateFromIso } from "./dates";
import { isValidTimeZone } from "@shared/region";
import { useAccountTimeZone } from "./accountTimeZone";

/** Re-renders when the tab regains focus/visibility and every `intervalMs`. */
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

/** Current date/time, updated ~every minute and on regaining focus. For a live clock/part of day. */
export function useNow(): Date {
  useHeartbeat(60_000);
  return new Date();
}

/** TODAY's date (local midnight). Only changes identity when the DAY changes: minimal re-render. */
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
    /* an invalid preference never stops Today from opening */
  }
  return isoDay(date);
}

/**
 * Account wall-clock time for greetings/parts of day. Date and time must use the same time zone: mixing
 * `useToday()` with `Date#getHours()` reintroduces the bug at the day's edges.
 */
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

/** "Today" in the account time zone (Settings), the same as the Worker and the Assistant. */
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

// src/lib/syncPrefs.ts: when hydrating /me, the SERVER is the truth for preferences across devices: applies the
// account's theme/color_mode/locale ONCE per login.
//
// Syncs only when the user CHANGES (login/boot), not on every change of theme/mode/locale. Previously the deps were
// [user?.theme, ...], so when the user's OWN choice updated /me (the PATCH's setQueryData), this effect reapplied
// the server value on top of the optimistic choice, causing the FLICKER (flashing the old theme before settling on
// the new one). Syncing on [user?.id] kills that: the local choice applies right away, and the server only rules on
// the 1st load.

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Locale, User } from "@shared/types";
import { useUIStore } from "./store";
import { normalizeTheme } from "@/theme/applyTheme";
import { api } from "./api";
import { ME_KEY } from "./auth";
import { detectBrowserTimeZone, deviceContextForSync } from "./region";

const LOCALE_PENDING = "eut:locale-pending";

/** Language chosen here that the server has not confirmed yet. */
export function markLocalePending(locale: string): void {
  try {
    localStorage.setItem(LOCALE_PENDING, locale);
  } catch {
    /* no storage: only the current session */
  }
}
export function clearLocalePending(locale?: string): void {
  try {
    if (!locale || localStorage.getItem(LOCALE_PENDING) === locale) localStorage.removeItem(LOCALE_PENDING);
  } catch {
    /* idem */
  }
}
function pendingLocale(): string | null {
  try {
    return localStorage.getItem(LOCALE_PENDING);
  } catch {
    return null;
  }
}

export function useSyncPreferences(user: User | null | undefined): void {
  useEffect(() => {
    if (!user) return;
    const s = useUIStore.getState();
    const theme = normalizeTheme(user.theme);
    if (theme !== s.theme) s.setTheme(theme);
    if (user.color_mode && user.color_mode !== s.colorMode) s.setColorMode(user.color_mode);
    // The most recent local choice wins until the server confirms: the /me of a reload right after the switch still
    // brings the old language, and applying it sent the screen back to English. The account only receives the
    // language after its catalog has loaded here; if it does not load, the pending item waits for the next open. A
    // failed PATCH also keeps it pending.
    const pending = pendingLocale() as Locale | null;
    if (pending && pending !== user.locale) {
      void s.setLocale(pending).then((applied) => {
        if (!applied) return;
        return api.patch("/auth/me", { locale: pending }).then(
          () => clearLocalePending(pending),
          () => undefined,
        );
      });
    } else {
      clearLocalePending();
      if (user.locale && user.locale !== s.locale) void s.setLocale(user.locale);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);
}

function currentDeviceContext() {
  const locale = typeof navigator === "undefined" ? undefined : navigator.language;
  return deviceContextForSync(locale, detectBrowserTimeZone());
}

function sameContext(
  a: { region: string | null; time_zone?: string },
  b: { region: string | null; time_zone?: string },
): boolean {
  return a.region === b.region && a.time_zone === b.time_zone;
}

/**
 * Fills the account's region and time zone when still missing. Neither is replaced afterwards: region defines date,
 * clock, weight and the Premium price; the account time zone is the single source for events, Today, Rhythm and
 * Statistics and only changes in Settings.
 */
export function useSyncDeviceContext(user: User | null | undefined): void {
  const queryClient = useQueryClient();
  const [context, setContext] = useState(currentDeviceContext);
  const submitted = useRef<string | null>(null);

  useEffect(() => {
    const refresh = () =>
      setContext((previous) => {
        const next = currentDeviceContext();
        return sameContext(previous, next) ? previous : next;
      });
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    // A region already saved in the account stays. A device in another language does not change date, clock, weight
    // or the Premium price. We only fill it when there is no region yet.
    const needsRegion = !user.region && !!context.region;
    // The account time zone is a Settings choice. The device only fills an account that does not have one yet.
    const needsTimeZone = !!context.time_zone && !user.time_zone;
    if (!needsRegion && !needsTimeZone) return;
    const body = {
      ...(needsRegion ? { region: context.region } : {}),
      ...(needsTimeZone ? { time_zone: context.time_zone } : {}),
    };

    const key = JSON.stringify(body);
    if (submitted.current === key) return;
    submitted.current = key;
    void api
      .patch<{ user: User }>("/auth/device-context", body)
      .then(({ user: next }) => {
        if (next.id === user.id && queryClient.getQueryData<User>(ME_KEY)?.id === user.id)
          queryClient.setQueryData(ME_KEY, next);
      })
      .catch(() => {
        submitted.current = null;
      });
  }, [context, queryClient, user]);
}

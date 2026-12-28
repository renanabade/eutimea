// src/theme/useThemeAccessGuard.ts: WHEN ACCESS TO A PREMIUM THEME ENDS.
//
// Canceling the plan can neither be a silent shock nor a forgotten privilege. The two easy ways out are bad:
//
//   • keeping the theme applied forever = the paywall does not exist, and the person is left in an odd state, using
//     a theme the selector refuses;
//   • switching without saying anything = the person opens the app and it looks different, with no explanation.
//
// So: fall back to the default theme (Tinta) and Settings shows a discreet line saying what happened. The mark is
// local to the device and disappears as soon as the person picks any theme: it is a notice, not a product state.
//
// None of this touches the CLAIM: whoever has acquired rights to Jade/Ametista never gets here, because
// `canUseTheme` already answers yes.

import { useEffect } from "react";
import { canUseTheme } from "@shared/themes";
import { useAuth, useUpdateMe } from "@/lib/auth";
import { usePremium } from "@/lib/assistant";
import { useUIStore } from "@/lib/store";
import { DEFAULT_THEME } from "./applyTheme";
import { useLocalSession } from "@/lib/sessionMode";

export function useThemeAccessGuard(): void {
  const localSession = useLocalSession();
  const { data: user } = useAuth();
  const premium = usePremium();
  const theme = useUIStore((s) => s.theme);
  const setTheme = useUIStore((s) => s.setTheme);
  const setThemeLost = useUIStore((s) => s.setThemeLost);
  const updateMe = useUpdateMe();

  useEffect(() => {
    // While either of the two answers has not arrived, do NOT decide. A loading state treated as "not allowed"
    // would strip the theme from someone entitled to it, on every page load.
    if (!user || premium.loading || localSession) return;
    if (canUseTheme(theme, { claims: user.theme_claims ?? [], premiumThemes: premium.themes })) return;

    // through the store, not straight to localStorage: Settings must RE-RENDER when this happens, and it is almost
    // always already mounted when the guard decides.
    setThemeLost(theme);
    setTheme(DEFAULT_THEME);
    // persists so the account does not return to the locked theme on the next device. Tinta is free, so the server
    // gate accepts it; if the write fails, the local one already fell back and nothing is inconsistent.
    updateMe.mutate({ theme: DEFAULT_THEME });
    // `updateMe` is stable enough (TanStack mutation) and leaving it out of the deps avoids re-firing on every
    // render; the effect is idempotent anyway: after the fallback, `canUseTheme` passes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, premium.loading, premium.themes, theme, setTheme, setThemeLost, localSession]);
}

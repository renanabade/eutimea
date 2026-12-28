import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth";
import { accountWeekStart } from "@shared/weekStart";

/**
 * First day of the week (0=Sunday…6=Saturday) of ALL screens: the Settings choice or, on automatic, the account
 * language and region, resolved in `accountWeekStart` as in the Worker.
 */
export function useWeekStart(): number {
  const { i18n } = useTranslation();
  const { data: me } = useAuth();
  return useMemo(
    () =>
      accountWeekStart(me ? { week_start: me.week_start, locale: me.locale, region: me.region } : null, i18n.language),
    [me?.week_start, me?.locale, me?.region, i18n.language],
  );
}

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth";
import { accountWeekStart } from "@shared/weekStart";

/** Primeiro dia da semana (0=domingo…6=sábado) de TODAS as telas: a escolha de Ajustes ou, no
 *  automático, o idioma e a região da conta, resolvidos em `accountWeekStart` como no Worker. */
export function useWeekStart(): number {
  const { i18n } = useTranslation();
  const { data: me } = useAuth();
  return useMemo(
    () =>
      accountWeekStart(me ? { week_start: me.week_start, locale: me.locale, region: me.region } : null, i18n.language),
    [me?.week_start, me?.locale, me?.region, i18n.language],
  );
}

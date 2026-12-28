// src/lib/accountTimeZone.ts — o fuso da CONTA (`users.time_zone`) é a fonte única para criar e
// exibir eventos, o Hoje, o Ritmo e as Estatísticas, igual ao Worker e ao Assistente. O fuso do
// navegador só entra quando a conta ainda não tem fuso (antes do primeiro /me, ou conta antiga).

import { isValidTimeZone } from "@shared/region";
import { useAuth } from "./auth";
import { detectBrowserTimeZone } from "./region";

export function accountTimeZoneOf(account: { time_zone?: string | null } | null | undefined): string | undefined {
  const zone = account?.time_zone;
  return zone && isValidTimeZone(zone) ? zone : detectBrowserTimeZone();
}

export function useAccountTimeZone(): string | undefined {
  return accountTimeZoneOf(useAuth().data);
}

/** Instante do servidor ("2026-11-22 02:22:00" do SQLite é UTC, assim como um ISO com Z) como data
 *  longa no fuso da conta. Sem isto o navegador lia o texto como hora local e mudava o dia. */
export function formatAccountDate(
  value: string | null | undefined,
  locale: string,
  timeZone: string | undefined,
): string | null {
  if (!value) return null;
  const text = /[zZ]|[+-]\d\d:?\d\d$/.test(value)
    ? value
    : value.length <= 10
      ? `${value}T12:00:00Z`
      : `${value.replace(" ", "T")}Z`;
  const instant = new Date(text);
  if (!Number.isFinite(instant.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "long", ...(timeZone ? { timeZone } : {}) }).format(instant);
  } catch {
    return new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(instant);
  }
}

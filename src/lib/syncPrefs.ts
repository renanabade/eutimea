// src/lib/syncPrefs.ts — ao hidratar /me, o SERVIDOR é a verdade das preferências entre
// dispositivos: aplica theme/color_mode/locale da conta UMA vez por login.
//
// Sincroniza só quando o usuário MUDA (login/boot), não a cada alteração de theme/mode/locale.
// Antes as deps eram [user?.theme, ...], então quando a PRÓPRIA escolha do usuário atualizava
// o /me (setQueryData do PATCH), este efeito reaplicava o valor do servidor por cima da escolha
// otimista — causava o FLICKER (pisca no tema antigo antes de assentar no novo). Sincronizar
// por [user?.id] mata isso: a escolha local vale na hora, e o servidor só manda no 1º carregamento.

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Locale, User } from "@shared/types";
import { useUIStore } from "./store";
import { normalizeTheme } from "@/theme/applyTheme";
import { api } from "./api";
import { ME_KEY } from "./auth";
import { detectBrowserTimeZone, deviceContextForSync } from "./region";

const LOCALE_PENDING = "eut:locale-pending";

/** Idioma escolhido aqui que o servidor ainda não confirmou. */
export function markLocalePending(locale: string): void {
  try {
    localStorage.setItem(LOCALE_PENDING, locale);
  } catch {
    /* sem armazenamento: só a sessão atual */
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
    // A escolha local mais recente vence até o servidor confirmar: o /me de um reload logo depois
    // da troca ainda traz o idioma antigo, e aplicá-lo devolvia a tela ao inglês.
    // A conta só recebe o idioma depois que o catálogo dele carregou aqui; se não carregar, a
    // pendência fica para a próxima abertura. Falha no PATCH também preserva a pendência.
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
 * Preenche região e fuso da conta quando ainda faltam. Nenhum dos dois é substituído depois:
 * a região define data, relógio, peso e o preço do Premium; o fuso da conta é a fonte única
 * de eventos, Hoje, Ritmo e Estatísticas e só muda em Ajustes.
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
    // A região já gravada na conta fica. Um aparelho em outro idioma não troca
    // data, relógio, peso nem o preço do Premium. Só preenchemos quando ainda não há região.
    const needsRegion = !user.region && !!context.region;
    // O fuso da conta é escolha de Ajustes. O aparelho só preenche uma conta que ainda não tem.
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

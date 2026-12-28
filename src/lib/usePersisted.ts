// src/lib/usePersisted.ts — preferência de UI persistida POR CONTA (mesmo pacto de
// useLearned/OnboardingGate: `eut:<key>:<uid>`). É pra escolhas de interface que não são dado do
// usuário (não passam pelo servidor, não sincronizam entre dispositivos) mas também não deveriam
// se perder ao sair da tela — ex.: "Ordenar por urgência" em Tarefas (T5, 2026-07-18) virava
// useState solto e esquecia a escolha assim que você saía da aba.
//
// O hook só roda LOGADO (AuthGate) → o cache de /auth/me já está populado no 1º render, igual
// useLearned.

import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";

/** @param key  identificador da preferência (ex.: "tasks_sort").
 *  @param initial  valor quando não há nada salvo (ou o salvo é inválido).
 *  @param allowed  valores aceitos — protege contra lixo de uma versão antiga da chave. */
export function usePersistedChoice<T extends string>(
  key: string,
  initial: T,
  allowed: readonly T[],
): [T, (next: T) => void] {
  const { data: me } = useAuth();
  const storeKey = `eut:${key}:${me?.id ?? "anon"}`;

  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(storeKey);
      return raw && (allowed as readonly string[]).includes(raw) ? (raw as T) : initial;
    } catch {
      return initial;
    }
  });

  // Algumas allowlists chegam depois do primeiro render (ex.: seções do quadro de Tarefas).
  // Se outra tela acabou de gravar uma escolha válida e navegou pra cá, releia assim que essa
  // opção existir — sem isto o mount prematuro descartava o vínculo e abria em "Tudo".
  const allowedKey = allowed.join("\u0000");
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storeKey);
      if (raw !== null && (allowed as readonly string[]).includes(raw)) {
        setValue(raw as T);
      }
    } catch {
      /* localStorage indisponível — mantém o estado atual */
    }
  }, [storeKey, allowedKey]);

  const setPersisted = (next: T) => {
    setValue(next);
    try {
      localStorage.setItem(storeKey, next);
    } catch {
      /* localStorage indisponível (modo privado/negado) → sem persistência, tudo bem */
    }
  };

  return [value, setPersisted];
}

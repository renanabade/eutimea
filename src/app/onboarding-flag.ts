// src/app/onboarding-flag.ts — "já passou pelo onboarding", em módulo LEVE.
// Fica SEPARADO do OnboardingGate (que puxa o router + todas as páginas de feature): assim a
// InvitePage pública marca o flag sem arrastar o app inteiro pro bundle inicial.
//
// A verdade mora na CONTA (users.onboarded_at, via POST /auth/progress). O
// localStorage é só um atalho desta sessão/aparelho: antes ele era a única fonte, e um navegador
// novo repetia a introdução para quem já tinha passado por elas.

import type { User } from "@shared/types";
import type { AccountProgress } from "@shared/schemas";
import { api } from "@/lib/api";

const flagKey = (userId: string) => `eut:onboarded:${userId}`;
const completedInSession = new Set<string>();

function localFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}
function setLocalFlag(key: string): void {
  try {
    localStorage.setItem(key, "1");
  } catch {
    /* localStorage indisponível: vale só nesta sessão */
  }
}

/** Grava o marco na conta. Sem rede, tenta de novo quando a conexão voltar. */
function recordProgress(body: AccountProgress): void {
  const send = () => {
    void api.post<{ user: User }>("/auth/progress", body).catch(() => {});
  };
  if (typeof navigator === "undefined" || navigator.onLine) send();
  else window.addEventListener("online", send, { once: true });
}

/** A conta já concluiu (ou pulou) o onboarding? A conta decide; o aparelho só lembra o que já viu. */
export function isOnboarded(user: Pick<User, "id" | "onboarded_at">): boolean {
  return user.onboarded_at != null || completedInSession.has(user.id) || localFlag(flagKey(user.id));
}

/** Marca o onboarding como concluído NA CONTA (ex.: quem entra por convite nunca passa por ele). */
export function markOnboarded(userId: string): void {
  completedInSession.add(userId);
  setLocalFlag(flagKey(userId));
  recordProgress({ onboarded: true });
}

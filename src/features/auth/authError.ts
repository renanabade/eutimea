// src/features/auth/authError.ts — mapeia erro da API pra chave i18n conhecida.
// Só códigos da lista viram mensagem própria; qualquer outra coisa (statusText, zod
// message solta) cai no genérico — nunca chave crua nem texto de servidor na tela.

import type { TFunction } from "i18next";
import { ApiError } from "@/lib/api";

const KNOWN_CODES = new Set([
  "invalid_credentials",
  "email_taken",
  "rate_limited",
  "weak_password",
  "captcha_failed",
  "captcha_required",
  "invalid_google_credential",
  "google_link_password_required",
  "google_account_conflict",
  "invalid_apple_credential",
  "apple_link_password_required",
  "apple_account_conflict",
  "apple_link_expired",
  "invalid_token",
  "invalid_code",
  "email_verification_required",
  "account_locked",
]);

export function authErrorText(t: TFunction, error: Error): string {
  if (error instanceof ApiError && KNOWN_CODES.has(error.message)) {
    return t(`auth.err.${error.message}`);
  }
  return t("auth.err.generic");
}

/** true quando o erro é o código dado (pra ramificar UI, ex.: invalid_token → pedir outro link). */
export function isAuthError(error: Error | null | undefined, code: string): boolean {
  return error instanceof ApiError && error.message === code;
}

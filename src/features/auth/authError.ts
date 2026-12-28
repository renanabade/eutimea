// src/features/auth/authError.ts: maps an API error to a known i18n key. Only codes in the list become their own
// message; anything else (statusText, stray zod message) falls to the generic one: never a raw key or server text
// on screen.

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

/** true when the error is the given code (to branch the UI, e.g. invalid_token → request another link). */
export function isAuthError(error: Error | null | undefined, code: string): boolean {
  return error instanceof ApiError && error.message === code;
}

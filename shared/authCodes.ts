// shared/authCodes.ts — the six-digit codes sent by e-mail (signup, account unlock).
// One value for the Worker and the app: the e-mail, the screen and the server agree on it.

/** How long a code stays valid. */
export const AUTH_CODE_TTL_MS = 10 * 60 * 1000;
/** Minimum wait before another code for the same account and purpose. */
export const AUTH_CODE_RESEND_MS = 60 * 1000;
export const AUTH_CODE_LENGTH = 6;
export const AUTH_CODE_TTL_MINUTES = AUTH_CODE_TTL_MS / 60_000;

/** Keeps only digits and cuts at the code length, so pasting "123 456" or a whole sentence works. */
export function normalizeAuthCode(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, AUTH_CODE_LENGTH);
}

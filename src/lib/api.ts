// src/lib/api.ts: thin client of the /api/* API. Narrow mutations + targeted invalidation live in the feature hooks
// (CONTRACTS §10), not here.
import { sessionEpoch } from "./sessionEpoch";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** AuthGate listens to this event to unmount authenticated data when the session ends. */
export const UNAUTHORIZED_EVENT = "eut:unauthorized";

const PUBLIC_AUTH_PATHS = [
  "/auth/me",
  "/auth/login",
  "/auth/register",
  "/auth/reset/",
  "/auth/verify/confirm",
  "/invite-preview/",
] as const;

function reportExpiredSession(path: string, status: number, epoch: number): void {
  if (epoch !== sessionEpoch()) return;
  if (status !== 401 || PUBLIC_AUTH_PATHS.some((prefix) => path.startsWith(prefix))) return;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
}

/**
 * Extracts the error code. Routes return {error:"code"}; zValidator (400) returns the whole ZodError: the code
 * (e.g. weak_password) lives in error.issues[0].message.
 */
function errorCode(err: unknown): string | undefined {
  if (typeof err === "string") return err;
  if (err && typeof err === "object" && "issues" in err) {
    const first = (err as { issues?: { message?: unknown }[] }).issues?.[0]?.message;
    if (typeof first === "string") return first;
  }
  return undefined;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const epoch = sessionEpoch();
  const res = await fetch(`/api${path}`, {
    credentials: "include",
    cache: "no-store",
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    reportExpiredSession(path, res.status, epoch);
    const body = (await res.json().catch(() => ({}))) as { error?: unknown };
    throw new ApiError(res.status, errorCode(body.error) ?? res.statusText);
  }
  // 204/205 have no body: `res.json()` would blow up (it was what made the Assistant onboarding button fail
  // silently). `<void>` routes fall here.
  if (res.status === 204 || res.status === 205) return undefined as T;
  return (await res.json()) as T;
}

async function requestText(path: string, init?: RequestInit): Promise<string> {
  const epoch = sessionEpoch();
  const res = await fetch(`/api${path}`, {
    credentials: "include",
    cache: "no-store",
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    reportExpiredSession(path, res.status, epoch);
    const body = (await res.json().catch(() => ({}))) as { error?: unknown };
    throw new ApiError(res.status, errorCode(body.error) ?? res.statusText);
  }
  return res.text();
}

/**
 * true when the error is the encryption's fail-closed (docs/ENCRYPTION.md, item B): encryption is mandatory (or
 * this account already has encrypted content) and the key is not available NOW: the Worker returns 503 instead of
 * an empty field, precisely to prevent "I thought I lost everything". Ready message in
 * `common.err.encrypted_content_unavailable` (i18n, parity in the 6 languages): whoever shows this on screen
 * decides HOW (banner/inline), that UI part has not been designed yet.
 */
export function isEncryptedContentUnavailable(error: unknown): boolean {
  return error instanceof ApiError && error.status === 503 && error.message === "encrypted_content_unavailable";
}

/**
 * 403 of functions that only open with a confirmed email (worker/middleware/requireVerifiedEmail.ts). Does NOT go
 * through authError.ts: that is the vocabulary of the login/signup screens, and a code outside its list falls into
 * the generic "that did not work, try again", which puts the person repeating forever an action that will never
 * work. And it CANNOT be 401: request() fires UNAUTHORIZED_EVENT on 401, and AuthGate would unmount the session
 * saying "you are not logged in", which is a lie.
 */
export function isEmailNotVerified(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.message === "email_not_verified";
}

/**
 * Farewell send: goes out while the page is DYING (F5, tab closing, app being dismissed).
 *
 * A regular `fetch` is CANCELED along with the document: that was exactly the crack against "text is never lost":
 * whoever typed and hit F5 within the 700ms of autosave lost the stretch. `keepalive` is what authorizes the
 * browser to finish sending after the page is gone.
 *
 * TWO UNCOMFORTABLE TRUTHS, stated here so nobody trusts this too much:
 *  1. The body is limited to ~64KB by the specification. A very long text does not fit, which is why the caller
 *     saves FIRST through the normal path on `visibilitychange` (which fires BEFORE closing, with the page still
 *     alive, and lets a regular fetch complete). Here is the last instant, not the main plan: see `useSaveOnExit`
 *     in lib/saveOnExit.ts.
 *  2. There is no response to read: the tab is gone. An error here is silent by nature, not by neglect: there is no
 *     screen to show it on.
 */
export function sendOnExit(method: "POST" | "PATCH", path: string, body: unknown): void {
  try {
    void fetch(`/api${path}`, {
      method,
      credentials: "include",
      cache: "no-store",
      keepalive: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => {});
  } catch {
    // body too large for keepalive: the browser refuses immediately. Nothing to do from here: the
    // `visibilitychange` path (regular fetch) is what covers long text.
  }
}

export const api = {
  get: <T>(path: string, options?: { signal?: AbortSignal }) => request<T>(path, options),
  post: <T>(
    path: string,
    body: unknown,
    options?: { signal?: AbortSignal; headers?: Record<string, string>; keepalive?: boolean },
  ) => request<T>(path, { method: "POST", body: JSON.stringify(body), ...options }),
  postText: (path: string, body: unknown) => requestText(path, { method: "POST", body: JSON.stringify(body) }),
  patch: <T>(path: string, body: unknown, options?: { keepalive?: boolean }) =>
    request<T>(path, { method: "PATCH", body: JSON.stringify(body), ...options }),
  put: <T>(path: string, body: unknown) => request<T>(path, { method: "PUT", body: JSON.stringify(body) }),
  del: <T>(path: string, body?: unknown, options?: { headers?: Record<string, string> }) =>
    request<T>(path, { method: "DELETE", ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...options }),
};

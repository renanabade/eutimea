import { sessionEpoch } from "./sessionEpoch";

// Each replica confirms who owns the session cookie before it syncs. Eleven replicas asked
// /auth/me on their own at every boot and focus; they now share one answer for a few seconds.
// A login or logout advances the session epoch and discards the shared answer.
export type SessionOwner = { ok: boolean; status: number; id: string | null };

const FRESH_MS = 15_000;
let shared: { epoch: number; at: number; answer: Promise<SessionOwner> } | null = null;

async function askServer(): Promise<SessionOwner> {
  const response = await fetch("/api/auth/me", { credentials: "include", cache: "no-store" });
  if (!response.ok) return { ok: false, status: response.status, id: null };
  const { user } = (await response.json()) as { user?: { id?: string } };
  return { ok: true, status: response.status, id: user?.id ?? null };
}

export function sessionOwner(signal?: AbortSignal): Promise<SessionOwner> {
  const epoch = sessionEpoch(),
    now = Date.now();
  if (!shared || shared.epoch !== epoch || now - shared.at > FRESH_MS) {
    const answer = askServer();
    const entry = { epoch, at: now, answer };
    shared = entry;
    // A failed request is never reused: the next replica asks again.
    answer.then(
      (result) => {
        if (!result.ok && shared === entry) shared = null;
      },
      () => {
        if (shared === entry) shared = null;
      },
    );
  }
  const answer = shared.answer;
  if (!signal) return answer;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    answer.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** The app's own /auth/me answer counts as the replicas' check. */
export function rememberSessionOwner(id: string) {
  shared = { epoch: sessionEpoch(), at: Date.now(), answer: Promise.resolve({ ok: true, status: 200, id }) };
}

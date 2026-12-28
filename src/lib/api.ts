// src/lib/api.ts — cliente fino da API /api/*. Mutações estreitas + invalidação alvo
// ficam nos hooks de feature (CONTRACTS §10), não aqui.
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

/** A AuthGate escuta este evento para desmontar dados autenticados quando a sessao acaba. */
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

/** Extrai o código do erro. Rotas devolvem {error:"codigo"}; o zValidator (400) devolve
 *  o ZodError inteiro — o código (ex.: weak_password) vive em error.issues[0].message. */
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
  // 204/205 não têm corpo — `res.json()` estouraria (era o que fazia o botão de onboarding do
  // Assistente falhar em silêncio). Rotas `<void>` caem aqui.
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

/** true quando o erro é a falha fechada da cifra (docs/ENCRYPTION.md, item B): a cifra é
 *  obrigatória (ou esta conta já tem conteúdo cifrado) e a chave não está disponível AGORA — o
 *  Worker devolve 503 em vez de campo vazio, exatamente pra impedir "achei que perdi tudo".
 *  Mensagem pronta em `common.err.encrypted_content_unavailable` (i18n, paridade nos 6 idiomas) —
 *  quem exibir isto na tela decide COMO (banner/inline), essa parte de UI ainda não foi desenhada. */
export function isEncryptedContentUnavailable(error: unknown): boolean {
  return error instanceof ApiError && error.status === 503 && error.message === "encrypted_content_unavailable";
}

/** 403 das funções que só abrem com e-mail confirmado (worker/middleware/requireVerifiedEmail.ts).
 *  NÃO passa pelo authError.ts: aquele é o vocabulário das telas de login/cadastro, e um código
 *  fora da lista dele cai no genérico "não deu certo, tente de novo" — que põe a pessoa repetindo
 *  pra sempre uma ação que nunca vai funcionar. E NÃO pode ser 401: o request() dispara o
 *  UNAUTHORIZED_EVENT em 401, e a AuthGate desmontaria a sessão dizendo "você não está logado",
 *  que é mentira. */
export function isEmailNotVerified(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.message === "email_not_verified";
}

/** Envio de despedida: sai enquanto a página está MORRENDO (F5, aba fechando, app sendo recolhido).
 *
 *  Um `fetch` comum é CANCELADO junto com o documento — foi exatamente essa a fresta contra o
 *  "nunca se perde texto": quem digitava e dava F5 dentro dos 700ms do autosave perdia o trecho.
 *  `keepalive` é o que autoriza o navegador a terminar o envio depois que a página já foi.
 *
 *  DUAS VERDADES DESCONFORTÁVEIS, ditas aqui pra ninguém confiar demais nisto:
 *  1. O corpo é limitado a ~64KB pela especificação. Um texto muito longo não cabe — por isso
 *     quem chama grava PRIMEIRO pelo caminho normal no `visibilitychange` (que dispara ANTES do
 *     fechamento, com a página ainda viva, e deixa um fetch comum completar). Aqui é o último
 *     instante, não o plano principal — ver `useSaveOnExit` em lib/saveOnExit.ts.
 *  2. Não existe resposta pra ler: a aba já foi. Erro aqui é silencioso por natureza, não por
 *     desleixo — não há tela onde mostrá-lo. */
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
    // corpo grande demais pro keepalive: o navegador recusa na hora. Nada a fazer daqui — o
    // caminho do `visibilitychange` (fetch comum) é quem cobre o texto longo.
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

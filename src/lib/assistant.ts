import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, api } from "./api";
import { isNativeApp } from "./native";
import { preferenceMutationOptions } from "./preferenceMutation";

/** O que o plano abre HOJE. Serve pra DESENHAR (mostrar selo, escolher entre apresentação e
 *  conteúdo) — nunca pra autorizar: quem barra é o worker, em cada rota (worker/lib/entitlements.ts).
 *  Esconder botão não protege nada. */
export type PremiumFeatures = { assistant: boolean; finance: boolean; themes: boolean; statistics: boolean };
export type BillingStatus = {
  status:
    | "free"
    | "active"
    | "trialing"
    | "past_due"
    | "canceled"
    | "incomplete"
    | "incomplete_expired"
    | "unpaid"
    | "paused"
    | "expired";
  entitlement: "assistant" | null;
  cancel_at_period_end: boolean;
  current_period_end: string | null;
  provider: "stripe" | "app_store" | "play_store" | null;
  cycle?: BillingCycle | null;
  features: PremiumFeatures;
  trial_days?: number;
  lifetime?: boolean;
  lifetime_until?: string | null;
};

/** Açúcar sobre useBillingStatus pra tela nenhuma precisar saber a forma da resposta. Enquanto
 *  carrega, responde `false` — o estado de espera nunca abre a porta por otimismo. */
export function usePremium() {
  const q = useBillingStatus();
  const f = q.data?.features;
  return {
    loading: q.isLoading,
    assistant: f?.assistant ?? false,
    finance: f?.finance ?? false,
    themes: f?.themes ?? false,
    statistics: f?.statistics ?? false,
    /** o plano em si está de pé (as três juntas) — pro painel de Plano em Ajustes */
    plan: q.data?.status === "active" || q.data?.status === "trialing",
    status: q.data?.status ?? null,
  };
}
export type BillingCycle = "monthly" | "annual";
/** Cota mensal do Free (mês em UTC). As conversas listadas já contam e seguem abertas. */
export type AssistantFreeQuota = {
  limit: number;
  used: number;
  remaining: number;
  reset_at: string;
  conversations: string[];
};
export type AssistantStatus = {
  access: boolean;
  entitlement: boolean;
  trial_remaining: number;
  quota?: AssistantFreeQuota | null;
  onboarding_complete: boolean;
  email_verified: boolean;
  durable?: boolean;
};
/** Pode escrever nesta conversa: assinante, Free com cota ou conversa que já conta no mês. */
export function assistantCanSend(status: AssistantStatus | undefined, conversationId: string | null) {
  if (!status) return false;
  return (
    status.entitlement || status.access || (!!conversationId && !!status.quota?.conversations.includes(conversationId))
  );
}
export type AssistantPreferences = { background_web_enabled: boolean };
export function useBillingStatus(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ["billing-status"],
    queryFn: () => api.get<BillingStatus>("/billing/status"),
    staleTime: 10_000,
    enabled: options.enabled ?? true,
  });
}
export function assistantStatusRefreshInterval(status?: AssistantStatus) {
  return status?.durable ? false : 10_000;
}
export function useAssistantStatus() {
  return useQuery({
    queryKey: ["assistant-status"],
    queryFn: () => api.get<AssistantStatus>("/assistant/status"),
    staleTime: 10_000,
    refetchOnWindowFocus: "always",
    refetchInterval: (query) => assistantStatusRefreshInterval(query.state.data),
  });
}
export function useAssistantOnboarding() {
  return useMutation({ mutationFn: () => api.post<void>("/assistant/onboarding", {}) });
}
/** Reenvia a confirmação de e-mail de dentro do Assistente. É a mesma rota de Ajustes: o gate mora
 *  no servidor, e a tela só precisa oferecer o caminho de saída no lugar onde a parede aparece. */
export function useAssistantVerifyRequest() {
  return useMutation({ mutationFn: () => api.post<{ ok: true; already?: boolean }>("/auth/verify/request", {}) });
}
export function useAssistantPreferences() {
  return useQuery({
    queryKey: ["assistant-preferences"],
    queryFn: () => api.get<AssistantPreferences>("/assistant/preferences"),
    staleTime: 10_000,
  });
}
export function useUpdateAssistantPreferences() {
  const qc = useQueryClient();
  return useMutation(
    preferenceMutationOptions(
      qc,
      "assistant-preference-update",
      ["assistant-preferences"],
      (body: AssistantPreferences) => api.put<AssistantPreferences>("/assistant/preferences", body),
      (result) => {
        qc.setQueryData(["assistant-preferences"], result);
      },
    ),
  );
}
export function useAssistantChat() {
  return useMutation({
    mutationFn: (body: AssistantChatBody) => api.post<AssistantChatResult>("/assistant/chat", body),
  });
}

export type AssistantChatBody = {
  conversation_id?: string;
  message: string;
  request_id: string;
  history: Array<{ role: "user" | "assistant"; content: string; signature?: string }>;
  viewer_tz?: string;
  locale?: string;
};
export type AssistantProgress = "thinking" | "reading_routine" | "writing";
export type AssistantStreamEvent =
  { type: "phase"; phase: AssistantProgress } | { type: "heartbeat" } | { type: "delta"; text: string };
export type AssistantChatResult = {
  message: string;
  tool_calls: number;
  history_signature: string | null;
  mutation_confirmed: boolean;
  state?: string;
  receipt?: { succeeded: number };
};
export const ASSISTANT_MUTATION_CONFIRMED_EVENT = "assistant:mutation-confirmed";

/** Informa a shell que uma mutação foi confirmada pelo Worker. O alvo opcional mantém a função
 * determinística em testes; no browser o padrão é a janela atual. */
export function dispatchAssistantMutationConfirmed(
  target?: EventTarget,
  occurrenceId: string = crypto.randomUUID(),
): void {
  const eventTarget = target ?? (typeof window !== "undefined" ? window : globalThis);
  const event = new Event(ASSISTANT_MUTATION_CONFIRMED_EVENT);
  Object.defineProperty(event, "occurrenceId", { value: occurrenceId });
  eventTarget.dispatchEvent(event);
}

/** O pedido foi interrompido pela pessoa ou pelo Worker antes de virar uma resposta. */
export class AssistantStreamCancelledError extends Error {
  constructor(readonly receipt?: { succeeded: number }) {
    super("assistant_cancelled");
    this.name = "AssistantStreamCancelledError";
  }
}

function parseSseBlock(block: string): { event: string; data: string } | null {
  const lines = block.split("\n");
  const event = lines
    .find((line) => line.startsWith("event:"))
    ?.slice(6)
    .trim();
  const data = lines
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  return event ? { event, data } : null;
}

/** Lê a resposta viva do Assistente. O texto final continua autenticado pelo Worker; os eventos
 * intermediários só descrevem a etapa, nunca conteúdo da rotina. */
export async function streamAssistantChat(
  body: AssistantChatBody,
  options: { signal?: AbortSignal; onEvent?: (event: AssistantStreamEvent) => void } = {},
): Promise<AssistantChatResult> {
  const response = await fetch("/api/assistant/chat/stream", {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    signal: options.signal,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = (await response.json().catch(() => ({}))) as { error?: unknown };
    throw new ApiError(response.status, typeof error.error === "string" ? error.error : response.statusText);
  }
  if (!response.body) throw new ApiError(503, "assistant_stream_unavailable");
  if (response.headers.get("content-type")?.includes("application/json"))
    return response.json() as Promise<AssistantChatResult>;

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  for (;;) {
    const { done, value } = await reader.read();
    pending += decoder.decode(value, { stream: !done }).replace(/\r\n/g, "\n");
    let boundary = pending.indexOf("\n\n");
    while (boundary !== -1) {
      const parsed = parseSseBlock(pending.slice(0, boundary));
      pending = pending.slice(boundary + 2);
      boundary = pending.indexOf("\n\n");
      if (!parsed) continue;
      const data = JSON.parse(parsed.data || "{}") as Record<string, unknown>;
      if (
        parsed.event === "phase" &&
        (data.phase === "thinking" || data.phase === "reading_routine" || data.phase === "writing")
      )
        options.onEvent?.({ type: "phase", phase: data.phase });
      if (parsed.event === "heartbeat") options.onEvent?.({ type: "heartbeat" });
      if (parsed.event === "delta" && typeof data.text === "string" && data.text)
        options.onEvent?.({ type: "delta", text: data.text });
      if (parsed.event === "cancelled")
        throw new AssistantStreamCancelledError(data.receipt as { succeeded: number } | undefined);
      if (parsed.event === "error")
        throw new ApiError(503, typeof data.error === "string" ? data.error : "assistant_unavailable");
      if (parsed.event === "result") return data as unknown as AssistantChatResult;
    }
    if (done) break;
  }
  throw new ApiError(503, "assistant_stream_ended");
}
export function useCheckout() {
  return useMutation({
    networkMode: "always",
    mutationFn: ({ cycle, return_to }: { cycle: BillingCycle; return_to?: "settings" }) => {
      if (isNativeApp()) throw new ApiError(409, "native_checkout_required");
      return api.post<{ url: string }>("/billing/checkout", { cycle, ...(return_to ? { return_to } : {}) });
    },
  });
}
export function useBillingPortal() {
  return useMutation({ networkMode: "always", mutationFn: () => api.post<{ url: string }>("/billing/portal", {}) });
}

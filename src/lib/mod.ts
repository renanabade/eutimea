import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { User } from "@shared/types";
import type {
  ModSupportTicketCounts,
  ModSupportTicketDetail,
  ModSupportTicketSummary,
  SupportStatus,
  SupportTicketMessage,
} from "@shared/support";
import { api } from "./api";

export interface ModDashboard {
  generated_at: string;
  overview: {
    total_users: number;
    new_users_30d: number;
    activated_users: number;
    activation_rate: number;
    active_subscribers: number;
    mrr: number | null;
    mrr_currency: string | null;
    mrr_available: boolean;
    churn: number | null;
    cac: number | null;
    ltv_cac: number | null;
  };
  plans: Array<{
    price_id: string | null;
    status: string;
    subscribers: number;
    price: { mrr: number; currency: string; cycle: "monthly" | "annual" | "other" } | null;
  }>;
  regions: Array<{ region: string; users: number }>;
  locales: Array<{ locale: string; users: number }>;
  statuses: Array<{ status: string; subscribers: number }>;
  subscribers: Array<{
    user_id: string;
    display_name: string | null;
    region: string | null;
    status: string;
    price_id: string | null;
    current_period_end: string | null;
    cancel_at_period_end: number;
    created_at: string;
    email: string | null;
  }>;
  unavailable: { churn: string; cac: string; ltv_cac: string };
}

export function useModDashboard(user: User | null | undefined) {
  return useQuery({
    queryKey: ["mod", "dashboard"],
    queryFn: () => api.get<ModDashboard>("/mod/dashboard"),
    enabled: user?.role === "mod",
    staleTime: 60_000,
  });
}

export interface ModSuggestion {
  id: string;
  text: string;
  created_at: string;
  display_name: string | null;
}

export function useModSuggestions(user: User | null | undefined) {
  return useQuery({
    queryKey: ["mod", "suggestions"],
    queryFn: () => api.get<{ suggestions: ModSuggestion[] }>("/mod/suggestions"),
    enabled: user?.role === "mod",
  });
}

/** Uma linha da lista de espera do app de celular (/app). Tudo aqui é DADO DE PESSOA
 *  (CONTRACTS §8): e-mail e contato saem na tela como vieram, nunca por t(). */
export interface ModWaitlistEntry {
  id: string;
  email: string;
  contact_channel: string;
  contact: string | null;
  /** null = não respondeu "qual celular?" na confirmação (migração 0044) */
  platform: string | null;
  locale: string | null;
  created_at: number;
}

export function useModWaitlist(user: User | null | undefined) {
  return useQuery({
    queryKey: ["mod", "waitlist"],
    queryFn: () => api.get<{ waitlist: ModWaitlistEntry[] }>("/mod/waitlist"),
    enabled: user?.role === "mod",
  });
}

export function useModTickets(user: User | null | undefined, status: SupportStatus | "all") {
  const qs = status === "all" ? "" : `?status=${encodeURIComponent(status)}`;
  return useQuery({
    queryKey: ["mod", "tickets", status],
    queryFn: () => api.get<{ tickets: ModSupportTicketSummary[]; counts: ModSupportTicketCounts }>(`/mod/tickets${qs}`),
    enabled: user?.role === "mod",
    staleTime: 15_000,
  });
}

export function useModTicketDetail(user: User | null | undefined, id: string | null) {
  return useQuery({
    queryKey: ["mod", "ticket", id],
    queryFn: () =>
      api.get<{ ticket: ModSupportTicketDetail; messages: SupportTicketMessage[] }>(
        `/mod/tickets/${encodeURIComponent(id!)}`,
      ),
    enabled: user?.role === "mod" && !!id,
  });
}

export function useModReplyTicket() {
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: ({
      id,
      body,
      status,
      notify_email,
    }: {
      id: string;
      body: string;
      status?: SupportStatus;
      notify_email?: boolean;
    }) =>
      api.post<{ message: SupportTicketMessage; status: SupportStatus; resolved_at: string | null; emailed: boolean }>(
        `/mod/tickets/${encodeURIComponent(id)}/reply`,
        { body, status, notify_email },
      ),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: ["mod", "tickets"] });
      void qc.invalidateQueries({ queryKey: ["mod", "ticket", vars.id] });
    },
  });
}

export function useModUpdateTicketStatus() {
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: ({ id, status }: { id: string; status: SupportStatus }) =>
      api.patch<{ id: string; status: SupportStatus; resolved_at: string | null }>(
        `/mod/tickets/${encodeURIComponent(id)}/status`,
        { status },
      ),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: ["mod", "tickets"] });
      void qc.invalidateQueries({ queryKey: ["mod", "ticket", vars.id] });
    },
  });
}

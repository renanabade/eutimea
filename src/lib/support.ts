// src/lib/support.ts — hooks da central de suporte (logado + formulário público).
import { Capacitor } from "@capacitor/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isNativeApp } from "./native";
import { api } from "./api";
import type {
  SupportCategory,
  SupportStatus,
  SupportTicketDetail,
  SupportTicketMessage,
  SupportTicketSummary,
} from "@shared/support";

export function collectSupportContext(locale: string): string {
  const platform = isNativeApp() ? Capacitor.getPlatform() : "web";
  const viewport = typeof window !== "undefined" ? `${window.innerWidth}x${window.innerHeight}` : "";
  const path = typeof window !== "undefined" ? window.location.pathname : "";
  return JSON.stringify({ platform, locale, viewport, path });
}

export function useSupportTickets(enabled = true) {
  return useQuery({
    queryKey: ["support", "tickets"],
    queryFn: () => api.get<{ tickets: SupportTicketSummary[] }>("/support/tickets"),
    enabled,
    staleTime: 30_000,
  });
}

export function useSupportTicketDetail(id: string | null) {
  return useQuery({
    queryKey: ["support", "ticket", id],
    queryFn: () =>
      api.get<{ ticket: SupportTicketDetail; messages: SupportTicketMessage[] }>(
        `/support/tickets/${encodeURIComponent(id!)}`,
      ),
    enabled: !!id,
  });
}

export function useCreateSupportTicket() {
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: (body: { category: SupportCategory; subject: string; message: string; app_context?: string }) =>
      api.post<{ ticket: SupportTicketSummary }>("/support/tickets", body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["support", "tickets"] });
    },
  });
}

export function useReplySupportTicket(id: string) {
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: (body: { body: string }) =>
      api.post<{ message: SupportTicketMessage; status: SupportStatus }>(
        `/support/tickets/${encodeURIComponent(id)}/messages`,
        body,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["support", "tickets"] });
      void qc.invalidateQueries({ queryKey: ["support", "ticket", id] });
    },
  });
}

export function useCreatePublicSupportTicket() {
  return useMutation({
    networkMode: "always",
    mutationFn: (body: {
      email: string;
      name?: string;
      category: SupportCategory;
      subject: string;
      message: string;
      locale?: string;
      turnstile_token?: string;
    }) => api.post<{ protocol: string; status: SupportStatus }>("/public/support/tickets", body),
  });
}

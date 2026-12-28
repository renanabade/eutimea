// src/lib/suggestions.ts — canal de sugestões do beta via TanStack Query.
// Mutação só-de-escrita: não há leitura no cliente (sugestão é caixa de entrada, não lista),
// então nada a invalidar. Erros calmos ficam na UI (SettingsPage).

import { useMutation } from "@tanstack/react-query";
import type { CreateSuggestion } from "@shared/schemas";
import { api } from "./api";

export function useSendSuggestion() {
  return useMutation({
    networkMode: "always",
    mutationFn: (body: CreateSuggestion) => api.post<{ ok: true }>("/suggestions", body),
  });
}

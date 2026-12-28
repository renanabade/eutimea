// src/lib/suggestions.ts: beta suggestion channel via TanStack Query. Write-only mutation: there is no read on the
// client (a suggestion is an inbox, not a list), so nothing to invalidate. Calm errors stay in the UI
// (SettingsPage).

import { useMutation } from "@tanstack/react-query";
import type { CreateSuggestion } from "@shared/schemas";
import { api } from "./api";

export function useSendSuggestion() {
  return useMutation({
    networkMode: "always",
    mutationFn: (body: CreateSuggestion) => api.post<{ ok: true }>("/suggestions", body),
  });
}

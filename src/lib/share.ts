// src/lib/share.ts — compartilhamento de fonte entre contas (TanStack Query sobre as rotas de
// worker/routes/share.ts). Só CONSOME os endpoints já testados (§9); nenhuma regra de papel vive
// aqui. Link de convite + membros (lado do dono) e prévia/aceite (lado do convidado).

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Source, SourceMember } from "@shared/types";
import { api } from "./api";
import { useLocalTaskMembers } from "./tasks";

export interface InviteLink {
  token: string;
  expires_at: string;
}

export interface InvitePreview {
  title: string; // dado do usuário (nome da fonte/nó) — verbatim, nunca i18n
  owner_name: string | null; // display_name de quem convidou
  source_id?: string; // fonte compartilhada (ausente num convite de Caderno)
  target?: string; // destino pós-aceite p/ o Caderno (/writing); fonte usa source_id
  already: boolean; // já é membro/dono
  mode?: "copy"; // ausente = colaboração; copy = fonte independente
}

// --- lado do DONO: link de convite ---------------------------------------------------

/** Link vivo atual da fonte (ou null). `enabled` evita bater o endpoint em fonte não-dono. */
export function useInviteLink(sourceId: string, enabled = true) {
  return useQuery({
    queryKey: ["invite-link", sourceId],
    queryFn: () => api.get<{ link: InviteLink | null }>(`/sources/${sourceId}/invite`),
    select: (d) => d.link,
    enabled,
  });
}

/** (Re)cria o link — recriar REVOGA o anterior (1 link vivo por fonte, backend). */
export function useCreateInvite(sourceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<InviteLink>(`/sources/${sourceId}/invite`, {}),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["invite-link", sourceId] }),
  });
}

/** Revoga o link (membros que já entraram continuam). */
export function useRevokeInvite(sourceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.del<{ deleted: boolean }>(`/sources/${sourceId}/invite`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["invite-link", sourceId] }),
  });
}

// --- membros (dono + convidados) -----------------------------------------------------

/** Membros da fonte (dono + convidados). Nome de exibição, nunca e-mail. */
export function useMembers(sourceId: string, enabled: boolean, sourceType: Source["type"]) {
  const localEnabled = enabled && sourceType === "tasks";
  const local = useLocalTaskMembers(sourceId, localEnabled);
  const remote = useQuery({
    queryKey: ["members", sourceId],
    queryFn: () => api.get<{ members: SourceMember[] }>(`/sources/${sourceId}/members`),
    select: (d) => d.members,
    enabled,
  });
  if (!enabled) return { ...remote, data: undefined };
  // A lista vazia é válida em Tarefas; outras fontes não pertencem a esta réplica.
  return localEnabled && local.data
    ? { ...remote, data: local.data, isLoading: false, isPending: false, status: "success" as const }
    : remote;
}

/** Remove um membro (dono remove qualquer um; membro remove a si mesmo = sair). */
export function useRemoveMember(sourceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api.del<{ deleted: boolean }>(`/sources/${sourceId}/members/${userId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["members", sourceId] });
      void qc.invalidateQueries({ queryKey: ["sources"] }); // sair remove a fonte da minha lista
    },
  });
}

// --- lado do CONVIDADO: prévia + aceite ----------------------------------------------

export interface PublicInvitePreview {
  title: string; // nome da lista — dado do usuário, verbatim (nunca i18n)
  owner_name: string | null; // display_name de quem convidou
  mode?: "copy";
}

export interface SourceTransfer {
  from_user_id: string;
  to_user_id: string;
  from_name?: string | null;
  to_name?: string | null;
  expires_at: string;
  me_target?: boolean;
}

export function useSourceTransfer(sourceId: string, enabled = true) {
  return useQuery({
    queryKey: ["source-transfer", sourceId],
    queryFn: () => api.get<{ transfer: SourceTransfer | null }>(`/sources/${sourceId}/transfer`),
    select: (response) => response.transfer,
    enabled,
  });
}

export function useCreateSourceTransfer(sourceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (toUserId: string) =>
      api.post<{ transfer: SourceTransfer }>(`/sources/${sourceId}/transfer`, { to_user_id: toUserId }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["source-transfer", sourceId] }),
  });
}

export function useCancelSourceTransfer(sourceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.del<{ deleted: boolean }>(`/sources/${sourceId}/transfer`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["source-transfer", sourceId] }),
  });
}

export function useAcceptSourceTransfer(sourceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ source_id: string; transferred: boolean }>(`/sources/${sourceId}/transfer/accept`, {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["sources"] });
      void qc.invalidateQueries({ queryKey: ["members", sourceId] });
      void qc.invalidateQueries({ queryKey: ["source-transfer", sourceId] });
    },
  });
}

export function useCopyInviteLink(sourceId: string, enabled = true) {
  return useQuery({
    queryKey: ["copy-invite-link", sourceId],
    queryFn: () => api.get<{ link: InviteLink | null }>(`/sources/${sourceId}/copy-invite`),
    select: (d) => d.link,
    enabled,
  });
}

export function useCreateCopyInvite(sourceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<InviteLink>(`/sources/${sourceId}/copy-invite`, {}),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["copy-invite-link", sourceId] }),
  });
}

export function useRevokeCopyInvite(sourceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.del<{ deleted: boolean }>(`/sources/${sourceId}/copy-invite`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["copy-invite-link", sourceId] }),
  });
}

/** Prévia PÚBLICA do convite (SEM sessão): valida o token e traz o nome da lista + quem
 *  convida, pra tela deslogada de /invite não oferecer cadastro com token forjado/morto
 *  (achado #24). `retry:false` — 404 invite_invalid é resposta final, não erro pra insistir. */
export function usePublicInvitePreview(token: string, enabled = true) {
  return useQuery({
    queryKey: ["invite-public", token],
    queryFn: () => api.get<{ invite: PublicInvitePreview }>(`/invite-preview/${token}`),
    select: (d) => d.invite,
    enabled,
    retry: false,
    refetchOnWindowFocus: false, // convite é documento pontual, não dado vivo
  });
}

/** Prévia calma do convite (exige sessão — o backend testado devolve 401 sem ela). */
export function useInvitePreview(token: string, enabled = true) {
  return useQuery({
    queryKey: ["invite", token],
    queryFn: () => api.get<{ invite: InvitePreview }>(`/invites/${token}`),
    select: (d) => d.invite,
    enabled,
    retry: false,
    refetchOnWindowFocus: false, // convite é documento pontual, não dado vivo
  });
}

/** Entra como membro (idempotente). Devolve `source_id` (fonte) OU `target` (Caderno → /writing)
 *  p/ a navegação pós-aceite. Invalida sources + writing (o galho/fonte entra na minha lista). */
export function useAcceptInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (token: string) =>
      api.post<{ source_id?: string; target?: string; joined?: boolean; copied?: boolean }>(
        `/invites/${token}/accept`,
        {},
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["sources"] });
      void qc.invalidateQueries({ queryKey: ["completion"] });
      void qc.invalidateQueries({ queryKey: ["note_pages"] });
    },
  });
}

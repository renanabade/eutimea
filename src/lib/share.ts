// src/lib/share.ts: source sharing between accounts (TanStack Query over the routes of worker/routes/share.ts).
// Only CONSUMES the already tested endpoints (§9); no role rule lives here. Invite link + members (owner side) and
// preview/accept (guest side).

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Source, SourceMember } from "@shared/types";
import { api } from "./api";
import { useLocalTaskMembers } from "./tasks";

export interface InviteLink {
  token: string;
  expires_at: string;
}

export interface InvitePreview {
  title: string; // user data (source/node name): verbatim, never i18n
  owner_name: string | null; // display_name of who sent the invite
  source_id?: string; // shared source (absent in a Notebook invite)
  target?: string; // post-accept destination for the Notebook (/writing); a source uses source_id
  already: boolean; // already a member/owner
  mode?: "copy"; // absent = collaboration; copy = independent source
}

// --- OWNER side: invite link ---

/** Current live link of the source (or null). `enabled` avoids hitting the endpoint on a non-owned source. */
export function useInviteLink(sourceId: string, enabled = true) {
  return useQuery({
    queryKey: ["invite-link", sourceId],
    queryFn: () => api.get<{ link: InviteLink | null }>(`/sources/${sourceId}/invite`),
    select: (d) => d.link,
    enabled,
  });
}

/** (Re)creates the link: recreating REVOKES the previous one (1 live link per source, backend). */
export function useCreateInvite(sourceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<InviteLink>(`/sources/${sourceId}/invite`, {}),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["invite-link", sourceId] }),
  });
}

/** Revokes the link (members who already joined remain). */
export function useRevokeInvite(sourceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.del<{ deleted: boolean }>(`/sources/${sourceId}/invite`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["invite-link", sourceId] }),
  });
}

// --- members (owner + guests) ---

/** Source members (owner + guests). Display name, never email. */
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
  // The empty list is valid in Tasks; other sources do not belong to this replica.
  return localEnabled && local.data
    ? { ...remote, data: local.data, isLoading: false, isPending: false, status: "success" as const }
    : remote;
}

/** Removes a member (owner removes anyone; a member removes themself = leave). */
export function useRemoveMember(sourceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api.del<{ deleted: boolean }>(`/sources/${sourceId}/members/${userId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["members", sourceId] });
      void qc.invalidateQueries({ queryKey: ["sources"] }); // leaving removes the source from my list
    },
  });
}

// --- GUEST side: preview + accept ---

export interface PublicInvitePreview {
  title: string; // list name: user data, verbatim (never i18n)
  owner_name: string | null; // display_name of who sent the invite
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

/**
 * PUBLIC invite preview (NO session): validates the token and returns the list name + who invites, so the
 * logged-out /invite screen does not offer sign-up with a forged/dead token (finding #24). `retry:false`: 404
 * invite_invalid is a final answer, not an error to retry.
 */
export function usePublicInvitePreview(token: string, enabled = true) {
  return useQuery({
    queryKey: ["invite-public", token],
    queryFn: () => api.get<{ invite: PublicInvitePreview }>(`/invite-preview/${token}`),
    select: (d) => d.invite,
    enabled,
    retry: false,
    refetchOnWindowFocus: false, // an invite is a one-off document, not live data
  });
}

/** Calm invite preview (requires a session: the tested backend returns 401 without it). */
export function useInvitePreview(token: string, enabled = true) {
  return useQuery({
    queryKey: ["invite", token],
    queryFn: () => api.get<{ invite: InvitePreview }>(`/invites/${token}`),
    select: (d) => d.invite,
    enabled,
    retry: false,
    refetchOnWindowFocus: false, // an invite is a one-off document, not live data
  });
}

/**
 * Joins as a member (idempotent). Returns `source_id` (source) OR `target` (Notebook → /writing) for the
 * post-accept navigation. Invalidates sources + writing (the branch/source joins my list).
 */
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

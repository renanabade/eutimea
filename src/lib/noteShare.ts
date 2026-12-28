// src/lib/noteShare.ts: sharing a Notebook PAGE/FOLDER between accounts (TanStack Query over
// worker/routes/writing.ts). Mirrors src/lib/share.ts (sources), but the unit is the note_pages NODE. Only CONSUMES
// the §9-tested endpoints (tests/noteShare.test.ts); no role rule lives here. Invite accept/preview reuse the SAME
// /invite/:token as sources (src/lib/share.ts).

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { NotePageMember } from "@shared/types";
import { api } from "./api";
import type { InviteLink } from "./share";

// --- OWNER side: the node's invite link ---

/** The node's live link (or null). `enabled` avoids hitting the endpoint for a node that is not mine. */
export function useNoteInviteLink(pageId: string, enabled = true) {
  return useQuery({
    queryKey: ["note-invite-link", pageId],
    queryFn: () => api.get<{ link: InviteLink | null }>(`/writing/${pageId}/invite`),
    select: (d) => d.link,
    enabled,
  });
}

/** (Re)creates the link: recreating REVOKES the previous one (1 live link per node, backend). */
export function useCreateNoteInvite(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<InviteLink>(`/writing/${pageId}/invite`, {}),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["note-invite-link", pageId] }),
  });
}

/** Revokes the link (members who already joined remain). */
export function useRevokeNoteInvite(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.del<{ deleted: boolean }>(`/writing/${pageId}/invite`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["note-invite-link", pageId] }),
  });
}

// --- members (owner + guests) ---

/** Node members (owner + invitees). Display name, never email. */
export function useNoteMembers(pageId: string, enabled = true) {
  return useQuery({
    queryKey: ["note-members", pageId],
    queryFn: () => api.get<{ members: NotePageMember[] }>(`/writing/${pageId}/members`),
    select: (d) => d.members,
    enabled,
  });
}

/** Removes a member (owner removes anyone; a member removes themself = leave). */
export function useRemoveNoteMember(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api.del<{ deleted: boolean }>(`/writing/${pageId}/members/${userId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["note-members", pageId] });
      void qc.invalidateQueries({ queryKey: ["note_pages"] }); // leaving removes the branch from my tree
    },
  });
}

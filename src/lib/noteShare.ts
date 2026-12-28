// src/lib/noteShare.ts — compartilhar PÁGINA/PASTA do Caderno entre contas (TanStack Query sobre
// worker/routes/writing.ts). Espelha src/lib/share.ts (fontes), mas a unidade é o NÓ note_pages.
// Só CONSOME os endpoints §9-testados (tests/noteShare.test.ts); nenhuma regra de papel vive aqui.
// O aceite/prévia do convite reusam o MESMO /invite/:token das fontes (src/lib/share.ts).

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { NotePageMember } from "@shared/types";
import { api } from "./api";
import type { InviteLink } from "./share";

// --- lado do DONO: link de convite do nó ---------------------------------------------

/** Link vivo do nó (ou null). `enabled` evita bater o endpoint em nó que não é meu. */
export function useNoteInviteLink(pageId: string, enabled = true) {
  return useQuery({
    queryKey: ["note-invite-link", pageId],
    queryFn: () => api.get<{ link: InviteLink | null }>(`/writing/${pageId}/invite`),
    select: (d) => d.link,
    enabled,
  });
}

/** (Re)cria o link — recriar REVOGA o anterior (1 link vivo por nó, backend). */
export function useCreateNoteInvite(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<InviteLink>(`/writing/${pageId}/invite`, {}),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["note-invite-link", pageId] }),
  });
}

/** Revoga o link (membros que já entraram continuam). */
export function useRevokeNoteInvite(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.del<{ deleted: boolean }>(`/writing/${pageId}/invite`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["note-invite-link", pageId] }),
  });
}

// --- membros (dono + convidados) -----------------------------------------------------

/** Membros do nó (dono + convidados). Nome de exibição, nunca e-mail. */
export function useNoteMembers(pageId: string, enabled = true) {
  return useQuery({
    queryKey: ["note-members", pageId],
    queryFn: () => api.get<{ members: NotePageMember[] }>(`/writing/${pageId}/members`),
    select: (d) => d.members,
    enabled,
  });
}

/** Remove um membro (dono remove qualquer um; membro remove a si mesmo = sair). */
export function useRemoveNoteMember(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api.del<{ deleted: boolean }>(`/writing/${pageId}/members/${userId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["note-members", pageId] });
      void qc.invalidateQueries({ queryKey: ["note_pages"] }); // sair tira o galho da minha árvore
    },
  });
}

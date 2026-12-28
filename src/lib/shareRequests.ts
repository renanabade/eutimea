// src/lib/shareRequests.ts — compartilhar com um amigo (worker/routes/shareRequests.ts, CONTRACTS §13):
// o dono convida, o amigo aceita ou recusa. O amigo é indicado pelo id da amizade.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SourceType } from "@shared/types";
import { api } from "./api";
import { useLocalSession } from "./sessionMode";

export interface ShareFriend {
  id: string;
  name: string | null;
  avatar: string | null;
  status: "none" | "pending" | "member";
}

export interface ShareRequest {
  id: string;
  type: SourceType;
  title: string; // nome da fonte: dado da pessoa, nunca i18n
  from_name: string | null;
  from_avatar: string | null;
}

export const SHARE_REQUESTS_KEY = ["share-requests"] as const;
const friendsKey = (sourceId: string) => ["share-friends", sourceId] as const;

/** Os amigos do dono e a situação de cada um nesta fonte. */
export function useShareFriends(sourceId: string) {
  return useQuery({
    queryKey: friendsKey(sourceId),
    queryFn: () => api.get<{ friends: ShareFriend[] }>(`/sources/${sourceId}/friend-requests`),
    select: (data) => data.friends,
  });
}

/** Convida o amigo, ou desiste do convite que ainda espera resposta. */
export function useSetShareRequest(sourceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ friendId, invite }: { friendId: string; invite: boolean }) =>
      invite
        ? api.post<unknown>(`/sources/${sourceId}/friend-requests`, { friend_id: friendId })
        : api.del<unknown>(`/sources/${sourceId}/friend-requests/${friendId}`),
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: friendsKey(sourceId) }),
        // O amigo pode ter acabado de aceitar.
        qc.invalidateQueries({ queryKey: ["members", sourceId] }),
      ]),
  });
}

/** Convites de amigos esperando a minha resposta. */
export function useShareRequests() {
  const local = useLocalSession();
  return useQuery({
    queryKey: SHARE_REQUESTS_KEY,
    enabled: !local,
    queryFn: () => api.get<{ requests: ShareRequest[] }>("/share-requests"),
    select: (data) => data.requests,
  });
}

export function useAnswerShareRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, accept }: { id: string; accept: boolean }) =>
      api.post<{ source_id?: string }>(`/share-requests/${id}/${accept ? "accept" : "decline"}`, {}),
    onSuccess: async (_result, { accept }) => {
      if (!accept) return;
      void qc.invalidateQueries({ queryKey: ["completion"] });
      await qc.invalidateQueries({ queryKey: ["sources"] });
    },
    // Também depois de erro: o convite pode ter sido cancelado enquanto a tela estava aberta.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: SHARE_REQUESTS_KEY });
    },
  });
}

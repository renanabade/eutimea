// src/lib/shareRequests.ts: share with a friend (worker/routes/shareRequests.ts, CONTRACTS §13): the owner invites,
// the friend accepts or declines. The friend is identified by the friendship id.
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
  title: string; // source name: the person's data, never i18n
  from_name: string | null;
  from_avatar: string | null;
}

export const SHARE_REQUESTS_KEY = ["share-requests"] as const;
const friendsKey = (sourceId: string) => ["share-friends", sourceId] as const;

/** The owner's friends and each one's status on this source. */
export function useShareFriends(sourceId: string) {
  return useQuery({
    queryKey: friendsKey(sourceId),
    queryFn: () => api.get<{ friends: ShareFriend[] }>(`/sources/${sourceId}/friend-requests`),
    select: (data) => data.friends,
  });
}

/** Invites the friend, or withdraws the invitation still awaiting a response. */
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
        // The friend may have just accepted.
        qc.invalidateQueries({ queryKey: ["members", sourceId] }),
      ]),
  });
}

/** Friends' invitations waiting for my answer. */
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
    // Also after an error: the invitation may have been cancelled while the screen was open.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: SHARE_REQUESTS_KEY });
    },
  });
}

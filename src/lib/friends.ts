// src/lib/friends.ts: friends by invitation (worker/routes/friends.ts, ARCHITECTURE §13).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { shareInviteUrl } from "./native";

export interface Friend {
  id: string;
  name: string | null;
  avatar?: string | null;
  /** The friend chose not to show progress: the three fields come as null. */
  hidden: boolean;
  streak: number | null;
  level: number | null;
  today: boolean | null;
  /** Consecutive days on which both counted the day (null if the friend hides progress). */
  together: number | null;
  /** Days this week on which both counted the day (duo challenge). */
  week_together: number | null;
  /** XP earned in the friend's current week (null if they hide progress). */
  week_xp: number | null;
  nudged_me: boolean;
  i_nudged: boolean;
}

/** Weekly duo challenge: the best progress with a friend, the goal and the XP it yields. */
export interface FriendsDuo {
  days: number;
  target: number;
  complete: boolean;
  xp: number;
}

export const FRIENDS_KEY = ["friends"] as const;

export function useFriends(enabled = true) {
  return useQuery({
    queryKey: FRIENDS_KEY,
    enabled,
    queryFn: () => api.get<{ friends: Friend[]; limit: number; duo?: FriendsDuo }>("/friends/list"),
  });
}

/**
 * The account's own invite link (always the same) as a full URL. `rotate` generates a new one, and the previous one
 * stops working.
 */
export function useCreateFriendInvite() {
  return useMutation({
    mutationFn: async (options: { rotate?: boolean } = {}) => {
      const { token } = await api.post<{ token: string }>("/friends/invite", options.rotate ? { rotate: true } : {});
      return shareInviteUrl(`/friend/${token}`);
    },
  });
}

export function useRemoveFriend() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<{ ok: true }>(`/friends/${id}`),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: FRIENDS_KEY });
    },
  });
}

export function useAcceptFriend() {
  return useMutation({
    mutationFn: (token: string) => api.post<{ ok: true; name: string | null }>("/friends/accept", { token }),
  });
}

/** Public invite preview (no session): who invited. */
export function useFriendPreview(token: string) {
  return useQuery({
    queryKey: ["friend-preview", token],
    enabled: !!token,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: () => api.get<{ name: string | null; avatar?: string | null }>(`/friend-preview/${token}`),
  });
}

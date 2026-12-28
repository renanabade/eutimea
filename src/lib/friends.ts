// src/lib/friends.ts — amigos por convite (worker/routes/friends.ts, ARCHITECTURE §13).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { shareInviteUrl } from "./native";

export interface Friend {
  id: string;
  name: string | null;
  avatar?: string | null;
  /** O amigo escolheu não mostrar o progresso: os três campos vêm nulos. */
  hidden: boolean;
  streak: number | null;
  level: number | null;
  today: boolean | null;
  /** Dias seguidos em que os dois contaram o dia (null se o amigo esconde o progresso). */
  together: number | null;
  /** Dias desta semana em que os dois contaram o dia (desafio em dupla). */
  week_together: number | null;
  /** XP ganho na semana corrente do amigo (null se ele esconde o progresso). */
  week_xp: number | null;
  nudged_me: boolean;
  i_nudged: boolean;
}

/** Desafio da semana em dupla: o melhor progresso com um amigo, a meta e o XP que rende. */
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

/** O link de convite da própria conta (sempre o mesmo) como URL completa. `rotate` gera um novo,
 *  e o anterior para de valer. */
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

/** Prévia pública do convite (sem sessão): quem convidou. */
export function useFriendPreview(token: string) {
  return useQuery({
    queryKey: ["friend-preview", token],
    enabled: !!token,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: () => api.get<{ name: string | null; avatar?: string | null }>(`/friend-preview/${token}`),
  });
}

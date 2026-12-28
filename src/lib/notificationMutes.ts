// "Não notificar" por item (#73), sincronizado entre aparelhos.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useAuth } from "./auth";

const KEY = ["notification-mutes"] as const;

export function useNotificationMutes() {
  const { data: user } = useAuth();
  return useQuery({
    queryKey: KEY,
    enabled: !!user,
    staleTime: 60_000,
    queryFn: async () => new Set((await api.get<{ keys: string[] }>("/notifications/mutes")).keys),
  });
}

export function useToggleMute() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ itemKey, muted }: { itemKey: string; muted: boolean }) =>
      muted
        ? api.put("/notifications/mutes", { item_key: itemKey })
        : api.del("/notifications/mutes", { item_key: itemKey }),
    onMutate: ({ itemKey, muted }) => {
      const previous = qc.getQueryData<Set<string>>(KEY);
      const next = new Set(previous ?? []);
      if (muted) next.add(itemKey);
      else next.delete(itemKey);
      qc.setQueryData(KEY, next);
      return { previous };
    },
    onError: (_error, _vars, context) => {
      if (context?.previous) qc.setQueryData(KEY, context.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}

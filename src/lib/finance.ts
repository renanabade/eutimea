import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CreateAccount,
  CreateBook,
  CreateSubscription,
  CreateTransaction,
  UpdateAccount,
  UpdateBook,
  UpdateSubscription,
  UpdateTransaction,
} from "@shared/finance/contracts";
import { useAuth } from "./auth";
import type { Budgets } from "@shared/finance/budget";
import { api } from "./api";
import { financeRuntime, type FinanceConnection } from "@/features/finance/local/runtime";
import { FinanceLocalError, type FinanceLocalChange } from "@/features/finance/local/store";

export type { Account, Book, Overview, Subscription, Transaction } from "@shared/finance/contracts";
export { isoMais, mesMais, proximaOcorrencia, resumirMes } from "@shared/finance/calculations";
export type { FatiaCategoria, ResumoMes } from "@shared/finance/calculations";

const empty: FinanceConnection = {
  ready: false,
  pending: 0,
  blocked: 0,
  error: null,
  online: false,
  syncing: false,
  opening: true,
  revision: 0,
};
const emptySnapshot = () => empty,
  emptySubscribe = () => () => {};

export function useFinanceConnection() {
  const { data: user } = useAuth();
  const runtime = useMemo(() => (user ? financeRuntime(user) : null), [user?.id]);
  const state = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.snapshot ?? emptySnapshot);
  useEffect(() => {
    if (runtime) void runtime.start();
  }, [runtime]);
  return { runtime, state, userId: user?.id };
}

export function useFinanceOverview(book: string | null, month: string, enabled = true) {
  const { runtime, state, userId } = useFinanceConnection();
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["finance", userId] });
  }, [qc, userId, state.revision]);
  return useQuery({
    queryKey: ["finance", userId, "overview", book ?? "default", month],
    enabled: enabled && !!runtime && state.ready,
    networkMode: "always",
    retry: false,
    queryFn: async () => (await runtime!.store()).overview({ book, month }),
  });
}

// All twelve editor actions append to the same durable queue, including while offline.
function useWrite<V>(change: (variables: V) => FinanceLocalChange) {
  const { runtime } = useFinanceConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async (variables: V) => {
      if (!runtime) throw new FinanceLocalError("locked");
      return runtime.write(change(variables));
    },
  });
}
export function useCreateBook() {
  const { runtime } = useFinanceConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async (data: CreateBook) => {
      if (!runtime) throw new FinanceLocalError("locked");
      const { id } = await runtime.write({ type: "book.create", id: crypto.randomUUID(), data });
      return { id };
    },
  });
}
export const useUpdateBook = () =>
  useWrite(({ id, ...data }: UpdateBook & { id: string }) => ({ type: "book.update", id, data }));
export const useDeleteBook = () => useWrite((id: string) => ({ type: "book.delete", id }));
export const useCreateAccount = () =>
  useWrite((data: CreateAccount) => ({ type: "account.create", id: crypto.randomUUID(), data }));
export const useUpdateAccount = () =>
  useWrite(({ id, ...data }: UpdateAccount & { id: string }) => ({ type: "account.update", id, data }));
export const useDeleteAccount = () => useWrite((id: string) => ({ type: "account.delete", id }));
export const useCreateTransaction = () =>
  useWrite((data: CreateTransaction) => ({ type: "transaction.create", id: crypto.randomUUID(), data }));
export const useUpdateTransaction = () =>
  useWrite(({ id, ...data }: UpdateTransaction & { id: string }) => ({ type: "transaction.update", id, data }));
export const useDeleteTransaction = () => useWrite((id: string) => ({ type: "transaction.delete", id }));
export const useCreateSubscription = () =>
  useWrite((data: CreateSubscription) => ({ type: "subscription.create", id: crypto.randomUUID(), data }));
export const useUpdateSubscription = () =>
  useWrite(({ id, ...data }: UpdateSubscription & { id: string }) => ({ type: "subscription.update", id, data }));
export const useDeleteSubscription = () => useWrite((id: string) => ({ type: "subscription.delete", id }));

/** Orçamento por categoria do livro (shared/finance/budget.ts). Fora da réplica do Financeiro de
 *  propósito: o documento do livro tem schema estrito nos clientes antigos. Lê do cache cifrado
 *  do aparelho enquanto a rede responde; gravar exige rede. */
export function useBookBudgets(bookId: string | null | undefined) {
  return useQuery({
    queryKey: ["finance-budgets", bookId],
    enabled: !!bookId,
    queryFn: () =>
      api.get<{ budgets: Budgets }>(`/finance/books/${encodeURIComponent(bookId!)}/budgets`).then((r) => r.budgets),
  });
}

export function useSaveBookBudgets(bookId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (budgets: Budgets) =>
      api
        .put<{ budgets: Budgets }>(`/finance/books/${encodeURIComponent(bookId)}/budgets`, { budgets })
        .then((r) => r.budgets),
    onSuccess: (budgets) => qc.setQueryData(["finance-budgets", bookId], budgets),
  });
}

// src/lib/categories.ts — life-areas CRUD via TanStack Query.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Category } from "@shared/types";
import type { CreateCategory, UpdateCategory } from "@shared/schemas";
import { api } from "./api";
import { useLocalOrganization, useOrganizationConnection } from "./organization";

type CategoriesCache = { categories: Category[] };

function updateCategoriesCache(
  qc: ReturnType<typeof useQueryClient>,
  update: (categories: Category[]) => Category[],
): void {
  qc.setQueryData<CategoriesCache>(["categories"], (old) => (old ? { categories: update(old.categories) } : old));
}

export function useCategories() {
  const local = useLocalOrganization();
  const remote = useQuery({
    queryKey: ["categories"],
    queryFn: () => api.get<{ categories: Category[] }>("/categories"),
    select: (d) => d.categories,
  });
  // A ready database can still be loading its first view after navigation. Reporting an
  // empty successful list here makes an existing Area redirect before its rows are read.
  if (local.state.ready)
    return {
      ...remote,
      data: local.query.data?.categories ?? [],
      isLoading: local.query.isPending,
      isPending: local.query.isPending,
      isError: local.query.isError,
      status: local.query.status,
    };
  return remote;
}

export function useCreateCategory() {
  const qc = useQueryClient();
  const { runtime, state } = useOrganizationConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async (body: CreateCategory) => {
      if (runtime && state.ready) {
        const id = crypto.randomUUID();
        await runtime.write({ type: "category.create", id, data: body });
        return { category: (await (await runtime.store()).view()).categories.find((category) => category.id === id)! };
      }
      return api.post<{ category: Category }>("/categories", body);
    },
    onSuccess: ({ category }) => {
      updateCategoriesCache(qc, (categories) => [
        ...categories.filter((current) => current.id !== category.id),
        category,
      ]);
      return qc.invalidateQueries({ queryKey: ["categories"] });
    },
  });
}

export function useUpdateCategory() {
  const qc = useQueryClient();
  const { runtime, state } = useOrganizationConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async ({ id, ...body }: UpdateCategory & { id: string }) => {
      if (
        runtime &&
        state.ready &&
        (await (await runtime.store()).view()).categories.some((category) => category.id === id)
      ) {
        await runtime.write({ type: "category.update", id, data: body });
        return { category: (await (await runtime.store()).view()).categories.find((category) => category.id === id)! };
      }
      return api.patch<{ category: Category }>(`/categories/${id}`, body);
    },
    onSuccess: ({ category }) => {
      updateCategoriesCache(qc, (categories) =>
        categories.map((current) => (current.id === category.id ? category : current)),
      );
      return qc.invalidateQueries({ queryKey: ["categories"] });
    },
  });
}

export function useDeleteCategory() {
  const qc = useQueryClient();
  const { runtime, state } = useOrganizationConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async (id: string) => {
      if (
        runtime &&
        state.ready &&
        (await (await runtime.store()).view()).categories.some((category) => category.id === id)
      ) {
        await runtime.write({ type: "category.delete", id });
        return { deleted: true };
      }
      return api.del<{ deleted: boolean }>(`/categories/${id}`);
    },
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: ["categories"] });
      const prev = qc.getQueryData<CategoriesCache>(["categories"]);
      updateCategoriesCache(qc, (categories) => categories.filter((category) => category.id !== id));
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(["categories"], ctx.prev);
    },
    onSettled: async () => {
      // A first replica pull can finish after the HTTP fallback deleted the Area.
      // Pull again before letting that stale local snapshot replace the remote list.
      if (runtime && !state.ready) {
        await runtime.synchronize();
        await runtime.synchronize();
        await qc.invalidateQueries({ queryKey: ["organization-local"] });
      }
      await qc.invalidateQueries({ queryKey: ["categories"] });
      await qc.invalidateQueries({ queryKey: ["sources"] });
    },
  });
}

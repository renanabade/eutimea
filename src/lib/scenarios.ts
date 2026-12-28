// src/lib/scenarios.ts — ROTINAS TROCÁVEIS (perfis de rotina) no cliente.
// A "Rotina 1" é IMPLÍCITA (active = null); useScenarios lista só as EXTRAS. Trocar de rotina é uma
// LENTE: o filtro matchScenario mora na camada de coleta (Hoje/Áreas), o motor não muda.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useAuth } from "./auth";
import { isoDay } from "./dates";
import { GLOBAL_SCENARIO_TYPES, type Scenario, type SourceType } from "@shared/types";
import { useLocalOrganization, useOrganizationConnection } from "./organization";

const ME_KEY = ["auth", "me"] as const;

export function useScenarios() {
  const local = useLocalOrganization();
  const remote = useQuery({
    queryKey: ["scenarios"],
    queryFn: () => api.get<{ scenarios: Scenario[] }>("/scenarios"),
    select: (d) => d.scenarios,
  });
  if (local.state.ready)
    return {
      ...remote,
      data: local.query.data?.scenarios ?? [],
      isLoading: false,
      isPending: false,
      status: "success" as const,
    };
  return remote;
}

/** A rotina ATIVA do usuário (null = Rotina 1 implícita). */
export function useActiveScenario(): string | null {
  const { data: user } = useAuth();
  const local = useLocalOrganization();
  return local.state.ready ? (local.query.data?.activeScenarioId ?? null) : (user?.active_scenario_id ?? null);
}

export function useCreateScenario() {
  const qc = useQueryClient();
  const { runtime, state } = useOrganizationConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async (body: { name: string; mode: "blank" | "duplicate" }) => {
      if (body.mode === "blank" && runtime && state.ready) {
        const id = crypto.randomUUID();
        await runtime.write({ type: "scenario.create", id, data: { name: body.name } });
        return { scenario: (await (await runtime.store()).view()).scenarios.find((scenario) => scenario.id === id)! };
      }
      return api.post<{ scenario: Scenario }>("/scenarios", { ...body, today: isoDay(new Date()) });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["scenarios"] });
      void qc.invalidateQueries({ queryKey: ["sources"] });
      void qc.invalidateQueries({ queryKey: ME_KEY });
    },
  });
}

export function useRenameScenario() {
  const qc = useQueryClient();
  const { runtime, state } = useOrganizationConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async ({ id, name }: { id: string; name: string }) => {
      if (runtime && state.ready) {
        await runtime.write({ type: "scenario.rename", id, data: { name } });
        return { id, name };
      }
      return api.patch<{ id: string; name: string }>(`/scenarios/${id}`, { name });
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["scenarios"] }),
  });
}

export function useDeleteScenario() {
  const qc = useQueryClient();
  const { runtime, state } = useOrganizationConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async (id: string) => {
      if (runtime && state.ready) {
        await runtime.write({ type: "scenario.delete", id });
        return { deleted: true };
      }
      return api.del<{ deleted: boolean }>(`/scenarios/${id}`);
    },
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: ["scenarios"] });
      const prev = qc.getQueryData<{ scenarios: Scenario[] }>(["scenarios"]);
      qc.setQueryData<{ scenarios: Scenario[] }>(["scenarios"], (old) =>
        old ? { scenarios: old.scenarios.filter((s) => s.id !== id) } : old,
      );
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(["scenarios"], ctx.prev);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["scenarios"] });
      void qc.invalidateQueries({ queryKey: ["sources"] });
      void qc.invalidateQueries({ queryKey: ME_KEY });
    },
  });
}

export function useSetActiveScenario() {
  const qc = useQueryClient();
  const { data: user } = useAuth();
  const { runtime, state } = useOrganizationConnection();
  return useMutation({
    networkMode: "always",
    mutationFn: async (scenario_id: string | null) => {
      if (runtime && state.ready && user) {
        await runtime.write({ type: "active.set", id: user.id, data: { scenario_id } });
        return { active_scenario_id: scenario_id };
      }
      return api.patch<{ active_scenario_id: string | null }>("/scenarios/active/set", { scenario_id });
    },
    onSuccess: ({ active_scenario_id }) => {
      qc.setQueryData(ME_KEY, (old: ReturnType<typeof useAuth>["data"]) =>
        old ? { ...old, active_scenario_id } : old,
      );
      void qc.invalidateQueries({ queryKey: ME_KEY });
      void qc.invalidateQueries({ queryKey: ["sources"] });
    },
  });
}

/** Uma fonte casa com a rotina ATIVA? Compartilhada e globais (calendar/note) aparecem sempre;
 *  senão a etiqueta da fonte tem que bater com a rotina ativa (null = Rotina 1). */
export function matchScenario(
  s: { scenario_id: string | null; type: SourceType; shared_role?: "owner" | "member" },
  active: string | null,
): boolean {
  if (s.shared_role === "member") return true;
  if ((GLOBAL_SCENARIO_TYPES as string[]).includes(s.type)) return true;
  return (s.scenario_id ?? null) === (active ?? null);
}

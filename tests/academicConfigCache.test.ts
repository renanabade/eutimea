import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { useMutatePlannerConfig, useMutateTimetableConfig } from "../src/lib/sources";

const state = vi.hoisted(() => ({ client: null as unknown as QueryClient, local: true, source: {} as any }));
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQueryClient: () => state.client,
    useMutation: (options: any) => ({
      mutateAsync: (variables: any) => new actual.MutationObserver(state.client, options).mutate(variables),
    }),
  };
});
vi.mock("../src/lib/academic", () => ({
  useAcademicConnection: () => ({ runtime: { store: async () => ({ sources: async () => [state.source] }) } }),
  writeAcademicIfLocal: async () => state.local,
}));
vi.mock("../src/lib/api", () => ({ api: { patch: async () => ({ config: state.source.config, config_version: 2 }) } }));

beforeEach(() => {
  state.client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  state.local = true;
});
afterEach(() => state.client.clear());

describe("academic configuration cache before sync acknowledgement", () => {
  it.each([
    [
      "timetable",
      useMutateTimetableConfig,
      { op: "set_cycle", days: 14, anchor: "2026-09-28" },
      { timetable_cycle_days: 14, timetable_cycle_anchor: "2026-09-28" },
    ],
    [
      "planner",
      useMutatePlannerConfig,
      { op: "add_discipline", discipline: { key: "d1", label: "Study", color: "var(--cat-1)" } },
      { disciplines: [{ key: "d1", label: "Study", color: "var(--cat-1)" }] },
    ],
  ] as const)(
    "keeps a local %s edit visible while the server still has the preceding config",
    async (type, hook, mutation, config) => {
      const oldSource = { id: "synthetic", type, config: {}, items: [{ id: "keep" }] };
      state.source = { ...oldSource, config };
      const staleServer = vi.fn(async () => ({ sources: [oldSource] }));
      const observer = new QueryObserver(state.client, {
        queryKey: ["sources"],
        queryFn: staleServer,
        staleTime: Infinity,
      });
      const unsubscribe = observer.subscribe(() => {});
      await observer.refetch();
      staleServer.mockClear();
      try {
        await (hook("synthetic") as any).mutateAsync(mutation);
        expect(state.client.getQueryData<any>(["sources"]).sources[0]).toEqual(state.source);
        expect(staleServer).not.toHaveBeenCalled();
      } finally {
        unsubscribe();
      }
    },
  );

  it("refreshes server metadata after a direct HTTP timetable write", async () => {
    state.local = false;
    state.source = { id: "synthetic", type: "timetable", config: { timetable_cycle_days: 14 }, items: [] };
    const server = vi.fn(async () => ({ sources: [state.source] }));
    const observer = new QueryObserver(state.client, { queryKey: ["sources"], queryFn: server, staleTime: Infinity });
    const unsubscribe = observer.subscribe(() => {});
    await observer.refetch();
    server.mockClear();
    try {
      await (useMutateTimetableConfig("synthetic") as any).mutateAsync({
        op: "set_cycle",
        days: 14,
        anchor: "2026-09-28",
      });
      expect(server).toHaveBeenCalledOnce();
      expect(state.client.getQueryData<any>(["sources"]).sources[0].config).toEqual(state.source.config);
    } finally {
      unsubscribe();
    }
  });
});

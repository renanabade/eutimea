import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Source, SourceMember, User } from "../shared/types";
import { useMembers } from "../src/lib/share";

// The hook reads the external runtime snapshot. Server rendering has no subscription;
// use the actual snapshot, while retaining React and TanStack's real hooks/cache.
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));

afterEach(() => vi.unstubAllGlobals());

const owner: SourceMember = { user_id: "owner", name: "Dona sintética", role: "owner", me: true };
const editor: SourceMember = { user_id: "editor", name: "Editora sintética", role: "editor", me: false };

function cache() {
  vi.stubGlobal("navigator", { onLine: false });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["auth", "me"], { id: "owner" } as User);
  return qc;
}

function read(qc: QueryClient, sourceId: string, type: Source["type"], enabled = true) {
  let result: ReturnType<typeof useMembers> | undefined;
  function Probe() {
    result = useMembers(sourceId, enabled, type);
    return null;
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
  return result!;
}

describe("membros respeitam o domínio da réplica e o escopo do consumidor", () => {
  it("Calendário usa dono/editor remotos mesmo com resposta vazia da réplica de Tarefas", () => {
    const qc = cache();
    qc.setQueryData(["members", "calendar"], { members: [owner, editor] });
    qc.setQueryData(["tasks-local", "owner", "members", "calendar"], []);
    expect(read(qc, "calendar", "calendar").data).toEqual([owner, editor]);
    qc.clear();
  });

  it("uma fonte não suportada não herda membros locais nem quando o cache está preenchido", () => {
    const qc = cache();
    qc.setQueryData(["members", "rhythm"], { members: [owner] });
    qc.setQueryData(["tasks-local", "owner", "members", "rhythm"], [editor]);
    expect(read(qc, "rhythm", "rhythm").data).toEqual([owner]);
    qc.clear();
  });

  it("Tarefas conserva os membros locais ao abrir offline", () => {
    const qc = cache();
    qc.setQueryData(["members", "tasks"], { members: [owner] });
    qc.setQueryData(["tasks-local", "owner", "members", "tasks"], [owner, editor]);
    expect(read(qc, "tasks", "tasks").data).toEqual([owner, editor]);
    qc.clear();
  });

  it("lista local vazia em Tarefas não ressuscita membro revogado do cache remoto", () => {
    const qc = cache();
    qc.setQueryData(["members", "tasks"], { members: [owner, editor] });
    qc.setQueryData(["tasks-local", "owner", "members", "tasks"], []);
    expect(read(qc, "tasks", "tasks").data).toEqual([]);
    qc.clear();
  });

  it.each(["tasks", "calendar"] as const)("fonte %s desabilitada não reaproveita membros em cache", (type) => {
    const qc = cache();
    qc.setQueryData(["members", "source"], { members: [owner, editor] });
    qc.setQueryData(["tasks-local", "owner", "members", "source"], [editor]);
    expect(read(qc, "source", type, false).data).toBeUndefined();
    qc.clear();
  });

  it("trocar a fonte não reaproveita a lista local da anterior", () => {
    const qc = cache();
    qc.setQueryData(["tasks-local", "owner", "members", "first"], [owner, editor]);
    qc.setQueryData(["tasks-local", "owner", "members", "second"], [owner]);
    expect(read(qc, "first", "tasks").data).toEqual([owner, editor]);
    expect(read(qc, "second", "tasks").data).toEqual([owner]);
    qc.clear();
  });

  it("trocar a identidade não reaproveita a lista local da conta anterior", () => {
    const qc = cache();
    qc.setQueryData(["tasks-local", "owner", "members", "tasks"], [owner, editor]);
    expect(read(qc, "tasks", "tasks").data).toEqual([owner, editor]);
    qc.setQueryData(["auth", "me"], { id: "editor" } as User);
    qc.setQueryData(["tasks-local", "editor", "members", "tasks"], []);
    expect(read(qc, "tasks", "tasks").data).toEqual([]);
    qc.clear();
  });
});

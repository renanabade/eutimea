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

describe("members respect the replica domain and the consumer's scope", () => {
  it("Calendar uses remote owner/editor even with an empty response from the Tasks replica", () => {
    const qc = cache();
    qc.setQueryData(["members", "calendar"], { members: [owner, editor] });
    qc.setQueryData(["tasks-local", "owner", "members", "calendar"], []);
    expect(read(qc, "calendar", "calendar").data).toEqual([owner, editor]);
    qc.clear();
  });

  it("an unsupported source does not inherit local members, not even when the cache is filled", () => {
    const qc = cache();
    qc.setQueryData(["members", "rhythm"], { members: [owner] });
    qc.setQueryData(["tasks-local", "owner", "members", "rhythm"], [editor]);
    expect(read(qc, "rhythm", "rhythm").data).toEqual([owner]);
    qc.clear();
  });

  it("Tasks keeps local members when opening offline", () => {
    const qc = cache();
    qc.setQueryData(["members", "tasks"], { members: [owner] });
    qc.setQueryData(["tasks-local", "owner", "members", "tasks"], [owner, editor]);
    expect(read(qc, "tasks", "tasks").data).toEqual([owner, editor]);
    qc.clear();
  });

  it("an empty local list in Tasks does not revive a revoked member from the remote cache", () => {
    const qc = cache();
    qc.setQueryData(["members", "tasks"], { members: [owner, editor] });
    qc.setQueryData(["tasks-local", "owner", "members", "tasks"], []);
    expect(read(qc, "tasks", "tasks").data).toEqual([]);
    qc.clear();
  });

  it.each(["tasks", "calendar"] as const)("disabled source %s does not reuse cached members", (type) => {
    const qc = cache();
    qc.setQueryData(["members", "source"], { members: [owner, editor] });
    qc.setQueryData(["tasks-local", "owner", "members", "source"], [editor]);
    expect(read(qc, "source", type, false).data).toBeUndefined();
    qc.clear();
  });

  it("switching source does not reuse the previous one's local list", () => {
    const qc = cache();
    qc.setQueryData(["tasks-local", "owner", "members", "first"], [owner, editor]);
    qc.setQueryData(["tasks-local", "owner", "members", "second"], [owner]);
    expect(read(qc, "first", "tasks").data).toEqual([owner, editor]);
    expect(read(qc, "second", "tasks").data).toEqual([owner]);
    qc.clear();
  });

  it("switching identity does not reuse the previous account's local list", () => {
    const qc = cache();
    qc.setQueryData(["tasks-local", "owner", "members", "tasks"], [owner, editor]);
    expect(read(qc, "tasks", "tasks").data).toEqual([owner, editor]);
    qc.setQueryData(["auth", "me"], { id: "editor" } as User);
    qc.setQueryData(["tasks-local", "editor", "members", "tasks"], []);
    expect(read(qc, "tasks", "tasks").data).toEqual([]);
    qc.clear();
  });
});

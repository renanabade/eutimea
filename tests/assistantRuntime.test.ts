import { describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({ stream: vi.fn() }));
vi.mock("@/lib/store", () => ({ useUIStore: { getState: () => ({ setAssistantWorking: vi.fn() }) } }));
vi.mock("@/lib/region", () => ({ detectBrowserTimeZone: () => "America/Sao_Paulo" }));
vi.mock("@/lib/assistant", () => ({
  AssistantStreamCancelledError: class extends Error {},
  dispatchAssistantMutationConfirmed: vi.fn(),
  streamAssistantChat: transport.stream,
}));
vi.mock("@/lib/api", () => ({
  api: {
    get: async (path: string) =>
      path === "/assistant/conversations"
        ? {
            conversations: [
              { id: "a", title: "Conversa A" },
              { id: "b", title: "Conversa B" },
            ],
            next_cursor: null,
          }
        : { conversation: { id: path.split("/").at(-1) }, messages: [], next_before: null },
  },
}));

import { createAssistantRuntime } from "../src/features/assistant/assistantRuntime";

describe("assistant conversation retry", () => {
  it("keeps a failed request recoverable only in its own conversation", async () => {
    const runtime = createAssistantRuntime("synthetic-owner");
    try {
      transport.stream.mockRejectedValueOnce(new Error("connection lost"));
      await runtime.select("a");
      runtime.setDraft("Revisar a agenda");
      await runtime.send("pt");
      const failed = runtime.getSnapshot().retry;
      expect(failed?.conversation_id).toBe("a");
      expect(runtime.getSnapshot().error).toBe(true);

      await runtime.select("b");
      expect(runtime.getSnapshot().error).toBe(false);
      await runtime.refreshList();
      expect(runtime.getSnapshot().error).toBe(false);
      expect(runtime.getSnapshot().retry).toBe(failed);
      await runtime.retry();
      expect(transport.stream).toHaveBeenCalledTimes(1);

      await runtime.select("a");
      expect(runtime.getSnapshot().error).toBe(true);
      transport.stream.mockResolvedValueOnce({
        message: "Resposta recuperada",
        tool_calls: 0,
        history_signature: null,
        mutation_confirmed: false,
      });
      await runtime.retry();
      expect(transport.stream).toHaveBeenLastCalledWith(failed, expect.any(Object));
      expect(runtime.getSnapshot().retry).toBeNull();
      expect(runtime.getSnapshot().error).toBe(false);
    } finally {
      runtime.dispose();
    }
  });
});

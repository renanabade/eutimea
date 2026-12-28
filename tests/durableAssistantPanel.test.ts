import { expect, it } from "vitest";
import {
  durableResumeBody,
  effectToAnnounce,
  isStaleDurableRun,
  visibleRunTurns,
} from "../src/features/assistant/durableAssistantContract";
import { ApiError } from "../src/lib/api";
import type { AssistantRun } from "../shared/assistant";

const run = (overrides: Partial<AssistantRun> = {}): AssistantRun => ({
  id: crypto.randomUUID(),
  conversation_id: crypto.randomUUID(),
  revision: 7,
  status: "waiting",
  objective: "Organize the plan",
  steps: [],
  pending: [],
  message: "May I register it?",
  evidence: [],
  effects: [],
  updated_at: new Date().toISOString(),
  ...overrides,
});

it("recognizes a stale continuation so the client can refresh the current revision", () => {
  expect(isStaleDurableRun(new ApiError(409, "stale_run_revision"))).toBe(true);
  expect(isStaleDurableRun(new ApiError(409, "idempotency_conflict"))).toBe(false);
});

it("targets the displayed run revision and identifies a follow-up message", () => {
  const messageId = crypto.randomUUID();
  expect(durableResumeBody(run(), "Pode sim", undefined, messageId)).toEqual({
    answer: "Pode sim",
    document: undefined,
    message_id: messageId,
    expected_revision: 7,
  });
});

it("announces new effects once per update and never replays history on opening", () => {
  const effects = (n: number, prefix: string) =>
    Array.from({ length: n }, (_, i) => ({
      id: prefix + i,
      capability: "academic_item_delete",
      origin: "assistant" as const,
    }));
  const seen = new Set<string>();
  const history = [run({ effects: effects(88, "old") })];
  expect(effectToAnnounce(history, seen, true)).toBeNull();
  expect(effectToAnnounce(history, seen, false)).toBeNull();
  expect(effectToAnnounce([...history, run({ effects: effects(88, "new") })], seen, false)).toBe("new0");
  expect(effectToAnnounce([...history, run({ effects: effects(88, "new") })], seen, false)).toBeNull();
});

it("renders retained durable turns and falls back for old checkpoints", () => {
  const turns = [
    { id: "u", role: "user" as const, content: "Plano" },
    { id: "a", role: "assistant" as const, content: "Registrado" },
  ];
  expect(visibleRunTurns(run({ turns }))).toEqual(turns);
  expect(visibleRunTurns(run())).toEqual([
    { id: "objective", role: "user", content: "Organize the plan" },
    { id: "message", role: "assistant", content: "May I register it?" },
  ]);
});

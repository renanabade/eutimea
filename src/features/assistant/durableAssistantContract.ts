import type { AssistantPromptDocument, AssistantRun } from "@shared/assistant";

export function isStaleDurableRun(error: unknown): boolean {
  return error instanceof Error && "status" in error && error.status === 409 && error.message === "stale_run_revision";
}

export function durableResumeBody(
  run: AssistantRun,
  answer: string,
  document: AssistantPromptDocument | undefined,
  messageId: string,
) {
  return { answer, document, message_id: messageId, expected_revision: run.revision };
}

/** Which effect, if any, announces a refresh. Each announcement refreshes the whole app, so there is
 *  one per update, never one per effect (a batch of 88 removals used to fire 88 refreshes). Effects
 *  already there when a conversation is first seen are history: the run watcher refreshed for them. */
export function effectToAnnounce(runs: AssistantRun[], seen: Set<string>, firstLook: boolean): string | null {
  const fresh = runs.flatMap((run) => run.effects.map((effect) => effect.id)).filter((id) => !seen.has(id));
  for (const id of fresh) seen.add(id);
  return fresh.length && !firstLook ? fresh[0] : null;
}

export function visibleRunTurns(run: AssistantRun) {
  if (run.turns?.length) return run.turns;
  return [
    { id: "objective", role: "user" as const, content: run.objective },
    ...(run.message ? [{ id: "message", role: "assistant" as const, content: run.message }] : []),
  ];
}

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { Env } from "../env";
import { advanceRun } from "./runtime";
import { loadRun, saveRun } from "./store";
import { reserveBudget } from "./budget";
export class AssistantWorkflow extends WorkflowEntrypoint<Env, { userId: string; runId: string; generation: number }> {
  async run(event: WorkflowEvent<{ userId: string; runId: string; generation: number }>, step: WorkflowStep) {
    const { userId, runId, generation } = event.payload;
    // Long organization work (dozens of items, each its own verified write) must finish in one
    // run. The cap stays below the platform's per-instance step limit.
    let retries = 0;
    for (let i = 0; i < 800; i++) {
      const status = await step.do("advance-" + i, async () => {
        try {
          await reserveBudget(this.env, crypto.randomUUID(), "steps", 1);
        } catch {
          const run = await loadRun(this.env, userId, runId);
          if (run && run.row.generation === generation && ["queued", "running"].includes(run.row.status)) {
            run.checkpoint.pause_reason = "budget_steps";
            await saveRun(this.env, run.row, run.checkpoint, "paused");
          }
          return "paused";
        }
        return advanceRun(this.env, userId, runId, generation);
      });
      if (status === "retrying") {
        await step.sleep("provider-retry-" + i, Math.min(10 * 2 ** retries++, 120) * 1000);
        continue;
      }
      retries = 0;
      if (status !== "running" && status !== "queued") return { status };
    }
    return step.do("pause", async () => {
      const run = await loadRun(this.env, userId, runId);
      if (run && run.row.generation === generation && run.row.status === "running") {
        run.checkpoint.pause_reason = "execution_capacity";
        await saveRun(this.env, run.row, run.checkpoint, "paused");
      }
      return { status: run?.row.status ?? "cancelled" };
    });
  }
}

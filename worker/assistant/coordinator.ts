import { Agent } from "agents";
import type { Env } from "../env";
import { reserveDatabaseBudget, settleDatabaseBudget } from "./budget";
import { z } from "zod";
/** Internal-only binding: no routeAgentRequest exposed to the public application. */
export class AssistantCoordinator extends Agent<Env, { runId: string | null }> {
  initialState = { runId: null };
  async onRequest(request: Request) {
    if (new URL(request.url).pathname === "/budget") {
      const input = z
        .object({
          id: z.string().uuid(),
          resource: z.enum(["neurons", "search", "steps"]),
          amount: z.number().int().positive(),
          userId: z.string().optional(),
        })
        .parse(await request.json());
      try {
        await reserveDatabaseBudget(this.env, input.id, input.resource, input.amount, input.userId);
        return Response.json({ reserved: true });
      } catch {
        return Response.json({ reserved: false }, { status: 429 });
      }
    }
    if (new URL(request.url).pathname === "/budget/settle") {
      const input = z
        .object({
          id: z.string().uuid(),
          resource: z.enum(["neurons", "search", "steps"]),
          amount: z.number().int().positive(),
          userId: z.string().optional(),
        })
        .parse(await request.json());
      try {
        await settleDatabaseBudget(this.env, input.id, input.resource, input.amount, input.userId);
        return Response.json({ settled: true });
      } catch {
        return Response.json({ settled: false }, { status: 409 });
      }
    }
    const { userId, runId, revision } = (await request.json()) as { userId: string; runId: string; revision: number };
    const run = await this.env.DB.prepare(
      "SELECT id,generation FROM assistant_runs WHERE user_id=?1 AND id=?2 AND revision=?3 AND status='queued'",
    )
      .bind(userId, runId, revision)
      .first<{ id: string; generation: number }>();
    if (!run || !this.env.ASSISTANT_WORKFLOW) return Response.json({ error: "run_unavailable" }, { status: 409 });
    const id = runId + "-" + revision;
    try {
      await this.env.ASSISTANT_WORKFLOW.create({ id, params: { userId, runId, generation: run.generation } });
    } catch {
      // A successful launch with a lost response is recovered by the same Workflow identity.
      await this.env.ASSISTANT_WORKFLOW.get(id);
    }
    this.setState({ runId }); // No personal text in the Agent's SQLite state.
    return Response.json({ id });
  }
}

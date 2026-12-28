import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";
import type { Env } from "../env";
import { reserveBudget, settleBudget } from "./budget";
/** Named service entrypoint, never routed through the public application. */
export class AssistantBudgetService extends WorkerEntrypoint<Env> {
  async fetch(request: Request) {
    const input = z
      .object({
        id: z.string().uuid(),
        resource: z.enum(["neurons", "search", "steps"]),
        amount: z.number().int().positive(),
      })
      .parse(await request.json());
    try {
      if (new URL(request.url).pathname === "/settle")
        await settleBudget(this.env, input.id, input.resource, input.amount);
      else await reserveBudget(this.env, input.id, input.resource, input.amount);
      return Response.json({ reserved: true });
    } catch {
      return Response.json({ reserved: false }, { status: 429 });
    }
  }
}

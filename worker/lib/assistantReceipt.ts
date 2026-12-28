// worker/lib/assistantReceipt.ts: WHAT REALLY HAPPENED, COUNTED BY THE WORKER.
//
// Before this round, the whole turn boiled down to a boolean: `mutation_confirmed`. It was born from "there was at
// least one effect", so 15 of 15, 11 of 15 and "was already applied" reached the person exactly alike, and a batch
// that died halfway could still end in "Pronto!". A boolean cannot tell these four things apart, and none of them
// is a detail.
//
// Three pieces, and the boundary between them matters:
//
//   PLAN durable identity of the submission. The client keeps `request_id` during transport retry and generates
//   another for a new action. Text + depth do not work: the history sent saturates at eight turns and would start
//   deduplicating legitimate requests.
//
//   EFFECT logical unit of mutation, identified by what it DOES (capability + arguments), never by the order in
//   which the model called it. Two rounds that call the same thing are the same effect; the same thing asked in
//   another order too.
//
//   RECEIPT the factual aggregate of the turn. It is the ONLY source of mutation claims in the response.

export type AssistantEffectOutcome = "applied" | "already_applied" | "failed" | "refused";

export type AssistantEffectReceipt = {
  /** Logical, stable id within the plan, reproducible from the capability and the arguments. */
  id: string;
  capability: string;
  outcome: AssistantEffectOutcome;
  /** Tool error code, when there was one. Never free text and never the person's data. */
  error?: string;
};

export type AssistantExecutionReceipt = {
  planId: string;
  outcome: "complete" | "partial" | "none" | "already_applied" | "cancelled";
  requested: number;
  succeeded: number;
  failed: number;
  skipped: number;
  effects: AssistantEffectReceipt[];
};

/**
 * Truncated SHA-256. A collision here would mean deduplicating two different effects of the SAME turn of the SAME
 * account: 64 bits is plenty of slack for that, and the cost is one digest call per mutation. 32-bit FNV would be
 * cheaper and is not worth the savings.
 */
async function shortHash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest).slice(0, 8)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Plan identity. The three parts exist for different reasons:
 *
 *   userId account scope, like everything else (CONTRACTS §9).
 *   requestId identity of the submission; same on transport retry, new on another action.
 */
export async function assistantPlanId(userId: string, requestId: string): Promise<string> {
  return `plan_${await shortHash(`${userId}|${requestId}`)}`;
}

/** Logical id of the effect: what it does, not when it was called. */
export async function assistantEffectId(planId: string, capability: string, stableArgs: string): Promise<string> {
  return `${capability}:${await shortHash(`${planId}|${capability}|${stableArgs}`)}`;
}

/**
 * Accumulates the turn's effects and closes the receipt. A small object with no database dependency on purpose: it
 * is testable on its own, and the loop does not need to carry more loose state than it already has.
 */
export class AssistantExecutionLedger {
  private readonly effects: AssistantEffectReceipt[] = [];
  private cancelled = false;

  constructor(readonly planId: string) {}

  /**
   * One effect per logical id. If the same thing is recorded twice in the turn, the stronger result wins: `applied`
   * is never downgraded by a later attempt that failed.
   */
  record(effect: AssistantEffectReceipt): void {
    const existing = this.effects.find((entry) => entry.id === effect.id);
    if (!existing) {
      this.effects.push(effect);
      return;
    }
    const rank: Record<AssistantEffectOutcome, number> = { applied: 3, already_applied: 2, failed: 1, refused: 0 };
    if (rank[effect.outcome] > rank[existing.outcome]) {
      existing.outcome = effect.outcome;
      existing.error = effect.error;
    }
  }

  markCancelled(): void {
    this.cancelled = true;
  }

  get size(): number {
    return this.effects.length;
  }
  /** How many effects actually changed (or already contained) the requested state. */
  get confirmed(): number {
    return this.effects.filter((entry) => entry.outcome === "applied" || entry.outcome === "already_applied").length;
  }

  close(): AssistantExecutionReceipt {
    const succeeded = this.effects.filter((entry) => entry.outcome === "applied").length;
    const already = this.effects.filter((entry) => entry.outcome === "already_applied").length;
    const failed = this.effects.filter((entry) => entry.outcome === "failed").length;
    const skipped = this.effects.filter((entry) => entry.outcome === "refused").length;
    const requested = this.effects.length;
    const outcome: AssistantExecutionReceipt["outcome"] = this.cancelled
      ? "cancelled"
      : requested === 0
        ? "none"
        : succeeded + already === requested
          ? succeeded === 0
            ? "already_applied"
            : "complete"
          : succeeded + already === 0
            ? "none"
            : "partial";
    return {
      planId: this.planId,
      outcome,
      requested,
      succeeded: succeeded + already,
      failed,
      skipped,
      effects: [...this.effects],
    };
  }
}

/**
 * The receipt told to the model, so the final response is based on IT and not on its memory of the turn. Only shape
 * and count, never the content of what was saved, which the model already has in context.
 */
export function receiptBriefing(receipt: AssistantExecutionReceipt): string {
  const lines = [
    `RECIBO DE EXECUÇÃO deste turno (a única fonte do que você pode AFIRMAR que foi feito):`,
    `resultado=${receipt.outcome}; pedidos=${receipt.requested}; concluídos=${receipt.succeeded}; falharam=${receipt.failed}; recusados=${receipt.skipped}.`,
  ];
  for (const effect of receipt.effects) {
    lines.push(`- ${effect.capability}: ${effect.outcome}${effect.error ? ` (${effect.error})` : ""}`);
  }
  if (receipt.outcome === "partial") {
    lines.push(
      `Diga com todas as letras quantos de quantos foram concluídos e o que ficou de fora. Nunca responda como se tudo tivesse dado certo.`,
    );
  }
  if (receipt.outcome === "none") {
    lines.push(`Nada foi gravado. Não diga que foi.`);
  }
  return lines.join("\n");
}

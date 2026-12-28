// worker/lib/assistantReceipt.ts — O QUE ACONTECEU DE VERDADE, CONTADO PELO WORKER.
//
// Antes desta rodada, o turno inteiro se resumia a um booleano: `mutation_confirmed`. Ele nascia de
// "houve pelo menos um efeito" — então 15 de 15, 11 de 15 e "já estava aplicado" chegavam à pessoa
// exatamente iguais, e um lote que morresse no meio ainda podia terminar em "Pronto!". Um booleano
// não tem como distinguir essas quatro coisas, e nenhuma delas é detalhe.
//
// Três peças, e a fronteira entre elas importa:
//
//   PLANO    identidade durável do envio. O cliente conserva `request_id` durante retry de
//            transporte e gera outro para uma nova ação. Texto + profundidade não servem: o
//            histórico enviado satura em oito turnos e passaria a deduplicar pedidos legítimos.
//
//   EFEITO   unidade lógica de mutação, identificada pelo que ela FAZ (capability + argumentos),
//            nunca pela ordem em que o modelo a chamou. Duas rodadas que chamam a mesma coisa são
//            o mesmo efeito; a mesma coisa pedida em outra ordem também.
//
//   RECIBO   o agregado factual do turno. É a ÚNICA fonte das alegações de mutação na resposta.

export type AssistantEffectOutcome = "applied" | "already_applied" | "failed" | "refused";

export type AssistantEffectReceipt = {
  /** Id lógico e estável dentro do plano — reproduzível a partir da capability e dos argumentos. */
  id: string;
  capability: string;
  outcome: AssistantEffectOutcome;
  /** Código de erro da tool, quando houve. Nunca texto livre e nunca dado da pessoa. */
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

/** SHA-256 truncado. Colisão aqui significaria deduplicar dois efeitos diferentes do MESMO turno da
 *  MESMA conta — 64 bits é folga de sobra para isso, e o custo é uma chamada de digest por
 *  mutação. FNV de 32 bits seria mais barato e não vale a economia. */
async function shortHash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest).slice(0, 8)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Identidade do plano. As três partes existem por razões diferentes:
 *
 *   userId          escopo de conta, como todo o resto (CONTRACTS §9).
 *   requestId       identidade do envio; igual no retry de transporte, nova em outra ação.
 */
export async function assistantPlanId(userId: string, requestId: string): Promise<string> {
  return `plan_${await shortHash(`${userId}|${requestId}`)}`;
}

/** Id lógico do efeito: o que ele faz, não quando foi chamado. */
export async function assistantEffectId(planId: string, capability: string, stableArgs: string): Promise<string> {
  return `${capability}:${await shortHash(`${planId}|${capability}|${stableArgs}`)}`;
}

/**
 * Acumula os efeitos do turno e fecha o recibo. Um objeto pequeno e sem dependência de banco de
 * propósito: ele é testável isolado, e o loop não precisa carregar mais estado solto do que já tem.
 */
export class AssistantExecutionLedger {
  private readonly effects: AssistantEffectReceipt[] = [];
  private cancelled = false;

  constructor(readonly planId: string) {}

  /** Um efeito por id lógico. Se a mesma coisa for registrada duas vezes no turno, vence o
   *  resultado mais forte — `applied` nunca é rebaixado por uma tentativa posterior que falhou. */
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
  /** Quantos efeitos realmente mudaram (ou já continham) o estado pedido. */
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
 * O recibo dito ao modelo, para que a resposta final seja baseada NELE e não na memória do turno.
 * Só forma e contagem — nunca o conteúdo do que foi gravado, que o modelo já tem no contexto.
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

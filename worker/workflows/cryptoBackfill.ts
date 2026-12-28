// worker/workflows/cryptoBackfill.ts — CryptoBackfillWorkflow: converte pra cifrado TODA a Classe
// C ainda em claro, de TODAS as contas (docs/ENCRYPTION.md, item D da revisão de segurança
// pré-produção).
//
// Por que um Workflow e não uma rota administrativa: `POST /api/enc/backfill` (worker/routes/
// encBackfill.ts) é escopada à conta LOGADA — ninguém a chama por contas que nunca voltam a logar,
// então o dado LEGADO dessas contas nunca converteria (a queixa original é exatamente sobre o dado
// que JÁ EXISTE). Uma rota administrativa que converte o banco inteiro deixaria um endpoint
// poderoso — alguém precisaria lembrar de proteger e depois de REMOVER. Um Workflow:
//   • não tem superfície HTTP pública nenhuma — dispara só via `wrangler workflows trigger`
//     (CLI, exige as credenciais da conta Cloudflare) ou pelo painel;
//   • cada CONTA é um `step` — retomável e com retry individual: se a conta 42 falhar (KEK
//     indisponível, erro de rede), as contas 1–41 já convertidas não são refeitas, e o motor de
//     Workflows tenta de novo só o passo 42;
//   • paginação de `users` também em `step`, então uma instância que morre no meio retoma da
//     última página processada, não do zero.
//
// Lotes pequenos de propósito (D1: 30s por query; Worker: teto de CPU por invocação) — cada
// `backfillUser` já processa em lotes de 50 linhas por tabela (worker/lib/backfill.ts); aqui
// resta só limitar quantas CONTAS entram por página de listagem (não o volume de linhas).
//
// COMO DISPARAR (produção, depois do passo "backup" + "KEK configurada" do runbook,
// docs/ENCRYPTION.md):
//   wrangler workflows trigger eutimea-crypto-backfill
// COMO ACOMPANHAR:
//   wrangler workflows instances list eutimea-crypto-backfill
//   wrangler workflows instances describe eutimea-crypto-backfill <instance-id>
// (o `describe` mostra step a step — inclusive qual conta está em andamento/falhou — sem precisar
// abrir o D1). NUNCA disparado por este agente contra a conta real (regra dura desta rodada).

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { Env } from "../env";
import { backfillUser } from "../lib/backfill";

export interface CryptoBackfillParams {
  /** Quantas contas listar por página (default 20) — só afeta a paginação, não o tamanho dos
   *  lotes por tabela (esse já é fixo em worker/lib/backfill.ts). */
  pageSize?: number;
}

// Teto de segurança por conta: `backfillUser` converte um LOTE (até 50 linhas por tabela) por
// chamada — uma conta com mais dado que isso precisa de várias chamadas seguidas até `remaining`
// zerar. 200 rodadas cobrem até 10 mil linhas por tabela pra uma única conta (o banco INTEIRO hoje
// tem 432 KB, dezenas de usuários — nenhuma conta real chega perto disso); o teto existe só pra
// nunca girar pra sempre se algo ficar preso.
const MAX_ROUNDS_PER_USER = 200;

export class CryptoBackfillWorkflow extends WorkflowEntrypoint<Env, CryptoBackfillParams> {
  async run(
    event: Readonly<WorkflowEvent<CryptoBackfillParams>>,
    step: WorkflowStep,
  ): Promise<{ users: number; converted: number }> {
    const pageSize = event.payload?.pageSize && event.payload.pageSize > 0 ? event.payload.pageSize : 20;

    let cursor: string | null = null;
    let totalUsers = 0;
    let totalConverted = 0;
    let page = 0;

    for (;;) {
      // 1 step por PÁGINA de contas: se a instância morrer/retomar aqui, não relista do zero —
      // volta a partir do último cursor já processado.
      const userIds: string[] = await step.do(`listar-contas-pagina-${page}`, async () => {
        const rows = cursor
          ? await this.env.DB.prepare("SELECT id FROM users WHERE id > ?1 ORDER BY id LIMIT ?2")
              .bind(cursor, pageSize)
              .all<{ id: string }>()
          : await this.env.DB.prepare("SELECT id FROM users ORDER BY id LIMIT ?1").bind(pageSize).all<{ id: string }>();
        return rows.results.map((r) => r.id);
      });

      if (userIds.length === 0) break;
      cursor = userIds[userIds.length - 1]!;
      page++;

      for (const userId of userIds) {
        // 1 step por RODADA (não por conta): um `step` é UMA invocação do Worker, e cada invocação
        // tem teto próprio de subrequisições — cada linha convertida é um UPDATE, ou seja, uma
        // subrequisição. Com o loop DENTRO de um step só, uma conta grande somava as rodadas todas
        // no mesmo orçamento e estourava com "Too many API requests by single Worker invocation"
        // (aconteceu no cutover real, 2026-08-01). Fora do step, cada rodada ganha invocação e
        // orçamento limpos — e de quebra vira ponto de retomada individual.
        for (let round = 0; round < MAX_ROUNDS_PER_USER; round++) {
          const result: { converted: number; remaining: number } = await step.do(
            `backfill-conta-${userId}-r${round}`,
            async () => {
              const r = await backfillUser(this.env.DB, this.env, userId);
              // sem CONTENT_KEK não é erro: nada a fazer, encerra a conta sem tentar de novo
              if ("disabled" in r) return { converted: 0, remaining: 0 };
              return { converted: r.converted, remaining: r.remaining };
            },
          );
          totalConverted += result.converted;
          if (result.remaining === 0) break;
        }
        totalUsers++;
      }

      if (userIds.length < pageSize) break; // última página
    }

    return { users: totalUsers, converted: totalConverted };
  }
}

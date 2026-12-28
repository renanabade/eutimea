// worker/workflows/cryptoBackfill.ts: CryptoBackfillWorkflow: encrypts ALL Class C data still plaintext, of ALL
// accounts (docs/ENCRYPTION.md, pre-production security review).
//
// Why a Workflow and not an admin route: `POST /api/enc/backfill` (worker/routes/encBackfill.ts) is scoped to the
// LOGGED-IN account: nobody calls it for accounts that never log in again, so the LEGACY data of those accounts
// would never convert (the original complaint is precisely about the data that ALREADY EXISTS). An admin route that
// converts the whole database would leave a powerful endpoint that someone would need to remember to protect and
// later REMOVE. A Workflow:
//   • has no public HTTP surface at all: triggered only via `wrangler workflows trigger` (CLI, requires the
//     Cloudflare account credentials) or the dashboard;
//   • each ACCOUNT is a `step`: resumable and with individual retry: if account 42 fails (KEK unavailable, network
//     error), accounts 1–41 already converted are not redone, and the Workflows engine retries only step 42;
//   • `users` pagination is also in a `step`, so an instance that dies midway resumes from the last processed page,
//     not from zero.
//
// Small batches on purpose (D1: 30s per query; Worker: CPU cap per invocation): each `backfillUser` already
// processes batches of 50 rows per table (worker/lib/backfill.ts); what remains here is only limiting how many
// ACCOUNTS go in per listing page (not the row volume).
//
// HOW TO TRIGGER (production, after the "backup" + "KEK configured" steps of the runbook, docs/ENCRYPTION.md):
//   wrangler workflows trigger eutimea-crypto-backfill
// HOW TO FOLLOW:
//   wrangler workflows instances list eutimea-crypto-backfill
//   wrangler workflows instances describe eutimea-crypto-backfill <instance-id>
// (`describe` shows step by step, including which account is in progress/failed, without needing to open D1).

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { Env } from "../env";
import { backfillUser } from "../lib/backfill";

export interface CryptoBackfillParams {
  /**
   * How many accounts to list per page (default 20): affects only pagination, not the size of the per-table batches
   * (that is fixed in worker/lib/backfill.ts).
   */
  pageSize?: number;
}

// Safety cap per account: `backfillUser` converts one BATCH (up to 50 rows per table) per call, so an account with
// more data than that needs several calls in a row until `remaining` reaches zero. 200 rounds cover up to 10
// thousand rows per table for a single account (the WHOLE database today is 432 KB, dozens of users: no real
// account comes near); the cap exists only so it never spins forever if something gets stuck.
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
      // 1 step per PAGE of accounts: if the instance dies/resumes here, it does not relist from zero: it goes on
      // from the last cursor already processed.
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
        // 1 step per ROUND (not per account): a `step` is ONE Worker invocation, and each invocation has its own
        // subrequest cap; each converted row is an UPDATE, that is, one subrequest. With the loop INSIDE a single
        // step, a large account added all rounds into the same budget and blew up with "Too many API requests by
        // single Worker invocation" (it happened in the real cutover, 2026-08-01). Outside the step, each round
        // gets a clean invocation and budget, and as a bonus becomes an individual resume point.
        for (let round = 0; round < MAX_ROUNDS_PER_USER; round++) {
          const result: { converted: number; remaining: number } = await step.do(
            `backfill-conta-${userId}-r${round}`,
            async () => {
              const r = await backfillUser(this.env.DB, this.env, userId);
              // no CONTENT_KEK is not an error: nothing to do, finish the account without retrying
              if ("disabled" in r) return { converted: 0, remaining: 0 };
              return { converted: r.converted, remaining: r.remaining };
            },
          );
          totalConverted += result.converted;
          if (result.remaining === 0) break;
        }
        totalUsers++;
      }

      if (userIds.length < pageSize) break; // last page
    }

    return { users: totalUsers, converted: totalConverted };
  }
}

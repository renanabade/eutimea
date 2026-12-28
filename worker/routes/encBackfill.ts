// worker/routes/encBackfill.ts: CONSOLIDATED POST /enc/backfill (docs/ENCRYPTION.md, Task B).
//
// Why ONE route for all tables instead of one per table (as note_pages/agenda already had): the one operating this
// is the owner, against EACH account, after turning on CONTENT_KEK in production. With 7 Class C tables
// (note_pages, agenda_events, agenda_exceptions, sources, source_items, categories, scenarios), running one per
// table becomes 7 HTTP calls per account; here it is 1. The response body details per table (`by_table`) for anyone
// who wants to audit what was converted.
//
// The logic itself lives in worker/lib/backfill.ts (`backfillUser`), a PURE function also reused by the Workflow
// that converts ALL accounts at once (worker/workflows/cryptoBackfill.ts, item D of the pre-production security
// review: this route is scoped to the LOGGED IN account and nobody calls it for accounts that never log in again,
// so the Workflow is the only path that closes 100%).
//
// The old routes (POST /writing/enc/backfill, POST /agenda/enc/backfill) still exist: not removed in this round
// because tests/writingCrypto.test.ts and tests/agendaCrypto.test.ts already cover them by name; this new route is
// the recommended path from now on.

import { Hono } from "hono";
import type { AppBindings } from "../env";
import { backfillUser } from "../lib/backfill";

export const encBackfillRoutes = new Hono<AppBindings>();

encBackfillRoutes.post("/backfill", async (c) => {
  const result = await backfillUser(c.env.DB, c.env, c.var.userId);
  if ("disabled" in result) return c.json({ error: "encryption_disabled" }, 422); // without CONTENT_KEK
  return c.json(result);
});

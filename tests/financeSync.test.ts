import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { randomUUID, randomBytes } from "node:crypto";
import { PLAN_KEY } from "../worker/lib/entitlements";
import { executeFinanceCapability } from "../worker/finance/assistant";
import { commitFinanceWrite } from "../worker/finance/writes";
import type { Env } from "../worker/env";

let h: Harness, user: TestUser, book: string, account: string;
const kek = Buffer.from(randomBytes(32)).toString("base64");
const txData = (amount = 3500) => ({
  book_id: book,
  account_id: account,
  kind: "expense",
  amount_cents: amount,
  occurred_on: "2026-09-05",
  party: "Almoço sintético",
});
const push = (operation: unknown, token = user.token) => h.request(token, "POST", "/api/finance/sync/push", operation);
const pull = (query: object = {}, token = user.token) => h.request(token, "POST", "/api/finance/sync/pull", query);
const create = (amount = 3500) => ({
  type: "transaction.create",
  operation_id: randomUUID(),
  id: randomUUID(),
  base_version: null,
  data: txData(amount),
});
const context = () => ({ env: { DB: h.db, CONTENT_KEK: kek, APP_ENV: "test" } as Env, userId: user.id });
const current = async (id: string) => (await pull()).json.documents.find((d: any) => d.id === id);
const counts = async () =>
  await h.db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM finance_transactions) AS transactions,
  (SELECT COUNT(*) FROM finance_sync_versions) AS versions,(SELECT COUNT(*) FROM finance_sync_receipts) AS receipts,
  (SELECT version FROM finance_sync_clock) AS clock`,
    )
    .first();
beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: kek });
  user = await h.createUser("Sync financeiro");
  await h.db
    .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES(?1,?2,?3,'test')")
    .bind(randomUUID(), user.id, PLAN_KEY)
    .run();
  book = (await h.request(user.token, "GET", "/api/finance/books")).json.books[0].id;
  account = (
    await h.request(user.token, "POST", "/api/finance/accounts", {
      book_id: book,
      kind: "checking",
      name: "Conta sintética",
      opening_cents: 100000,
    })
  ).json.account.id;
});
afterAll(async () => {
  await h?.dispose();
});

describe("financial sync through real operations", () => {
  it("reports a caught-up window only with matching document and clock reads, preserving legacy responses", async () => {
    const legacy = await pull();
    expect(legacy.status).toBe(200);
    expect(legacy.json).not.toHaveProperty("caught_up");
    const latest = await pull({ with_watermark: true });
    expect(latest.status).toBe(200);
    expect(latest.json).toEqual({ ...legacy.json, caught_up: true });
    const first = await pull({ with_watermark: true, limit: 1 });
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ has_more: true, caught_up: false });
    // Move every remaining document beyond the pinned window. An empty old page
    // must still request the next window rather than claim to be caught up.
    try {
      await h.request(user.token, "PATCH", `/api/finance/accounts/${account}`, { name: "Moved past window" });
      const old = await pull({ with_watermark: true, after: first.json.after, until: first.json.until });
      expect(old.status).toBe(200);
      expect(old.json).toMatchObject({ documents: [], has_more: false, caught_up: false });
      const next = await pull({ with_watermark: true, after: old.json.after });
      expect(next.status).toBe(200);
      expect(next.json.caught_up).toBe(true);
      expect(next.json.documents.find((doc: any) => doc.id === account)?.data.name).toBe("Moved past window");
    } finally {
      await h.request(user.token, "PATCH", `/api/finance/accounts/${account}`, { name: "Conta sintética" });
    }
  });

  it("delivers canonical documents with versions, without copying the derived balance", async () => {
    const result = await pull();
    expect(result.status).toBe(200);
    const bank = result.json.documents.find((d: any) => d.id === account);
    expect(bank).toMatchObject({
      resource: "account",
      deleted: false,
      data: { id: account, name: "Conta sintética", opening_cents: 100000 },
    });
    expect(bank.version).toBeGreaterThan(0);
    expect(bank.data).not.toHaveProperty("balance_cents");
    expect(bank.data).not.toHaveProperty("invoice_cents");
    expect(result.json.has_more).toBe(false);
    expect(result.json.after).toBe(result.json.until);
  });
  it("writes once with the device ID and recovers the receipt after a resend", async () => {
    const op = create();
    const first = await push(op);
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({
      status: "applied",
      id: op.id,
      operation_id: op.operation_id,
      resource: "transaction",
      duplicate: false,
    });
    expect(first.json.version).toBeGreaterThan(0);
    const replay = await push(op);
    expect(replay.json).toEqual({ ...first.json, duplicate: true });
    const rows = await h.db
      .prepare("SELECT id,party,party_enc FROM finance_transactions WHERE id=?1 AND user_id=?2")
      .bind(op.id, user.id)
      .all();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]).toMatchObject({ id: op.id, party: "" });
    const document = (await pull()).json.documents.find((d: any) => d.id === op.id);
    expect(document).toMatchObject({
      version: first.json.version,
      data: { id: op.id, party: "Almoço sintético", amount_cents: 3500 },
    });
  });
  it("concurrent sends confirm a single effect and the same receipt", async () => {
    const op = create(2190),
      before = await h.db.prepare("SELECT COUNT(*) AS n FROM finance_transactions").first<{ n: number }>();
    const results = await Promise.all([push(op), push(op), push(op)]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(new Set(results.map((r) => r.json.version)).size).toBe(1);
    expect(results.filter((r) => !r.json.duplicate)).toHaveLength(1);
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM finance_transactions").first<{ n: number }>())!.n).toBe(
      before!.n + 1,
    );
  });
  it("JSON order does not change the intent, but reusing the send with another value is rejected", async () => {
    const op = create();
    const first = await push(op);
    expect(first.status).toBe(200);
    expect((await push({ ...op, data: Object.fromEntries(Object.entries(op.data).reverse()) })).json).toMatchObject({
      duplicate: true,
    });
    const changed = await push({ ...op, data: txData(9999) });
    expect(changed.status).toBe(409);
    expect(changed.json.error).toBe("idempotency_conflict");
    expect((await current(op.id)).data.amount_cents).toBe(3500);
  });
  it("compares the version on commit: one of two edits wins, the other gets the conflict", async () => {
    const op = create();
    const first = await push(op);
    const results = await Promise.all(
      [4400, 5500].map((amount_cents) =>
        push({
          type: "transaction.update",
          id: op.id,
          operation_id: randomUUID(),
          base_version: first.json.version,
          data: { amount_cents },
        }),
      ),
    );
    expect(results.map((r) => r.json.status).sort()).toEqual(["applied", "conflict"]);
    const latest = await current(op.id);
    expect([4400, 5500]).toContain(latest.data.amount_cents);
    expect(results.find((r) => r.json.status === "conflict")!.json.current).toEqual(latest);
  });
  it("interface and assistant update the feed; an old receipt keeps its original version", async () => {
    const op = create();
    const first = await push(op);
    expect(
      (await h.request(user.token, "PATCH", `/api/finance/transactions/${op.id}`, { amount_cents: 4500 })).status,
    ).toBe(200);
    const changed = await push({
      type: "transaction.update",
      id: op.id,
      operation_id: randomUUID(),
      base_version: first.json.version,
      data: { amount_cents: 5000 },
    });
    expect(changed.json.status).toBe("conflict");
    expect(changed.json.current.data.amount_cents).toBe(4500);
    const assistant = await executeFinanceCapability(
      "finance_update_transaction",
      { id: op.id, amount_cents: 6100 },
      context(),
      randomUUID(),
      "2026-09-05",
    );
    expect(assistant.ok).toBe(true);
    const latest = await current(op.id);
    expect(latest.version).toBeGreaterThan(changed.json.current.version);
    expect(latest.data.amount_cents).toBe(6100);
    expect((await push(op)).json).toEqual({ ...first.json, duplicate: true });
  });
  it("an error finalizing the receipt rolls back effect, version, clock and reservation", async () => {
    const before = await counts(),
      op = create();
    await h.db
      .prepare(
        "CREATE TRIGGER fail_sync_receipt BEFORE UPDATE OF version ON finance_sync_receipts BEGIN SELECT RAISE(ABORT,'forced_receipt_failure'); END",
      )
      .run();
    try {
      expect((await push(op)).status).toBe(500);
    } finally {
      await h.db.prepare("DROP TRIGGER fail_sync_receipt").run();
    }
    expect(await counts()).toEqual(before);
    expect(await current(op.id)).toBeUndefined();
    expect((await push(op)).json.status).toBe("applied");
  });
  it("zero rows in the main command also rolls back an earlier change of the same resource", async () => {
    const op = create();
    const first = await push(op),
      before = await counts();
    await expect(
      commitFinanceWrite(
        {
          ...context(),
          sync: {
            operationId: randomUUID(),
            resource: "transaction",
            id: op.id,
            baseVersion: first.json.version,
            inputHash: "synthetic",
          },
        },
        "transaction",
        op.id,
        [
          h.db
            .prepare("UPDATE finance_transactions SET amount_cents=9000 WHERE id=?1 AND user_id=?2")
            .bind(op.id, user.id),
          h.db.prepare("UPDATE finance_transactions SET amount_cents=8000 WHERE id=?1 AND 0").bind(op.id),
        ],
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(await counts()).toEqual(before);
    expect((await current(op.id)).data.amount_cents).toBe(3500);
  });
  it("deletion produces a tombstone and does not allow silently recreating the same ID", async () => {
    const op = create();
    const first = await push(op);
    const deletion = {
      type: "transaction.delete",
      operation_id: randomUUID(),
      id: op.id,
      base_version: first.json.version,
    };
    const deleted = await push(deletion);
    expect(deleted.json.status).toBe("applied");
    const tombstone = await current(op.id);
    expect(tombstone).toEqual({
      resource: "transaction",
      id: op.id,
      version: deleted.json.version,
      deleted: true,
      data: null,
    });
    expect((await push(deletion)).json).toEqual({ ...deleted.json, duplicate: true });
    expect((await push({ ...op, operation_id: randomUUID() })).json).toMatchObject({
      status: "conflict",
      current: tombstone,
    });
  });
  it("pages with a fixed limit, captures changes in the next window and advances an account without changes", async () => {
    const op = create();
    await push(op);
    const first = (await pull({ limit: 1 })).json;
    expect(first.has_more).toBe(true);
    await h.request(user.token, "PATCH", `/api/finance/transactions/${op.id}`, { amount_cents: 7210 });
    let page = first;
    const seen = new Map<string, any>();
    for (;;) {
      for (const d of page.documents) seen.set(d.id, d);
      if (!page.has_more) break;
      const next = (await pull({ after: page.after, until: first.until, limit: 2 })).json;
      expect(next.until).toBe(first.until);
      expect(next.after).toBeGreaterThan(page.after);
      page = next;
    }
    expect(page.after).toBe(first.until);
    const newer = (await pull({ after: page.after })).json;
    expect(newer.documents.find((d: any) => d.id === op.id)).toMatchObject({ data: { amount_cents: 7210 } });
    for (const d of newer.documents) seen.set(d.id, d);
    const all = (await pull()).json.documents;
    expect(seen.size).toBe(all.length);
    const other = await h.createUser("Conta sem alterações financeiras");
    await h.db
      .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES(?1,?2,?3,'test')")
      .bind(randomUUID(), other.id, PLAN_KEY)
      .run();
    expect((await pull({}, other.token)).json).toEqual({
      documents: [],
      after: newer.until,
      until: newer.until,
      has_more: false,
      scope: "full",
    });
  });
  it("session, plan, owner, fields and cursors are checked before exposing or changing data", async () => {
    const op = create();
    const saved = await push(op);
    expect((await h.request(null, "POST", "/api/finance/sync/pull", {})).status).toBe(401);
    const other = await h.createUser("Outro dono");
    expect((await pull({}, other.token)).json.scope).toMatch(/^month:/); // without a plan: the month preview
    await h.db
      .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES(?1,?2,?3,'test')")
      .bind(randomUUID(), other.id, PLAN_KEY)
      .run();
    expect(
      (
        await push(
          {
            type: "transaction.update",
            operation_id: randomUUID(),
            id: op.id,
            base_version: saved.json.version,
            data: { amount_cents: 1 },
          },
          other.token,
        )
      ).json,
    ).toMatchObject({ status: "conflict", current: null });
    expect((await push({ ...create(), data: { ...txData(), account_id: randomUUID() } })).status).toBe(422);
    expect((await push({ ...create(), user_id: other.id })).status).toBe(400);
    expect((await pull({ after: -1 })).status).toBe(400);
    expect((await pull({ until: Number.MAX_SAFE_INTEGER })).status).toBe(400);
    const before = await counts();
    await h.db.prepare("UPDATE finance_sync_clock SET retained_from=version WHERE singleton=1").run();
    try {
      expect((await pull()).status).toBe(410);
    } finally {
      await h.db.prepare("UPDATE finance_sync_clock SET retained_from=0 WHERE singleton=1").run();
    }
    expect(await counts()).toEqual(before);
    await h.db.prepare("DELETE FROM entitlements WHERE user_id=?1 AND key=?2").bind(other.id, PLAN_KEY).run();
    // Without a plan, an entry outside the current month is the preview limit: 422, for the queue to review.
    const limited = await push(op, other.token);
    expect(limited.status).toBe(422);
    expect(limited.json.error).toBe("preview_limit");
  });
});

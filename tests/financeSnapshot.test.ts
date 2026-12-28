import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { z } from "zod";
import * as sync from "../shared/finance/sync";
import { PLAN_KEY } from "../worker/lib/entitlements";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness, user: TestUser, other: TestUser, book: string, account: string;
const snapshot = (body: unknown = {}, token: string | null = user.token, headers?: Record<string, string>) =>
  h.request(token, "POST", "/api/finance/sync/snapshot", body, headers);
const push = (op: unknown) => h.request(user.token, "POST", "/api/finance/sync/push", op);
const operation = (): sync.FinanceSyncOperation => ({
  type: "transaction.create",
  operation_id: randomUUID(),
  id: randomUUID(),
  base_version: null,
  data: {
    book_id: book,
    account_id: account,
    kind: "expense",
    amount_cents: 3500,
    occurred_on: "2026-09-05",
    party: "Snapshot sintético",
  },
});
const fence = (page: sync.FinanceSyncSnapshotPage) => ({ until: page.until, revision: page.revision });
const grant = (owner: TestUser) =>
  h.db
    .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES(?1,?2,?3,'test')")
    .bind(randomUUID(), owner.id, PLAN_KEY)
    .run();
const state = async () =>
  (
    await h.db.batch([
      h.db.prepare("SELECT * FROM finance_sync_clock"),
      h.db.prepare("SELECT * FROM finance_sync_versions ORDER BY user_id,resource,id"),
      h.db.prepare("SELECT * FROM finance_sync_receipts ORDER BY user_id,operation_id"),
      h.db.prepare("SELECT * FROM finance_transactions ORDER BY id"),
    ])
  ).map((result) => result.results);

beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: randomBytes(32).toString("base64") });
  user = await h.createUser("Snapshot sintético");
  other = await h.createUser("Outro snapshot sintético");
  await grant(user);
  await grant(other);
  book = (await h.request(user.token, "GET", "/api/finance/books")).json.books[0].id;
  account = (
    await h.request(user.token, "POST", "/api/finance/accounts", {
      book_id: book,
      name: "Conta sintética",
      kind: "checking",
      opening_cents: 12300,
    })
  ).json.account.id;
});
afterAll(async () => {
  await h?.dispose();
});

describe("read-only finance snapshot", () => {
  it("exports a schema with defaults and explicit input and output types", () => {
    expect(sync.financeSyncSnapshotSchema).toBeDefined();
    const input: z.input<typeof sync.financeSyncSnapshotSchema> = {};
    const parsed: sync.FinanceSyncSnapshotRequest = sync.financeSyncSnapshotSchema.parse(input);
    expect(parsed).toEqual({ after: 0, limit: 100, operations: [] });
  });

  it("exposes authenticated POST with canonical documents and a global cursor", async () => {
    const result = await snapshot();
    expect(result.status).toBe(200);
    const page: sync.FinanceSyncSnapshotPage = result.json;
    expect(page).toMatchObject({ has_more: false, receipts: [] });
    expect(page.after).toBe(page.until);
    expect(page.revision).toBeGreaterThan(0);
    expect(page.documents.map((doc) => sync.financeSyncDocumentSchema.parse(doc))).toHaveLength(2);
    const bank = page.documents.find((doc) => doc.id === account)!;
    expect(bank).toMatchObject({ deleted: false, data: { name: "Conta sintética", opening_cents: 12300 } });
    expect(bank.data).not.toHaveProperty("balance_cents");
    expect(bank.data).not.toHaveProperty("invoice_cents");
  });

  it("pages from zero with a positive floor, includes old live ones and omits tombstones", async () => {
    const op = operation();
    expect((await push(op)).status).toBe(200);
    expect((await h.request(user.token, "DELETE", `/api/finance/transactions/${op.id}`)).status).toBe(200);
    await h.db.prepare("UPDATE finance_sync_clock SET retained_from=version WHERE singleton=1").run();
    try {
      expect((await h.request(user.token, "POST", "/api/finance/sync/pull", {})).status).toBe(410);
      const first = await snapshot({ limit: 1 });
      expect(first.status).toBe(200);
      expect(first.json.has_more).toBe(true);
      expect(first.json.after).toBeLessThan(first.json.until);
      const next = await snapshot({ after: first.json.after, fence: fence(first.json), limit: 1 });
      expect(next.status).toBe(200);
      expect(next.json.has_more).toBe(false);
      expect(next.json.after).toBe(first.json.until);
      expect(next.json.revision).toBe(first.json.revision);
      const docs = [...first.json.documents, ...next.json.documents];
      expect(docs.map((doc) => doc.id).sort()).toEqual([book, account].sort());
      expect(docs.every((doc) => !doc.deleted)).toBe(true);
      expect(docs[0].version).toBeLessThan(docs[1].version);
    } finally {
      await h.db.prepare("UPDATE finance_sync_clock SET retained_from=0 WHERE singleton=1").run();
    }
  });

  it("confirms a lost response without writing and keeps the receipt after deletion and floor", async () => {
    const op = operation(),
      applied = await push(op);
    expect(applied.status).toBe(200);
    const before = await state(),
      live = await snapshot({ operations: [op] });
    expect(live.status).toBe(200);
    expect(live.json.receipts).toEqual([
      { operation_id: op.operation_id, result: { ...applied.json, duplicate: true } },
    ]);
    expect(live.json.documents.find((doc: sync.FinanceSyncDocument) => doc.id === op.id)).toMatchObject({
      version: applied.json.version,
    });
    expect(await state()).toEqual(before);
    expect((await h.request(user.token, "DELETE", `/api/finance/transactions/${op.id}`)).status).toBe(200);
    await h.db.prepare("UPDATE finance_sync_clock SET retained_from=version WHERE singleton=1").run();
    // Simulates, only in the ephemeral D1, a window whose tombstones have already been removed.
    await h.db
      .prepare("DELETE FROM finance_sync_versions WHERE user_id=?1 AND id=?2 AND deleted=1")
      .bind(user.id, op.id)
      .run();
    try {
      const deletedState = await state(),
        gone = await snapshot({ operations: [op] });
      expect(gone.status).toBe(200);
      expect(gone.json.receipts).toEqual(live.json.receipts);
      expect(applied.json.version).toBeGreaterThan(gone.json.revision);
      expect(applied.json.version).toBeLessThanOrEqual(gone.json.until);
      expect(gone.json.documents.some((doc: sync.FinanceSyncDocument) => doc.id === op.id)).toBe(false);
      expect(await state()).toEqual(deletedState);
    } finally {
      await h.db.prepare("UPDATE finance_sync_clock SET retained_from=0 WHERE singleton=1").run();
    }
  });

  it("a missing receipt does not execute the operation and receipts are isolated per owner", async () => {
    const known = operation(),
      unknown = operation();
    expect((await push(known)).status).toBe(200);
    const before = await state();
    const missing = await snapshot({ operations: [unknown] });
    expect(missing.status).toBe(200);
    expect(missing.json.receipts).toEqual([{ operation_id: unknown.operation_id, result: null }]);
    const foreign = await snapshot({ operations: [known] }, other.token);
    expect(foreign.status).toBe(200);
    expect(foreign.json).toMatchObject({
      documents: [],
      revision: 0,
      receipts: [{ operation_id: known.operation_id, result: null }],
    });
    expect(foreign.json.after).toBe(foreign.json.until);
    expect(await state()).toEqual(before);
  });

  it("compares the full input, preserves receipt order and accepts reordered JSON properties", async () => {
    const op = operation(),
      unknown = operation();
    expect((await push(op)).status).toBe(200);
    const reversed = { ...op, data: Object.fromEntries(Object.entries("data" in op ? op.data : {}).reverse()) };
    const valid = await snapshot({ operations: [unknown, reversed] });
    expect(valid.status).toBe(200);
    expect(valid.json.receipts.map((receipt: { operation_id: string }) => receipt.operation_id)).toEqual([
      unknown.operation_id,
      op.operation_id,
    ]);
    const variants = [
      { ...op, id: randomUUID() },
      { ...op, data: { ...("data" in op ? op.data : {}), amount_cents: 9999 } },
      { ...op, data: { ...("data" in op ? op.data : {}), party: "Outra intenção sintética" } },
      { ...op, type: "transaction.update", base_version: 1, data: { amount_cents: 3500 } },
      { ...op, type: "book.create", data: { name: "Livro sintético", currency: "BRL" } },
    ];
    const before = await state();
    for (const variant of variants) {
      const result = await snapshot({ operations: [variant] });
      expect(result.status).toBe(409);
      expect(result.json.error).toBe("idempotency_conflict");
    }
    expect(await state()).toEqual(before);
  });

  it("changing only the base also conflicts and a deletion receipt stays applied", async () => {
    const op = operation(),
      created = await push(op);
    expect(created.status).toBe(200);
    const update: sync.FinanceSyncOperation = {
      type: "transaction.update",
      operation_id: randomUUID(),
      id: op.id,
      base_version: created.json.version,
      data: { amount_cents: 4100 },
    };
    const updated = await push(update);
    expect(updated.status).toBe(200);
    const before = await state();
    const mismatch = await snapshot({ operations: [{ ...update, base_version: update.base_version + 1 }] });
    expect(mismatch.status).toBe(409);
    expect(mismatch.json.error).toBe("idempotency_conflict");
    expect(await state()).toEqual(before);
    const deletion: sync.FinanceSyncOperation = {
      type: "transaction.delete",
      operation_id: randomUUID(),
      id: op.id,
      base_version: updated.json.version,
    };
    const deleted = await push(deletion);
    expect(deleted.status).toBe(200);
    const result = await snapshot({ operations: [update, deletion] });
    expect(result.status).toBe(200);
    expect(result.json.receipts).toEqual([
      { operation_id: update.operation_id, result: { ...updated.json, duplicate: true } },
      { operation_id: deletion.operation_id, result: { ...deleted.json, duplicate: true } },
    ]);
    expect(result.json.documents.some((doc: sync.FinanceSyncDocument) => doc.id === op.id)).toBe(false);
  });

  it("rejects receipts inconsistent in resource/id and incomplete version", async () => {
    const op = operation(),
      saved = await push(op);
    expect(saved.status).toBe(200);
    for (const [column, value, status, error] of [
      ["resource", "book", 409, "idempotency_conflict"],
      ["id", randomUUID(), 409, "idempotency_conflict"],
      ["version", null, 500, "internal_error"],
    ] as const) {
      await h.db
        .prepare(`UPDATE finance_sync_receipts SET ${column}=?1 WHERE user_id=?2 AND operation_id=?3`)
        .bind(value, user.id, op.operation_id)
        .run();
      try {
        const before = await state(),
          result = await snapshot({ operations: [op] });
        expect(result.status).toBe(status);
        if (status !== 500) expect(result.json.error).toBe(error);
        expect(await state()).toEqual(before);
        // The push path uses the same private receipt validation.
        expect((await push(op)).status).toBe(status);
      } finally {
        await h.db
          .prepare(
            "UPDATE finance_sync_receipts SET resource='transaction',id=?1,version=?2 WHERE user_id=?3 AND operation_id=?4",
          )
          .bind(op.id, saved.json.version, user.id, op.operation_id)
          .run();
      }
    }
  });

  it("another owner's change keeps the fence; the owner's change invalidates, including deletion", async () => {
    const first = await snapshot({ limit: 1 });
    expect(first.status).toBe(200);
    expect(first.json.has_more).toBe(true);
    expect((await h.request(other.token, "GET", "/api/finance/books")).status).toBe(200);
    const continued = await snapshot({ after: first.json.after, fence: fence(first.json), limit: 1 });
    expect(continued.status).toBe(200);
    expect(continued.json.until).toBe(first.json.until);
    expect(continued.json.revision).toBe(first.json.revision);
    const changed = operation();
    expect((await push(changed)).status).toBe(200);
    const stale = await snapshot({ after: first.json.after, fence: fence(first.json) });
    expect(stale.status).toBe(409);
    expect(stale.json.error).toBe("snapshot_changed");
    const refreshed = await snapshot({ limit: 1 });
    expect(refreshed.status).toBe(200);
    expect((await h.request(user.token, "DELETE", `/api/finance/transactions/${changed.id}`)).status).toBe(200);
    expect((await snapshot({ after: refreshed.json.after, fence: fence(refreshed.json) })).json.error).toBe(
      "snapshot_changed",
    );
  });

  it("retention that goes beyond until invalidates the window even without an owner change", async () => {
    const first = await snapshot({ limit: 1 });
    expect(first.status).toBe(200);
    expect(
      (await h.request(other.token, "POST", "/api/finance/books", { name: "Outro livro sintético", currency: "BRL" }))
        .status,
    ).toBe(201);
    await h.db.prepare("UPDATE finance_sync_clock SET retained_from=version WHERE singleton=1").run();
    try {
      const result = await snapshot({ after: first.json.after, fence: fence(first.json) });
      expect(result.status).toBe(409);
      expect(result.json.error).toBe("snapshot_changed");
    } finally {
      await h.db.prepare("UPDATE finance_sync_clock SET retained_from=0 WHERE singleton=1").run();
    }
  });

  it("requires session, plan and expected identity before exposing the data", async () => {
    expect((await snapshot({}, null)).status).toBe(401);
    // Without a plan, the preview: only the current month window, marked in `scope`.
    const free = await h.createUser("Sem plano sintético");
    const preview = await snapshot({}, free.token);
    expect(preview.status).toBe(200);
    expect(preview.json.scope).toMatch(/^month:\d{4}-\d{2}$/);
    const mismatch = await snapshot({}, user.token, { "X-Finance-Account": other.id });
    expect(mismatch.status).toBe(409);
    expect(mismatch.json.error).toBe("account_mismatch");
    expect((await snapshot({}, user.token, { "X-Finance-Account": user.id })).status).toBe(200);
  });

  it("validates limits, unique IDs, operations and extra fields", async () => {
    const op = operation();
    const invalid = [
      { after: -1 },
      { after: 0.5 },
      { after: Number.MAX_SAFE_INTEGER + 1 },
      { after: "0" },
      { limit: 0 },
      { limit: 101 },
      { limit: 1.5 },
      { user_id: other.id },
      { fence: { until: 1 } },
      { fence: { until: -1, revision: 0 } },
      { fence: { until: 1, revision: -1 } },
      { fence: { until: 1, revision: 0, extra: true } },
      { operations: [op, op] },
      { operations: Array.from({ length: 51 }, operation) },
      { operations: [{ ...op, operation_id: "bad" }] },
      { operations: [{ ...op, extra: true }] },
    ];
    const before = await state();
    for (const body of invalid) expect((await snapshot(body)).status, JSON.stringify(body)).toBe(400);
    expect((await snapshot({ limit: 100, operations: Array.from({ length: 50 }, operation) })).status).toBe(200);
    expect(await state()).toEqual(before);
  });

  it("rejects a cursor without fence, beyond until, and a fence beyond the clock", async () => {
    const first = await snapshot({ limit: 1 });
    expect(first.status).toBe(200);
    for (const body of [
      { after: 1 },
      { after: first.json.until + 1, fence: fence(first.json) },
      { after: first.json.after, fence: { ...fence(first.json), until: Number.MAX_SAFE_INTEGER } },
      { after: 0, fence: { ...fence(first.json), until: first.json.revision - 1 } },
    ]) {
      const result = await snapshot(body);
      expect(result.status).toBe(400);
      expect(result.json.error).toBe("invalid_cursor");
    }
    const changed = await snapshot({ after: first.json.after, fence: { ...fence(first.json), revision: 0 } });
    expect(changed.status).toBe(409);
    expect(changed.json.error).toBe("snapshot_changed");
    const finished = await snapshot({ after: first.json.until, fence: fence(first.json) });
    expect(finished.status).toBe(200);
    expect(finished.json).toEqual({
      documents: [],
      receipts: [],
      revision: first.json.revision,
      until: first.json.until,
      after: first.json.until,
      has_more: false,
      scope: "full",
    });
  });

  it("without a plan, pull and snapshot only deliver entries of the current month; the rest stays stored", async () => {
    const owner = await h.createUser("Prévia sintética");
    await grant(owner);
    const ownBook = (await h.request(owner.token, "GET", "/api/finance/books")).json.books[0].id as string;
    const ownAccount = (
      await h.request(owner.token, "POST", "/api/finance/accounts", {
        book_id: ownBook,
        name: "Conta",
        kind: "checking",
      })
    ).json.account.id as string;
    const scope = (await h.request(owner.token, "POST", "/api/finance/sync/pull", {})).json.scope;
    expect(scope).toBe("full");
    const tz =
      (
        await h.db
          .prepare("SELECT time_zone FROM users WHERE id=?1")
          .bind(owner.id)
          .first<{ time_zone: string | null }>()
      )?.time_zone || "UTC";
    const { localDay } = await import("../shared/statistics");
    const current = localDay(new Date().toISOString(), tz).slice(0, 7);
    const tx = (occurred_on: string) =>
      h.request(owner.token, "POST", "/api/finance/transactions", {
        book_id: ownBook,
        account_id: ownAccount,
        kind: "expense",
        amount_cents: 100,
        occurred_on,
      });
    const old = (await tx("2020-01-10")).json.transaction.id as string;
    const now = (await tx(`${current}-01`)).json.transaction.id as string;
    await h.db.prepare("DELETE FROM entitlements WHERE user_id=?1").bind(owner.id).run();
    for (const page of [
      (await h.request(owner.token, "POST", "/api/finance/sync/pull", {})).json,
      (await snapshot({}, owner.token)).json,
    ]) {
      expect(page.scope).toBe(`month:${current}`);
      const ids = page.documents.map((doc: { id: string }) => doc.id);
      expect(ids).toContain(now);
      expect(ids).toContain(ownAccount);
      expect(ids).not.toContain(old);
    }
    expect(await h.db.prepare("SELECT 1 FROM finance_transactions WHERE id=?1").bind(old).first()).toBeTruthy();
  });
});

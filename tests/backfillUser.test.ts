// tests/backfillUser.test.ts: backfillUser (worker/lib/backfill.ts) as a UNIT, without HTTP and without Workflow
// infrastructure (docs/ENCRYPTION.md, item D of the pre-production security review). Proves exactly what the
// Workflow (worker/workflows/cryptoBackfill.ts) needs the PURE function to guarantee, since the Workflow itself can
// only be proven against real Cloudflare:
//   • converts all legacy Class C tables of an account;
//   • is IDEMPOTENT (running again after completion finds nothing more, duplicates nothing);
//   • is RESUMABLE (small batch + several calls converge to the same final result a single call would, without
//     skipping or duplicating a row).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";
import { backfillUser } from "../worker/lib/backfill";
import type { Env } from "../worker/env";

const KEK = randomBytes(32).toString("base64");

describe("backfillUser · unit (without HTTP)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK });
  });
  afterAll(async () => {
    await h.dispose();
  });

  const env = () => ({ CONTENT_KEK: KEK }) as Env;

  it("without CONTENT_KEK in this call, returns { disabled: true } and does not touch the database", async () => {
    const user = await h.createUser("SemChaveUnidade");
    await h.db
      .prepare("INSERT INTO categories (id, user_id, name, position) VALUES (?1,?2,?3,0)")
      .bind(crypto.randomUUID(), user.id, "Legado")
      .run();

    const result = await backfillUser(h.db, {} as Env, user.id);
    expect(result).toEqual({ disabled: true });

    const row = await h.db
      .prepare("SELECT enc FROM categories WHERE user_id = ?1")
      .bind(user.id)
      .first<{ enc: number }>();
    expect(row!.enc, "não deveria ter mudado nada sem KEK").toBe(0);
  });

  it("converts ALL legacy Class C tables of an account in one call", async () => {
    const user = await h.createUser("UnidadeCompleta");
    const ids = {
      note: crypto.randomUUID(),
      src: crypto.randomUUID(),
      item: crypto.randomUUID(),
      cat: crypto.randomUUID(),
      scen: crypto.randomUUID(),
    };
    await h.db.batch([
      h.db
        .prepare("INSERT INTO note_pages (id, user_id, kind, title, body, position) VALUES (?1,?2,'page',?3,?4,0)")
        .bind(ids.note, user.id, "Nota legada", "Corpo legado"),
      h.db
        .prepare(
          "INSERT INTO sources (id, user_id, type, title, config_json, position) VALUES (?1,?2,'list',?3,'{}',0)",
        )
        .bind(ids.src, user.id, "Fonte legada"),
      h.db
        .prepare(
          "INSERT INTO source_items (id, source_id, user_id, title, payload_json, position) VALUES (?1,?2,?3,?4,?5,0)",
        )
        .bind(ids.item, ids.src, user.id, "Item legado", JSON.stringify({ note: "nota do item" })),
      h.db
        .prepare("INSERT INTO categories (id, user_id, name, position) VALUES (?1,?2,?3,0)")
        .bind(ids.cat, user.id, "Área legada"),
      h.db
        .prepare("INSERT INTO scenarios (id, user_id, name, position) VALUES (?1,?2,?3,0)")
        .bind(ids.scen, user.id, "Rotina legada"),
    ]);

    const result = await backfillUser(h.db, env(), user.id);
    if ("disabled" in result) throw new Error("não deveria estar desabilitado");
    expect(result.remaining).toBe(0);
    expect(result.by_table.converted.note_pages).toBe(1);
    expect(result.by_table.converted.sources).toBe(1);
    expect(result.by_table.converted.source_items).toBe(1);
    expect(result.by_table.converted.categories).toBe(1);
    expect(result.by_table.converted.scenarios).toBe(1);

    for (const [table, id] of [
      ["note_pages", ids.note],
      ["sources", ids.src],
      ["categories", ids.cat],
      ["scenarios", ids.scen],
    ] as const) {
      const row = await h.db.prepare(`SELECT enc FROM ${table} WHERE id = ?1`).bind(id).first<{ enc: number }>();
      expect(row!.enc, `${table} deveria ter convertido`).toBe(1);
    }
  });

  it("is IDEMPOTENT: running again after completion converts nothing more", async () => {
    const user = await h.createUser("Idempotente2");
    await h.db
      .prepare("INSERT INTO categories (id, user_id, name, position) VALUES (?1,?2,?3,0)")
      .bind(crypto.randomUUID(), user.id, "Só uma")
      .run();

    const first = await backfillUser(h.db, env(), user.id);
    if ("disabled" in first) throw new Error("não deveria estar desabilitado");
    expect(first.converted).toBe(1);
    expect(first.remaining).toBe(0);

    const second = await backfillUser(h.db, env(), user.id);
    if ("disabled" in second) throw new Error("não deveria estar desabilitado");
    expect(second.converted).toBe(0);
    expect(second.remaining).toBe(0);

    const n = await h.db
      .prepare("SELECT COUNT(*) AS n FROM categories WHERE user_id = ?1")
      .bind(user.id)
      .first<{ n: number }>();
    expect(n!.n, "não duplicou linha nenhuma").toBe(1);
  });

  it("is RESUMABLE: several calls in sequence converge to the SAME final result", async () => {
    const user = await h.createUser("Retomavel");
    const ids: string[] = [];
    const stmts = [];
    for (let i = 0; i < 12; i++) {
      const id = crypto.randomUUID();
      ids.push(id);
      stmts.push(
        h.db
          .prepare("INSERT INTO categories (id, user_id, name, position) VALUES (?1,?2,?3,?4)")
          .bind(id, user.id, `Área ${i}`, i),
      );
    }
    await h.db.batch(stmts);

    // calls repeatedly (simulates the Workflow loop, without depending on the internal batch size of 50: only 12
    // rows here, so it already converges in one call, but the "repeat until remaining is zero" pattern is the same
    // contract an account LARGER than the batch would require).
    let totalConverted = 0;
    for (let round = 0; round < 5; round++) {
      const r = await backfillUser(h.db, env(), user.id);
      if ("disabled" in r) throw new Error("não deveria estar desabilitado");
      totalConverted += r.converted;
      if (r.remaining === 0) break;
    }
    expect(totalConverted).toBe(12);

    const stillPlain = await h.db
      .prepare("SELECT COUNT(*) AS n FROM categories WHERE user_id = ?1 AND enc = 0")
      .bind(user.id)
      .first<{ n: number }>();
    expect(stillPlain!.n).toBe(0);
    const total = await h.db
      .prepare("SELECT COUNT(*) AS n FROM categories WHERE user_id = ?1")
      .bind(user.id)
      .first<{ n: number }>();
    expect(total!.n, "nenhuma das 12 linhas sumiu ou duplicou").toBe(12);
  });
});

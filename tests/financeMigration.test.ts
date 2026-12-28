import { expect, it } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readFileSync } from "node:fs";

it("0053 conserva recibos existentes e aceita a escrita do Worker anterior", async () => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          modules: true,
          script: "export default {fetch(){return new Response('test')}}",
          d1Databases: { DB: ":memory:" },
        },
      ],
    }),
  );
  try {
    const db = await mf.getD1Database("DB");
    const oldMigration = readFileSync(new URL("../migrations/0046_assistant_billing.sql", import.meta.url), "utf8");
    const receiptTable = oldMigration.match(/CREATE TABLE assistant_mutations\s*\([\s\S]*?\);/)![0];
    await db.batch([
      db.prepare("CREATE TABLE users (id TEXT PRIMARY KEY)"),
      db.prepare("INSERT INTO users (id) VALUES ('synthetic-user')"),
      db.prepare(receiptTable),
      db.prepare(
        "INSERT INTO assistant_mutations (user_id,idempotency_key,tool_name,resource_id) VALUES ('synthetic-user','existing','create_task','existing-resource')",
      ),
    ]);
    const before = await db.prepare("SELECT * FROM assistant_mutations").first();
    await db
      .prepare(readFileSync(new URL("../migrations/0053_assistant_mutation_hash.sql", import.meta.url), "utf8"))
      .run();
    expect(await db.prepare("SELECT * FROM assistant_mutations").first()).toEqual({ ...before, input_hash: null });
    // Voltar ao Worker anterior não exige remover a coluna: ele omite o hash como sempre fez.
    await db
      .prepare(
        "INSERT INTO assistant_mutations (user_id,idempotency_key,tool_name,resource_id) VALUES ('synthetic-user','after-rollback','create_task','another-resource')",
      )
      .run();
    expect(await db.prepare("SELECT COUNT(*) AS n FROM assistant_mutations").first()).toEqual({ n: 2 });
    await db.prepare("DELETE FROM users WHERE id='synthetic-user'").run();
    expect(await db.prepare("SELECT COUNT(*) AS n FROM assistant_mutations").first()).toEqual({ n: 0 });
  } finally {
    await mf.dispose();
  }
});

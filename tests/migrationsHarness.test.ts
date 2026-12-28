// tests/migrationsHarness.test.ts: the harness's FAST path cannot diverge from the real chain.
//
// The test harness applied the 54 migrations with one `batch()` per file, the way wrangler runs. Measured: 5.1s per
// harness, across 94 test files, the most expensive item in the repo and a direct cause of the slowness of even
// trivial changes. The cost was not executing the SQL: it was one round trip per statement through the `batch()`
// API. Replaced by a single `exec()`, it costs ~0.25s.
//
// The price of `exec()` is requiring one statement per line. Flattening with `replace(/\s+/g, " ")` seemed harmless
// and is NOT: it erases line breaks inside strings. It was measured: Scott's demo note lost the body paragraphs,
// and the database ended up different without anyone noticing, because no test looked at the seeded content. This
// file now does.
//
// The sentinel runs both paths on separate databases and compares the full picture: schema objects and ALL rows
// seeded by the migrations. If someone "optimizes" the flattening again, or if a new migration brings a literal
// that the flattening spoils, this goes red.

import { describe, expect, it } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { applyMigrations, applyMigrationsChain, flattenStatement } from "./helpers/worker";

async function bancoVazio() {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          modules: true,
          script: "export default { fetch() { return new Response('x'); } };",
          d1Databases: { DB: ":memory:" },
        },
      ],
    }),
  );
  return mf.getD1Database("DB");
}

/**
 * Schema + everything the migrations seeded. `datetime('now')` is normalized: the two databases are created at
 * different instants, and the second would always be "newer" than the first.
 */
async function retrato(db: any) {
  const objetos = await db
    .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name, tbl_name")
    .all();
  const semData = (v: unknown) =>
    typeof v === "string" && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(v) ? "<datetime>" : v;

  const linhas: Record<string, unknown[]> = {};
  for (const o of objetos.results as any[]) {
    if (o.type !== "table") continue;
    if (String(o.name).startsWith("sqlite_") || String(o.name).startsWith("_cf")) continue;
    const r = await db.prepare(`SELECT * FROM "${o.name}"`).all();
    if (!r.results.length) continue;
    linhas[o.name] = (r.results as Record<string, unknown>[]).map((linha) =>
      Object.fromEntries(Object.entries(linha).map(([k, v]) => [k, semData(v)])),
    );
  }
  // the text stored in sqlite_master.sql carries the original indentation; the fast path flattens. What must be
  // identical is the STRUCTURE, not the indentation, so only the spacing is normalized.
  const estrutura = (objetos.results as any[]).map((o) => ({
    ...o,
    sql: o.sql ? String(o.sql).replace(/\s+/g, " ").trim() : o.sql,
  }));
  return { estrutura, linhas };
}

describe("migrations harness · the shortcut cannot lie", () => {
  it("the fast path produces the SAME database as wrangler's real chain", async () => {
    const lento = await bancoVazio();
    await applyMigrationsChain(lento);

    const rapido = await bancoVazio();
    await applyMigrations(rapido);

    const a = await retrato(lento);
    const b = await retrato(rapido);

    expect(b.estrutura).toEqual(a.estrutura);
    expect(Object.keys(b.linhas).sort()).toEqual(Object.keys(a.linhas).sort());
    for (const tabela of Object.keys(a.linhas)) {
      expect(b.linhas[tabela], `linhas semeadas divergiram em ${tabela}`).toEqual(a.linhas[tabela]);
    }
  }, 180_000);

  it("the partial range (`through`) also matches on both paths", async () => {
    const lento = await bancoVazio();
    await applyMigrationsChain(lento, { through: 30 });
    const rapido = await bancoVazio();
    await applyMigrations(rapido, { through: 30 });

    const a = await retrato(lento);
    const b = await retrato(rapido);
    expect(b.estrutura).toEqual(a.estrutura);
    expect(b.linhas).toEqual(a.linhas);
    // and the cut is real: applying only up to 30 leaves the database smaller than the full one
    const completo = await bancoVazio();
    await applyMigrations(completo);
    expect((await retrato(completo)).estrutura.length).toBeGreaterThan(a.estrutura.length);
  }, 180_000);

  it("flattening preserves line breaks INSIDE literals by refusing to flatten", () => {
    // this is the concrete defect the naive optimization caused: the body of the demo note
    expect(flattenStatement("INSERT INTO t (b) VALUES ('linha um\n\nlinha dois');")).toBeNull();
    // outside the literal, breaks and indentation become a single space
    expect(flattenStatement("CREATE TABLE t (\n  a TEXT,\n  b INT\n);")).toBe("CREATE TABLE t ( a TEXT, b INT );");
    // quotes escaped by doubling do not confuse the scanner
    expect(flattenStatement("INSERT INTO t (b)\nVALUES ('d''água');")).toBe("INSERT INTO t (b) VALUES ('d''água');");
    // an identifier in brackets is a literal too
    expect(flattenStatement("SELECT [uma\ncoluna] FROM t;")).toBeNull();
  });
});
